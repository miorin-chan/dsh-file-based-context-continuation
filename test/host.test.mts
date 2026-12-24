import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import type { AssembleContext, PromptSection } from '@deepseek-ai/dsh-system-prompt'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { DEFAULT_PROMPT_TEMPLATE } from '@miorin/file-based-context-continuation/core'
import { apply, Config, inject, name, type HostConfig } from '../index.js'
import { PROMPT_RETIREMENT, PROMPT_SECTION_NAME, RECORDS_API_PATH, TOOL_NAME } from '../lib/dsh.js'

function makeVolatile<T>(initial: T) {
  let value = initial
  return {
    volatile: {
      get: () => value,
    } as Volatile<T>,
    set: (next: T) => { value = next },
  }
}

interface MockRoute {
  readonly path: string
  readonly methods: readonly string[]
  readonly fetch: (request: Request) => Promise<Response>
}

interface MockToolRegistry {
  get(name: string, scope?: unknown): ToolDefinition | undefined
  getAll(scope?: unknown): readonly ToolDefinition[]
}

function createMockHost(options: {
  readonly sessionCwd?: string
  readonly remoteHost?: { readonly id: string; readonly cwd: string }
  readonly sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access'
  readonly approvalOutcome?: 'allowed-once' | 'rejected'
  readonly sessionOrigin?: 'user' | 'subagent'
  readonly noApproval?: boolean
} = {}) {
  const sections: PromptSection[] = []
  const disposers: string[] = []
  const listeners = new Map<string, (() => void)[]>()
  const emitted: string[] = []
  const autoConfigured: { auto: boolean }[] = []
  const toolRegistries: MockToolRegistry[] = []
  const routes: MockRoute[] = []
  const approvalCalls: { toolName: string; reason?: string }[] = []

  const session = {
    id: 'session-1',
    header: {
      id: 'session-1',
      cwd: options.sessionCwd,
      origin: options.sessionOrigin ?? 'user',
    },
  }
  const agent = { session }

  const services: Record<string, unknown> = {
    workingDirectory: {
      get: () => options.sessionCwd,
      ensure: async () => options.sessionCwd,
      host: () => options.remoteHost,
    },
    sessionController: {
      resolveAgent: async (id: string) => (id === 'session-1' ? { agent } : { error: 'missing' }),
    },
    ...(options.sandboxMode === undefined ? {} : {
      sandboxPolicy: {
        resolve: () => ({
          mode: options.sandboxMode,
          workspaceRoot: options.sessionCwd ?? '/',
        }),
      },
    }),
    ...(options.noApproval ? {} : {
      approval: {
        request: async (req: { toolName: string; reason?: string }) => {
          approvalCalls.push({ toolName: req.toolName, reason: req.reason })
          return options.approvalOutcome ?? 'rejected'
        },
      },
    }),
  }

  const ctx = {
    fiber: { id: 'fbcc-fiber' },
    get(key: string) {
      return services[key]
    },
    systemPrompt: {
      getSectionOrder: (key: string) => (key === 'DELIVERABLE_FILE_REFERENCES' ? 9000 : 1000),
      section(section: PromptSection) {
        sections.push(section)
        return () => {
          const idx = sections.indexOf(section)
          if (idx >= 0) sections.splice(idx, 1)
          disposers.push(`section:${section.name}`)
        }
      },
    },
    inject(deps: readonly string[], callback: (scope: unknown) => void) {
      if (deps.includes('settings')) {
        callback({
          effect(fn: () => () => void) {
            const cleanup = fn()
            disposers.push('settings-registered')
            return cleanup
          },
          settings: {
            configure(opts: { auto: boolean }) {
              autoConfigured.push(opts)
              return () => { disposers.push('settings-disposed') }
            },
          },
        })
      }
      if (deps.includes('tools')) {
        callback({
          get: (key: string) => services[key],
          effect(fn: () => () => void, label?: string) {
            const cleanup = fn()
            return () => {
              cleanup()
              if (label !== undefined) disposers.push(label)
            }
          },
          tools: {
            include(registry: MockToolRegistry) {
              toolRegistries.push(registry)
              return () => {
                const idx = toolRegistries.indexOf(registry)
                if (idx >= 0) toolRegistries.splice(idx, 1)
              }
            },
          },
        })
      }
      if (deps.includes('connection')) {
        callback({
          get: (key: string) => services[key],
          effect(fn: () => () => void, label?: string) {
            const cleanup = fn()
            return () => {
              cleanup()
              if (label !== undefined) disposers.push(label)
            }
          },
          connection: {
            fetch: {
              register(route: MockRoute) {
                routes.push(route)
                return () => {
                  const idx = routes.indexOf(route)
                  if (idx >= 0) routes.splice(idx, 1)
                }
              },
            },
          },
        })
      }
    },
    effect(fn: () => () => void, label?: string) {
      const cleanup = fn()
      return () => {
        cleanup()
        if (label !== undefined) disposers.push(label)
      }
    },
    on(event: string, listener: () => void) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {
        const idx = list.indexOf(listener)
        if (idx >= 0) list.splice(idx, 1)
      }
    },
    emit(event: string) {
      emitted.push(event)
    },
  }

  return {
    ctx: ctx as unknown as Context,
    agent,
    sections,
    disposers,
    emitted,
    autoConfigured,
    toolRegistries,
    routes,
    approvalCalls,
    fire(event: string) {
      for (const listener of [...(listeners.get(event) ?? [])]) listener()
    },
  }
}

function makeExec(agent: unknown): ToolRunContext {
  return {
    callId: 'call-1',
    rootCallId: 'call-1',
    name: TOOL_NAME,
    arguments: {},
    agent,
    signal: new AbortController().signal,
    token: Symbol('exec'),
    deferContext() {},
    concludeTurn() {},
  } as unknown as ToolRunContext
}

test('Host plugin registers section, disables auto settings page, skips subagents, and cleans up', () => {
  assert.equal(name, 'dsh-file-based-context-continuation')
  assert.deepEqual(inject, ['systemPrompt'])
  assert.ok(Config)

  // Default placeholderByDefault=false omits .deadbeef and creates active records directly.
  const placeholderFlag = makeVolatile(false)
  const dir = makeVolatile('tasks')
  const prompt = makeVolatile(DEFAULT_PROMPT_TEMPLATE)
  const opening = makeVolatile('')
  const config: HostConfig = {
    contextDir: dir.volatile,
    placeholderByDefault: placeholderFlag.volatile,
    promptTemplate: prompt.volatile,
    openingTemplate: opening.volatile,
  }

  const host = createMockHost()
  const cleanups: (() => void)[] = []
  const origEffect = host.ctx.effect
  host.ctx.effect = ((fn: () => () => void, label?: string) => {
    const cleanup = origEffect(fn, label)
    cleanups.push(cleanup)
    return cleanup
  }) as Context['effect']

  apply(host.ctx, config)

  assert.deepEqual(host.autoConfigured, [{ auto: false }])
  assert.equal(host.sections.length, 1)

  const section = host.sections[0]!
  assert.equal(section.name, PROMPT_SECTION_NAME)
  assert.equal(section.order, 9050)
  assert.equal(section.interpolate, false)
  assert.equal(section.retirement, PROMPT_RETIREMENT)
  assert.equal(typeof section.text, 'function')

  const render = section.text as (context: AssembleContext) => string
  assert.ok(render({}).includes('tasks/'))
  assert.ok(!render({}).includes('{{dir}}'))
  assert.ok(render({ session: { header: { origin: 'user' } } } as AssembleContext).includes('tasks/'))
  assert.equal(render({ session: { header: { origin: 'subagent' } } } as AssembleContext), '')

  // Volatile update triggers system-prompt/change only when effective text changes.
  host.fire('loader/volatile-update')
  assert.deepEqual(host.emitted, [])

  dir.set('notes/active')
  host.fire('loader/volatile-update')
  assert.deepEqual(host.emitted, ['system-prompt/change'])
  assert.ok(render({}).includes('notes/active/'))
  assert.ok(!render({}).includes('.deadbeef'))

  placeholderFlag.set(true)
  host.fire('loader/volatile-update')
  assert.deepEqual(host.emitted, ['system-prompt/change', 'system-prompt/change'])
  assert.ok(render({}).includes('.deadbeef'))

  prompt.set('Custom rule for {{dir}}/')
  host.fire('loader/volatile-update')
  assert.ok(render({}).includes('Custom rule for notes/active/'))
  assert.ok(render({}).includes('.deadbeef'))

  prompt.set('   ')
  host.fire('loader/volatile-update')
  assert.equal(render({}), '')

  // Unloading disposes section registration.
  for (const dispose of cleanups) dispose()
  assert.equal(host.sections.length, 0)
})

test('context_records tool supports full lifecycle across live contextDir changes and excludes subagents', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fbcc-host-ws-'))
  const externalBase = mkdtempSync(join(tmpdir(), 'fbcc-host-ext-'))
  const externalCtx = join(externalBase, 'vault-context')
  try {
    const dir = makeVolatile('docs/context')
    const placeholderFlag = makeVolatile(false)
    const host = createMockHost({ sessionCwd: root, sandboxMode: 'workspace-write', approvalOutcome: 'rejected' })
    apply(host.ctx, { contextDir: dir.volatile, placeholderByDefault: placeholderFlag.volatile })

    assert.equal(host.toolRegistries.length, 1)
    const registry = host.toolRegistries[0]!
    const tool = registry.get(TOOL_NAME, host.agent)
    assert.ok(tool)
    assert.equal(registry.get(TOOL_NAME, { session: { header: { origin: 'subagent' } } }), undefined)
    assert.deepEqual(registry.getAll({ session: { header: { origin: 'subagent' } } }), [])

    assert.equal(tool.isConcurrencySafe?.({ action: 'list' }), true)
    assert.equal(tool.isConcurrencySafe?.({ action: 'create', slug: 'a', dryRun: true }), true)
    assert.equal(tool.isConcurrencySafe?.({ action: 'create', slug: 'a' }), false)

    // Create -> establish -> list -> audit -> archive under nested docs/context/.
    const created = await tool.execute({ action: 'create', slug: 'alpha', title: 'Alpha', date: '2026-12-24', placeholder: true }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(created.ok, true)
    assert.equal(created.taskDir, 'docs/context/2026-12-24-alpha')
    assert.equal(host.approvalCalls.length, 0)

    const established = await tool.execute({ action: 'establish', task: 'alpha' }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(established.ok, true)
    assert.equal(established.hadPlaceholder, true)
    assert.equal(established.updatedStatus, true)

    const listed = await tool.execute({ action: 'list' }, makeExec(host.agent)) as { ok: boolean; records: { name: string }[] }
    assert.equal(listed.ok, true)
    assert.deepEqual(listed.records.map(r => r.name), ['2026-12-24-alpha'])

    const audited = await tool.execute({ action: 'audit' }, makeExec(host.agent)) as { ok: boolean; duplicates: unknown[] }
    assert.equal(audited.ok, true)
    assert.equal(audited.duplicates.length, 0)

    const archived = await tool.execute({ action: 'archive', task: '2026-12-24-alpha' }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(archived.ok, true)
    assert.equal(archived.destination, 'archive/docs/context/2026/2026-12-24-alpha')
    assert.equal(existsSync(join(root, 'archive', 'docs', 'context', '2026', '2026-12-24-alpha', 'README.md')), true)

    // Default placeholderByDefault=false creates active records; toggling it to true defaults to .deadbeef.
    const defaultActive = await tool.execute({ action: 'create', slug: 'default-active', date: '2026-12-24' }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(defaultActive.ok, true)
    assert.equal(defaultActive.placeholderPath, undefined)

    placeholderFlag.set(true)
    const defaultPlaceholder = await tool.execute({ action: 'create', slug: 'default-stub', date: '2026-12-24' }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(defaultPlaceholder.ok, true)
    assert.equal(defaultPlaceholder.placeholderPath, 'docs/context/2026-12-24-default-stub/.deadbeef')
    const renderedCreate = tool.output?.render?.({}, defaultPlaceholder) ?? []
    assert.ok(renderedCreate.some(b => b.type === 'text' && b.text.includes('Next:') && b.text.includes('establish') && b.text.includes('archive')))

    const auditRes = await tool.execute({ action: 'audit' }, makeExec(host.agent)) as Record<string, unknown>
    const renderedAudit = tool.output?.render?.({}, auditRes) ?? []
    assert.ok(renderedAudit.some(b => b.type === 'text' && b.text.includes('2026-12-24-default-stub')))

    const explicitOverride = await tool.execute({ action: 'create', slug: 'override-active', date: '2026-12-24', placeholder: false }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(explicitOverride.ok, true)
    assert.equal(explicitOverride.placeholderPath, undefined)

    // Switching volatile contextDir to an external absolute directory requires approval under workspace-write.
    dir.set(externalCtx)
    const denied = await tool.execute({ action: 'create', slug: 'ext', date: '2026-12-24' }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(denied.ok, false)
    assert.equal(denied.reason, 'sandbox-denied')
    assert.equal(host.approvalCalls.length, 1)

    // Subagent execution is also rejected defensively.
    const subResult = await tool.execute({ action: 'list' }, makeExec({ session: { header: { id: 'sub', cwd: root, origin: 'subagent' } } })) as Record<string, unknown>
    assert.equal(subResult.ok, false)
    assert.equal(subResult.reason, 'subagent-excluded')

    // Non-local execution host is rejected.
    const remoteHost = createMockHost({ sessionCwd: root, remoteHost: { id: 'ssh-1', cwd: '/remote' } })
    apply(remoteHost.ctx, { contextDir: dir.volatile })
    const remoteTool = remoteHost.toolRegistries[0]!.get(TOOL_NAME, remoteHost.agent)!
    const remoteRes = await remoteTool.execute({ action: 'list' }, makeExec(remoteHost.agent)) as Record<string, unknown>
    assert.equal(remoteRes.ok, false)
    assert.equal(remoteRes.reason, 'non-local-host')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(externalBase, { recursive: true, force: true })
  }
})

test('context_records honors read-only approval grants and danger-full-access', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fbcc-host-ro-'))
  try {
    const roApproved = createMockHost({ sessionCwd: root, sandboxMode: 'read-only', approvalOutcome: 'allowed-once' })
    apply(roApproved.ctx, { contextDir: 'notes' })
    const roTool = roApproved.toolRegistries[0]!.get(TOOL_NAME, roApproved.agent)!
    const created = await roTool.execute({ action: 'create', slug: 'approved', date: '2026-12-24' }, makeExec(roApproved.agent)) as Record<string, unknown>
    assert.equal(created.ok, true)
    assert.equal(roApproved.approvalCalls.length, 1)

    const roNoApprover = createMockHost({ sessionCwd: root, sandboxMode: 'read-only', noApproval: true })
    apply(roNoApprover.ctx, { contextDir: 'notes' })
    const deniedTool = roNoApprover.toolRegistries[0]!.get(TOOL_NAME, roNoApprover.agent)!
    const denied = await deniedTool.execute({ action: 'create', slug: 'blocked', date: '2026-12-24' }, makeExec(roNoApprover.agent)) as Record<string, unknown>
    assert.equal(denied.ok, false)
    assert.equal(denied.reason, 'sandbox-denied')

    const full = createMockHost({ sessionCwd: root, sandboxMode: 'danger-full-access' })
    apply(full.ctx, { contextDir: 'notes' })
    const fullTool = full.toolRegistries[0]!.get(TOOL_NAME, full.agent)!
    const okFull = await fullTool.execute({ action: 'create', slug: 'unrestricted', date: '2026-12-24' }, makeExec(full.agent)) as Record<string, unknown>
    assert.equal(okFull.ok, true)
    assert.equal(full.approvalCalls.length, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('records owner route serves list and handoff and rejects invalid or excluded requests', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fbcc-host-route-'))
  try {
    mkdirSync(join(root, 'records', '2026-12-24-demo'), { recursive: true })
    writeFileSync(join(root, 'records', '2026-12-24-demo', 'README.md'), '# Demo Record\n- Status: in-progress\n', 'utf8')
    writeFileSync(join(root, 'records', '2026-12-24-demo', 'plan.md'), '# Plan\n', 'utf8')

    const host = createMockHost({ sessionCwd: root })
    apply(host.ctx, { contextDir: 'records' })
    const route = host.routes.find(item => item.path === RECORDS_API_PATH)!
    assert.ok(route)

    const post = async (body: unknown) => {
      const response = await route.fetch(new Request(`http://localhost${RECORDS_API_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }))
      return { status: response.status, json: await response.json() as Record<string, unknown> }
    }

    const listRes = await post({ action: 'list', sessionId: 'session-1' })
    assert.equal(listRes.status, 200)
    assert.equal(listRes.json.ok, true)
    assert.equal((listRes.json.records as { name: string }[]).length, 1)

    const handoffRes = await post({ action: 'handoff', sessionId: 'session-1', task: 'demo' })
    assert.equal(handoffRes.status, 200)
    assert.equal(handoffRes.json.ok, true)
    assert.deepEqual(handoffRes.json.targets, [{
      kind: 'directory',
      path: `${root}/records/2026-12-24-demo/`,
      subpath: '2026-12-24-demo/',
      label: '2026-12-24-demo/',
      mention: `@${root}/records/2026-12-24-demo/`,
    }])

    const missingTask = await post({ action: 'handoff', sessionId: 'session-1', task: 'unknown' })
    assert.equal(missingTask.status, 404)
    assert.equal(missingTask.json.reason, 'not-found')

    const missingSession = await post({ action: 'list', sessionId: 'missing' })
    assert.equal(missingSession.status, 404)
    assert.equal(missingSession.json.reason, 'unavailable')

    const badAction = await post({ action: 'delete', sessionId: 'session-1' })
    assert.equal(badAction.status, 400)
    assert.equal(badAction.json.reason, 'invalid')

    const subHost = createMockHost({ sessionCwd: root, sessionOrigin: 'subagent' })
    apply(subHost.ctx, { contextDir: 'records' })
    const subRoute = subHost.routes[0]!
    const subRes = await subRoute.fetch(new Request(`http://localhost${RECORDS_API_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'list', sessionId: 'session-1' }),
    }))
    assert.equal(subRes.status, 403)
    assert.equal(existsSync(join(root, 'records', '2026-12-24-demo', 'README.md')), true)
    assert.ok(readFileSync(join(root, 'records', '2026-12-24-demo', 'README.md'), 'utf8').includes('Demo Record'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
