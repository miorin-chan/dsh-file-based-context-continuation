import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import type { AssembleContext, PromptSection } from '@deepseek-ai/dsh-system-prompt'
import { assertSupportedJsonSchema, validateJsonSchemaValue, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { resolvePromptText, type TemplateConfig } from '@miorin/file-based-context-continuation/core'
import { createContextContinuationService, formatContextResult, parseContextRecordsArgs, type ContextRecordsExecutionResult } from '@miorin/file-based-context-continuation/node'
import { apply, Config, inject, name } from '../index.js'
import { PROMPT_RETIREMENT, PROMPT_SECTION_NAME, RECORDS_API_PATH, TOOL_NAME } from '../lib/dsh.js'

const makeVolatile = <T,>(initial: T) => {
  let value = initial
  return { volatile: { get: () => value } as Volatile<T>, set: (next: T) => { value = next } }
}

interface MockRoute {
  readonly path: string
  readonly fetch: (request: Request) => Promise<Response>
}

async function post(target: MockRoute, body: unknown) {
  const res = await target.fetch(new Request(`http://localhost${RECORDS_API_PATH}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }))
  return { status: res.status, json: await res.json() as Record<string, unknown> }
}

interface MockToolRegistry {
  get(name: string, scope?: unknown): ToolDefinition | undefined
  getAll(scope?: unknown): readonly ToolDefinition[]
}

function createMockHost(opts: {
  readonly sessionCwd?: string
  readonly remoteHost?: { readonly id: string; readonly cwd: string }
  readonly sandboxMode?: 'read-only' | 'workspace-write' | 'danger-full-access'
  readonly approvalOutcome?: 'allowed-once' | 'rejected'
  readonly sessionOrigin?: 'user' | 'subagent'
  readonly noApproval?: boolean
  readonly workspaces?: Readonly<Record<string, string>>
} = {}) {
  const sections: PromptSection[] = []
  const listeners = new Map<string, (() => void)[]>()
  const emitted: string[] = []
  const autoConfigured: { auto: boolean }[] = []
  const toolRegistries: MockToolRegistry[] = []
  const routes: MockRoute[] = []
  const approvalCalls: string[] = []
  const approvalReasons: string[] = []
  const cleanups: (() => void)[] = []
  let ensureCalls = 0
  let resolvedSessions = 0

  const session = { id: 'session-1', header: { id: 'session-1', cwd: opts.sessionCwd, origin: opts.sessionOrigin ?? 'user' } }
  const agent = { session }
  const wsMap = opts.workspaces ?? {}
  const services: Record<string, unknown> = {
    workingDirectory: {
      get: () => undefined,
      ensure: async () => { ensureCalls += 1; return opts.sessionCwd },
      host: () => opts.remoteHost,
    },
    sessionController: { resolveAgent: async (id: string) => {
      resolvedSessions += 1
      return id === 'session-1' ? { agent } : { error: 'missing' }
    } },
    ...(opts.workspaces !== undefined ? {
      workspaceRegistry: {
        get: (id: string) => (Object.hasOwn(wsMap, id) ? { id, defaultEnvironmentId: `env:${id}` } : undefined),
        environments: { mainDirectory: (envId: string) => wsMap[envId.slice('env:'.length)]! },
      },
    } : {}),
    ...(opts.sandboxMode === undefined ? {} : { sandboxPolicy: { resolve: () => ({ mode: opts.sandboxMode, workspaceRoot: opts.sessionCwd ?? '/' }) } }),
    ...(opts.noApproval ? {} : {
      approval: {
        request: async (req: { toolName: string; reason?: string }) => {
          approvalCalls.push(req.toolName)
          if (req.reason !== undefined) approvalReasons.push(req.reason)
          return opts.approvalOutcome ?? 'rejected'
        },
      },
    }),
  }

  const effect = (fn: () => () => void) => {
    const cleanup = fn()
    cleanups.push(cleanup)
    return cleanup
  }
  const scope = {
    get: (key: string) => services[key],
    effect,
    settings: { configure: (cfg: { auto: boolean }) => (autoConfigured.push(cfg), () => {}) },
    tools: { include: (reg: MockToolRegistry) => (toolRegistries.push(reg), () => { toolRegistries.splice(toolRegistries.indexOf(reg), 1) }) },
    connection: { fetch: { register: (route: MockRoute) => (routes.push(route), () => { routes.splice(routes.indexOf(route), 1) }) } },
  }
  const ctx = {
    fiber: { id: 'fbcc-fiber' },
    get: (key: string) => services[key],
    systemPrompt: {
      getSectionOrder: (key: string) => (key === 'DELIVERABLE_FILE_REFERENCES' ? 9000 : 1000),
      section: (s: PromptSection) => (sections.push(s), () => { sections.splice(sections.indexOf(s), 1) }),
    },
    inject: (_deps: readonly string[], cb: (s: unknown) => void) => cb(scope),
    effect,
    on(event: string, listener: () => void) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => { list.splice(list.indexOf(listener), 1) }
    },
    emit: (event: string) => emitted.push(event),
  }

  return {
    ctx: ctx as unknown as Context,
    agent, sections, emitted, autoConfigured, toolRegistries, routes, approvalCalls, approvalReasons,
    getEnsureCalls: () => ensureCalls,
    getResolvedSessions: () => resolvedSessions,
    fire: (event: string) => { for (const fn of [...(listeners.get(event) ?? [])]) fn() },
    dispose: () => { for (const fn of cleanups.reverse()) fn() },
  }
}

const makeExec = (agent: unknown): ToolRunContext => ({
  callId: 'call-1', rootCallId: 'call-1', name: TOOL_NAME, arguments: {}, agent,
  signal: new AbortController().signal, token: Symbol('exec'), deferContext() {}, concludeTurn() {},
}) as unknown as ToolRunContext

test('Host Config omits contextDir, enforces typed TemplateConfig unions, skips uninitialized and subagents, dedups volatile updates, and cleans up', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fbcc-host-prompt-')))
  const plain = realpathSync(mkdtempSync(join(tmpdir(), 'fbcc-host-plain-')))
  try {
    mkdirSync(join(root, '.fbcc'), { recursive: true })
    writeFileSync(join(root, '.fbcc', 'config.json'), '{}', 'utf8')
    assert.equal(name, 'dsh-file-based-context-continuation')
    assert.deepEqual(inject, ['systemPrompt'])
    assert.equal('contextDir' in Config({}), false)
    assert.deepEqual(Config({}).prompt.get(), { mode: 'builtin' })
    assert.deepEqual(Config({ opening: { mode: 'disabled' } }).opening.get(), { mode: 'disabled' })
    assert.deepEqual(Config({ prompt: { mode: 'custom', template: 'Rule {{dir}}' } }).prompt.get(), { mode: 'custom', template: 'Rule {{dir}}' })
    assert.throws(() => Config({ prompt: { mode: 'custom' } as never }))
    assert.throws(() => Config({ prompt: { mode: 'custom', template: '   ' } as never }))

    const placeholderFlag = makeVolatile(false)
    const prompt = makeVolatile<TemplateConfig>({ mode: 'builtin' })
    const host = createMockHost()
    apply(host.ctx, { placeholderByDefault: placeholderFlag.volatile, prompt: prompt.volatile, opening: makeVolatile<TemplateConfig>({ mode: 'builtin' }).volatile })

    assert.deepEqual(host.autoConfigured, [{ auto: false }])
    const section = host.sections[0]!
    assert.ok(section.name === PROMPT_SECTION_NAME && section.order === 9050 && section.interpolate === false && section.retirement === PROMPT_RETIREMENT)

    const render = section.text as (context: AssembleContext) => string
    assert.equal(render({}), '')
    assert.equal(render({ session: { header: { origin: 'user' } } } as AssembleContext), '')
    assert.equal(render({ session: { header: { origin: 'user', cwd: plain } } } as AssembleContext), '')
    const optedIn = { session: { header: { origin: 'user', cwd: root } } } as AssembleContext
    assert.ok(render(optedIn).includes('tasks/'))
    assert.equal(render({ session: { header: { origin: 'subagent', cwd: root } } } as AssembleContext), '')

    host.fire('loader/volatile-update')
    assert.deepEqual(host.emitted, [])

    placeholderFlag.set(true)
    host.fire('loader/volatile-update')
    assert.equal(host.emitted.length, 1)
    assert.equal(render(optedIn), resolvePromptText({ contextDir: 'tasks', placeholderByDefault: true }))

    prompt.set({ mode: 'custom', template: 'Custom rule for {{dir}}/' })
    host.fire('loader/volatile-update')
    assert.equal(render(optedIn), resolvePromptText({ contextDir: 'tasks', placeholderByDefault: true, prompt: prompt.volatile.get() }))

    prompt.set({ mode: 'disabled' })
    host.fire('loader/volatile-update')
    assert.equal(render(optedIn), '')

    host.dispose()
    assert.equal(host.sections.length, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(plain, { recursive: true, force: true })
  }
})

test('active record warning uses the live global threshold and whole directory, including placeholders', async t => {
  const root = mkdtempSync(join(tmpdir(), 'fbcc-warning-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, '.fbcc'), { recursive: true })
  writeFileSync(join(root, '.fbcc', 'config.json'), '{}\n', 'utf8')
  const threshold = makeVolatile(40)
  const host = createMockHost({ sessionCwd: root })
  t.after(() => host.dispose())
  apply(host.ctx, { activeWarningThreshold: threshold.volatile })
  const tool = host.toolRegistries[0]!.get(TOOL_NAME, host.agent)!
  async function run(args: Record<string, unknown>) {
    const result = await tool.execute(args, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(result.ok, true, String(result.message))
    assert.deepEqual(validateJsonSchemaValue(tool.output!.schema, result), [])
    return tool.output!.render!({}, result).map(block => block.type === 'text' ? block.text : '').join('')
  }
  const records = createContextContinuationService({ rootDir: root })
  for (let i = 1; i <= 40; i++) {
    await records.executeRecords({ action: 'create', slug: `demo-${i}`, date: '2026-12-01' })
  }
  assert.doesNotMatch(await run({ action: 'list', limit: 1 }), /Warning/)
  const create = { action: 'create', slug: 'extra', placeholder: true }
  assert.doesNotMatch(await run({ ...create, dryRun: true }), /Warning/)
  assert.match(await run(create), /Warning.*41.*40/)
  assert.match(await run({ action: 'search', query: 'no-such-task' }), /Warning.*41.*40/)
  await run({ action: 'archive', task: 'demo-1' })
  assert.doesNotMatch(await run({ action: 'list' }), /Warning/)
  assert.match(await run({ action: 'restore', task: 'demo-1' }), /Warning.*41.*40/)
  threshold.set(0)
  assert.doesNotMatch(await run({ action: 'list', limit: 1 }), /Warning/)
  threshold.set(30)
  assert.match(await run({ action: 'list', limit: 1 }), /Warning.*41.*30/)
})

test('global warning threshold accepts zero and rejects negative and fractional counts', () => {
  assert.equal(Config({}).activeWarningThreshold.get(), 40)
  assert.equal(Config({ activeWarningThreshold: 0 }).activeWarningThreshold.get(), 0)
  assert.throws(() => Config({ activeWarningThreshold: -1 }), /number >= 0/)
  assert.throws(() => Config({ activeWarningThreshold: 1.5 }), /multiple of 1/)
})

test('context_records tool wires subagent/remote guards, live placeholderByDefault, output hints, and sandbox approvals', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fbcc-host-ws-'))
  try {
    mkdirSync(join(root, '.fbcc'), { recursive: true })
    writeFileSync(join(root, '.fbcc', 'config.json'), JSON.stringify({
      contextDir: 'docs/context',
      archiveRootDir: 'custom-arc',
    }), 'utf8')
    const placeholderFlag = makeVolatile(false)
    const host = createMockHost({ sessionCwd: root, sandboxMode: 'workspace-write', approvalOutcome: 'rejected' })
    apply(host.ctx, { placeholderByDefault: placeholderFlag.volatile })

    const registry = host.toolRegistries[0]!
    const tool = registry.get(TOOL_NAME, host.agent)!
    assertSupportedJsonSchema(tool.parameters)
    assertSupportedJsonSchema(tool.output!.schema)
    const assertOutputValid = (value: unknown, label: string) => {
      assert.deepEqual(validateJsonSchemaValue(tool.output!.schema, value), [], label)
    }
    assert.equal(registry.get(TOOL_NAME, { session: { header: { origin: 'subagent' } } }), undefined)
    assert.deepEqual(registry.getAll({ session: { header: { origin: 'subagent' } } }), [])
    assert.equal(tool.isConcurrencySafe?.({ action: 'list' }), true)
    assert.equal(tool.isConcurrencySafe?.({ action: 'search', query: 'stub' }), true)
    assert.equal(tool.presentCall?.({ action: 'search', query: 'stub' })?.kind, 'read')
    assert.equal(tool.isConcurrencySafe?.({ action: 'create', slug: 'a', dryRun: true }), true)
    assert.equal(tool.isConcurrencySafe?.({ action: 'create', slug: 'a' }), false)

    const active = await tool.execute({ action: 'create', slug: 'active', date: '2026-12-24' }, makeExec(host.agent)) as Record<string, unknown>
    assert.ok(active.ok === true && active.hasPlaceholder === false && host.approvalCalls.length === 0)
    assertOutputValid(active, 'create active')

    placeholderFlag.set(true)
    const body = '  First idea\n\n- Status: tentative\n'
    const draft = { action: 'create', slug: 'stub', date: '2026-12-24', body }
    assert.deepEqual(validateJsonSchemaValue(tool.parameters, draft), [])
    const rejected = await tool.execute({ ...draft, body: 42 }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(rejected.reason, 'invalid-input')
    assert.ok(!existsSync(join(root, 'docs/context/2026-12-24-stub')))
    const stub = await tool.execute(draft, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(stub.metadataPath, 'docs/context/2026-12-24-stub/.fbcc.json')
    assert.equal(stub.hasPlaceholder, true)
    assert.equal(readFileSync(join(root, String(stub.readmePath)), 'utf8'), body)
    assert.ok(!('nextStep' in stub))
    assertOutputValid(stub, 'create stub')
    const stubText = (tool.output?.render?.({}, stub) ?? []).map(b => (b.type === 'text' ? b.text : '')).join('\n')
    assert.equal(stubText, formatContextResult(stub as ContextRecordsExecutionResult).text)

    // Populate stub with > 31 files and a skipped non-empty dir so list & audit emit truncation fields.
    for (let i = 0; i < 34; i += 1) {
      writeFileSync(join(root, 'docs/context/2026-12-24-stub', `f-${String(i).padStart(2, '0')}.md`), `# ${i}\n`, 'utf8')
    }
    mkdirSync(join(root, 'docs/context/2026-12-24-stub/node_modules/pkg'), { recursive: true })
    writeFileSync(join(root, 'docs/context/2026-12-24-stub/node_modules/pkg/index.js'), 'export {}\n', 'utf8')
    const listedWithOmissions = await tool.execute({ action: 'list' }, makeExec(host.agent)) as Record<string, unknown>
    assertOutputValid(listedWithOmissions, 'list with omittedFiles and omittedDirs')
    const stubSummary = (listedWithOmissions.records as { name: string; omittedFiles?: number; omittedDirs?: string[] }[])
      .find(r => r.name === '2026-12-24-stub')!
    assert.equal(stubSummary.omittedFiles, 3)
    assert.deepEqual(stubSummary.omittedDirs, ['node_modules/'])

    const windowedList = await tool.execute({ action: 'list', scope: 'all', limit: 1, offset: 0 }, makeExec(host.agent)) as Record<string, unknown>
    assertOutputValid(windowedList, 'windowed list')
    assert.equal(windowedList.limit, 1)
    assert.equal(windowedList.total, 2)
    assert.equal(windowedList.nextOffset, 1)

    const searched = await tool.execute({ action: 'search', query: 'stub', limit: 5 }, makeExec(host.agent)) as Record<string, unknown>
    assertOutputValid(searched, 'search')
    assert.equal(searched.action, 'search')
    assert.equal((searched.records as { name: string }[])[0]?.name, '2026-12-24-stub')

    const audit = await tool.execute({ action: 'audit' }, makeExec(host.agent)) as ContextRecordsExecutionResult
    assertOutputValid(audit, 'audit with extraFilesTruncated')
    assert.ok(audit.action === 'audit' && audit.placeholders[0]?.assessment.extraFilesTruncated === true)
    assert.deepEqual(tool.output?.render?.({}, audit), [{ type: 'text', text: formatContextResult(audit).text }])

    const established = await tool.execute({ action: 'establish', task: 'stub' }, makeExec(host.agent)) as Record<string, unknown>
    assertOutputValid(established, 'establish')
    assert.equal(established.metadataPath, stub.metadataPath)

    mkdirSync(join(root, 'docs/context/2026-12-24-active/scratch'), { recursive: true })
    writeFileSync(join(root, 'docs/context/2026-12-24-active/scratch/tmp.log'), 'x', 'utf8')
    const scratchBlocked = await tool.execute({ action: 'archive', task: 'active' }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(scratchBlocked.reason, 'scratch-not-empty')
    assertOutputValid(scratchBlocked, 'failure scratch-not-empty')

    const archivedOk = await tool.execute({ action: 'archive', task: 'active', dropScratch: true }, makeExec(host.agent)) as Record<string, unknown>
    assertOutputValid(archivedOk, 'archive')
    const restoredOk = await tool.execute({ action: 'restore', task: 'active' }, makeExec(host.agent)) as Record<string, unknown>
    assertOutputValid(restoredOk, 'restore')

    const override = await tool.execute({ action: 'create', slug: 'override', date: '2026-12-24', placeholder: false }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(override.hasPlaceholder, false)

    const roHost = createMockHost({ sessionCwd: root, sandboxMode: 'read-only', approvalOutcome: 'rejected' })
    apply(roHost.ctx, { placeholderByDefault: placeholderFlag.volatile })
    const roTool = roHost.toolRegistries[0]!.get(TOOL_NAME, roHost.agent)!
    const roSearch = await roTool.execute({ action: 'search', query: 'stub' }, makeExec(roHost.agent)) as Record<string, unknown>
    assert.ok(roSearch.ok === true && roHost.approvalCalls.length === 0)
    const roArcDenied = await roTool.execute({ action: 'archive', task: 'override' }, makeExec(roHost.agent)) as Record<string, unknown>
    assert.ok(roArcDenied.reason === 'write-denied' && roHost.approvalCalls.length === 1)
    assert.ok(roHost.approvalReasons[0]?.includes('custom-arc/docs/context'))
    const roRestoreDenied = await roTool.execute({ action: 'restore', task: 'override' }, makeExec(roHost.agent)) as Record<string, unknown>
    assert.ok(roRestoreDenied.reason === 'write-denied' && roHost.approvalCalls.length === 2)
    assert.ok(roHost.approvalReasons[1]?.includes('custom-arc/docs/context'))
    assert.equal(tool.isConcurrencySafe?.({ action: 'restore', task: 'override', dryRun: true }), true)
    assert.equal(tool.isConcurrencySafe?.({ action: 'restore', task: 'override' }), false)
    assert.equal(tool.presentCall?.({ action: 'restore', task: 'override' })?.kind, 'move')

    const subRes = await tool.execute({ action: 'list' }, makeExec({ session: { header: { id: 'sub', cwd: root, origin: 'subagent' } } })) as Record<string, unknown>
    assert.equal(subRes.reason, 'subagent-excluded')

    const remoteHost = createMockHost({ sessionCwd: root, remoteHost: { id: 'ssh-1', cwd: '/remote' } })
    apply(remoteHost.ctx, {})
    assert.equal(remoteHost.toolRegistries[0]!.get(TOOL_NAME, remoteHost.agent), undefined)
    const remoteRes = await remoteHost.toolRegistries[0]!.get(TOOL_NAME)!.execute({ action: 'list' }, makeExec(remoteHost.agent)) as Record<string, unknown>
    assert.equal(remoteRes.reason, 'non-local-host')

    for (const [opts, ok, calls] of [
      [{ sandboxMode: 'read-only', approvalOutcome: 'allowed-once' }, true, 1],
      [{ sandboxMode: 'read-only', noApproval: true }, false, 0],
      [{ sandboxMode: 'danger-full-access' }, true, 0],
    ] as const) {
      const h = createMockHost({ sessionCwd: root, ...opts })
      apply(h.ctx, {})
      const res = await h.toolRegistries[0]!.get(TOOL_NAME, h.agent)!.execute({ action: 'create', slug: `m-${Math.random().toString(36).slice(2, 6)}`, date: '2026-12-24' }, makeExec(h.agent)) as Record<string, unknown>
      assert.equal(res.ok, ok)
      assert.equal(h.approvalCalls.length, calls)
      if (!ok) assert.equal(res.reason, 'write-denied')
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('tool hides and refuses unequipped sessions, omits workspace, and anchors strictly to session.header.cwd', async t => {
  const outer = realpathSync(mkdtempSync(join(tmpdir(), 'fbcc-host-anchor-')))
  t.after(() => rmSync(outer, { recursive: true, force: true }))
  const nested = join(outer, 'apps', 'nested')
  const plain = join(outer, 'plain')
  mkdirSync(join(nested, '.fbcc'), { recursive: true })
  mkdirSync(join(outer, '.fbcc'))
  mkdirSync(plain)
  writeFileSync(join(outer, '.fbcc', 'config.json'), '{}')
  writeFileSync(join(nested, '.fbcc', 'config.json'), JSON.stringify({ contextDir: 'notes' }))

  const open = (sessionCwd: string, shiftedWd?: string) => {
    const host = createMockHost({ sessionCwd, sandboxMode: 'workspace-write', workspaces: { registered: sessionCwd } })
    if (shiftedWd !== undefined) {
      const servicesWd = {
        get: () => shiftedWd,
        ensure: async () => shiftedWd,
        host: () => undefined,
      }
      const origGet = (host.ctx as unknown as { get: (k: string) => unknown }).get
      ;(host.ctx as unknown as { get: (k: string) => unknown }).get = k => (k === 'workingDirectory' ? servicesWd : origGet(k))
    }
    apply(host.ctx, {})
    t.after(host.dispose)
    const registry = host.toolRegistries[0]!
    const tool = registry.get(TOOL_NAME)!
    const render = host.sections[0]!.text as (context: AssembleContext) => string
    return { host, registry, tool, render }
  }

  // Unequipped directory: empty prompt, tool hidden for scoped agent, unscoped lookup still returns tool.
  const off = open(plain)
  assert.equal(off.render({ session: { header: { origin: 'user', cwd: plain } } } as AssembleContext), '')
  assert.equal(off.registry.get(TOOL_NAME, off.host.agent), undefined)
  assert.deepEqual(off.registry.getAll(off.host.agent), [])
  assert.equal(off.registry.get(TOOL_NAME), off.tool)
  assert.deepEqual(off.registry.getAll(), [off.tool])
  assert.equal((await off.tool.execute({ action: 'list' }, makeExec(off.host.agent)) as Record<string, unknown>).reason, 'not-found')
  assert.equal(existsSync(join(plain, 'tasks')), false)
  for (const [action, extra] of [
    ['handoff', { task: 'demo' }],
    ['preview', { task: 'tasks/2026-12-31-demo' }],
    ['establish', { task: '2026-12-31-demo' }],
    ['archive', { task: '2026-12-31-demo' }],
    ['restore', { task: '2026-12-31-demo' }],
  ] as const) {
    const res = await post(off.host.routes[0]!, { action, workspaceId: 'registered', ...extra })
    assert.equal(res.status, 404, action)
    assert.equal(res.json.reason, 'not-found', action)
  }
  const emptyList = await post(off.host.routes[0]!, { action: 'list', workspaceId: 'registered' })
  assert.equal(emptyList.status, 200)
  assert.deepEqual([emptyList.json.enabled, emptyList.json.records], [false, []])
  assert.equal(existsSync(join(plain, 'tasks')), false)

  // Enabled directory exposes tool without workspace and rejects workspace argument.
  const top = open(outer)
  assert.equal('workspace' in (top.tool.parameters.properties as Record<string, unknown>), false)
  assert.equal(top.registry.get(TOOL_NAME, top.host.agent), top.tool)
  const rejectedWs = await top.tool.execute({ action: 'list', workspace: nested }, makeExec(top.host.agent)) as Record<string, unknown>
  assert.equal(rejectedWs.ok, false)
  assert.equal(rejectedWs.reason, 'invalid-input')
  assert.equal((await top.tool.execute({ action: 'create', slug: 'root-rec', date: '2026-12-31' }, makeExec(top.host.agent)) as Record<string, unknown>).workspace, outer)

  // Shifting workingDirectory to a subfolder or nested .fbcc project does not move FBCC away from session.header.cwd.
  const shifted = open(outer, nested)
  assert.equal(shifted.registry.get(TOOL_NAME, shifted.host.agent), shifted.tool)
  assert.ok(shifted.render({ session: { header: { origin: 'user', cwd: outer } } } as AssembleContext).includes('tasks/'))
  const shiftedTool = await shifted.tool.execute({ action: 'list' }, makeExec(shifted.host.agent)) as Record<string, unknown>
  assert.equal(shiftedTool.workspace, outer)
  const shiftedRoute = await post(shifted.host.routes[0]!, { action: 'list', sessionId: 'session-1' })
  assert.equal(shiftedRoute.status, 200)
  assert.equal(shiftedRoute.json.rootDir, outer)
  assert.equal((shiftedRoute.json.effective as { contextDir: string }).contextDir, 'tasks')

  // Session started inside an unequipped subfolder does not inherit outer .fbcc/.
  const sub = open(plain, outer)
  assert.equal(sub.registry.get(TOOL_NAME, sub.host.agent), undefined)
  assert.equal(sub.render({ session: { header: { origin: 'user', cwd: plain } } } as AssembleContext), '')
  const subRoute = await post(sub.host.routes[0]!, { action: 'list', sessionId: 'session-1' })
  assert.deepEqual([subRoute.status, subRoute.json.enabled, subRoute.json.rootDir], [200, false, plain])
})

test('the tool returns exactly what the shared service returns, and settings follow the rules of init', async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'fbcc-host-parity-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const roots = { tool: join(base, 'tool'), service: join(base, 'service'), plain: join(base, 'plain') }
  for (const root of Object.values(roots)) mkdirSync(root)
  for (const root of [roots.tool, roots.service]) {
    mkdirSync(join(root, '.fbcc'))
    writeFileSync(join(root, '.fbcc', 'config.json'), '{}\n', 'utf8')
  }
  const host = createMockHost({ sessionCwd: roots.tool, workspaces: { registered: roots.tool, plain: roots.plain } })
  apply(host.ctx, {})
  t.after(host.dispose)
  const tool = host.toolRegistries[0]!.get(TOOL_NAME, host.agent)!
  const service = createContextContinuationService({ rootDir: roots.service, surface: 'tool' })
  const relative = (value: unknown, root: string) => JSON.parse(JSON.stringify(value).replaceAll(root, '<ROOT>')) as unknown
  for (const args of [
    { action: 'create', slug: 'flow', date: '2026-12-31', body: '# Flow\n', placeholder: true },
    { action: 'establish', task: 'flow' },
    { action: 'search', query: 'flow' },
    { action: 'archive', task: 'flow' },
    { action: 'restore', task: 'flow', dryRun: true },
    { action: 'list', scope: 'all' },
    { action: 'audit' },
  ]) {
    const parsed = parseContextRecordsArgs(args)
    assert.ok(parsed.ok)
    const expected = await service.executeRecords(parsed.value)
    assert.deepEqual(relative(await tool.execute(args, makeExec(host.agent)), roots.tool), relative(expected, roots.service), args.action)
  }

  const uninit = await post(host.routes[0]!, { action: 'workspace-config-set', workspaceId: 'plain', patch: { archiveRootDir: 'old' } })
  assert.deepEqual([uninit.status, uninit.json.reason], [404, 'not-found'])
  assert.ok(!existsSync(join(roots.plain, '.fbcc')))
  const enabled = await post(host.routes[0]!, { action: 'workspace-enable', workspaceId: 'plain' })
  assert.equal(enabled.status, 200)
  assert.equal(enabled.json.enabled, true)
  const moved = await post(host.routes[0]!, { action: 'workspace-config-set', workspaceId: 'registered', patch: { archiveRootDir: 'old' } })
  assert.deepEqual([moved.status, moved.json.reason], [409, 'already-exists'])
  assert.match(String(moved.json.message), /Move archive\/tasks\/ \(1 archived\) to old\/tasks\//)
})

test('a missing or broken config.json fails the tool and pages with the reason while the prompt still renders', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fbcc-host-lost-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, '.fbcc', 'tasks'), { recursive: true })
  const prompt = makeVolatile<TemplateConfig>({ mode: 'builtin' })
  const host = createMockHost({ sessionCwd: root, workspaces: { registered: root } })
  apply(host.ctx, { prompt: prompt.volatile })
  t.after(host.dispose)
  const tool = host.toolRegistries[0]!.get(TOOL_NAME, host.agent)!
  const render = host.sections[0]!.text as (context: AssembleContext) => string
  const context = { session: { header: { origin: 'user', cwd: root } } } as AssembleContext
  const config = join(root, '.fbcc', 'config.json')
  for (const [content, reason, status, message] of [
    [undefined, 'not-found', 404, /Run "fbcc init --contained"/],
    ['{not json', 'invalid-input', 400, /Cannot use .*config\.json: .*JSON/],
  ] as const) {
    if (content !== undefined) writeFileSync(config, content)
    const value = await tool.execute({ action: 'list' }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(value.reason, reason)
    assert.match(String(value.message), message)
    const page = await post(host.routes[0]!, { action: 'list', sessionId: 'session-1' })
    assert.equal(page.status, status)
    assert.match(String(page.json.message), message)
    assert.match(render(context), message)
  }
  // Changing one setting must not replace the file the user still has to fix.
  const set = await post(host.routes[0]!, { action: 'workspace-config-set', workspaceId: 'registered', patch: { requireTemplate: true } })
  assert.equal(set.status, 400)
  assert.equal(readFileSync(config, 'utf8'), '{not json')
  prompt.set({ mode: 'disabled' })
  assert.equal(render(context), '')
})

test('records owner route calls wd.ensure, upgrades bare dir paths to folder targets, and rejects invalid/excluded requests', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fbcc-host-route-'))
  try {
    mkdirSync(join(root, '.fbcc'), { recursive: true })
    writeFileSync(join(root, '.fbcc', 'config.json'), JSON.stringify({ contextDir: 'records' }), 'utf8')
    const records = createContextContinuationService({ rootDir: root })
    await records.executeRecords({ action: 'create', slug: 'demo', date: '2026-12-24', title: 'Demo Record' })

    const host = createMockHost({ sessionCwd: root })
    apply(host.ctx, {})
    const route = host.routes.find(item => item.path === RECORDS_API_PATH)!

    const listRes = await post(route, { action: 'list', sessionId: 'session-1' })
    assert.ok(listRes.status === 200 && (listRes.json.records as unknown[]).length === 1 && listRes.json.archiveDir === 'archive/records' && host.getEnsureCalls() === 0)

    // Archive via tool (async path), then list scope=all and handoff archived record via route.
    const tool = host.toolRegistries[0]!.get(TOOL_NAME, host.agent)!
    const rejectedOverride = await tool.execute({ action: 'list', contextDir: 'other' }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(rejectedOverride.ok, false)
    assert.equal(rejectedOverride.reason, 'invalid-input')
    const rejectedRequireTemplate = await tool.execute({ action: 'create', slug: 'x', requireTemplate: false }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(rejectedRequireTemplate.ok, false)
    assert.equal(rejectedRequireTemplate.reason, 'invalid-input')
    const rejectedCrossAction = await tool.execute({ action: 'list', dropScratch: true }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(rejectedCrossAction.ok, false)
    assert.equal(rejectedCrossAction.reason, 'invalid-input')
    const archived = await tool.execute({ action: 'archive', task: 'demo' }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(archived.ok, true)
    const archivedList = await tool.execute({ action: 'list', scope: 'archived' }, makeExec(host.agent)) as { ok: boolean; records: { name: string; state: string }[] }
    assert.deepEqual(archivedList.records.map(r => [r.name, r.state]), [['2026-12-24-demo', 'archived']])
    const routeAfterArchive = await post(route, { action: 'list', sessionId: 'session-1' })
    assert.equal(routeAfterArchive.status, 200)
    assert.deepEqual(routeAfterArchive.json.records, [])
    assert.equal(routeAfterArchive.json.rootDir, realpathSync(root))
    assert.equal((routeAfterArchive.json.effective as { contextDir: string }).contextDir, 'records')
    const routeAll = await post(route, { action: 'list', sessionId: 'session-1', scope: 'all', includeDeadbeef: true })
    assert.equal(routeAll.status, 200)
    assert.equal((routeAll.json.records as { name: string; archiveBucket: string }[])[0]?.archiveBucket, 'formal')
    assert.equal((await post(route, { action: 'list', sessionId: 'session-1', scope: 'invalid' })).status, 400)
    assert.equal((await post(route, { action: 'list', sessionId: 'session-1', limit: 1 })).status, 400)
    assert.equal((await post(route, { action: 'search', sessionId: 'session-1', query: 'demo' })).status, 400)

    // UI route stays unbounded (>20 records returned in one list response).
    for (let i = 1; i <= 22; i += 1) {
      const date = `2026-11-${String(i).padStart(2, '0')}`
      await records.executeRecords({ action: 'create', slug: `bulk-${i}`, date })
    }
    const bulkRouteList = await post(route, { action: 'list', sessionId: 'session-1', scope: 'active' })
    assert.equal(bulkRouteList.status, 200)
    assert.equal((bulkRouteList.json.records as unknown[]).length, 22)
    assert.equal(bulkRouteList.json.total, 22)
    assert.equal('limit' in bulkRouteList.json, false)
    for (let i = 1; i <= 22; i += 1) {
      rmSync(join(root, `records/2026-11-${String(i).padStart(2, '0')}-bulk-${i}`), { recursive: true, force: true })
    }

    // session-config-get returns effective config for standalone cwd sessions.
    const sessionCfg = await post(route, { action: 'session-config-get', sessionId: 'session-1' })
    assert.equal(sessionCfg.status, 200)
    assert.equal(sessionCfg.json.rootDir, realpathSync(root))
    assert.equal((sessionCfg.json.effective as { contextDir: string }).contextDir, 'records')
    assert.equal((await post(route, { action: 'session-config-get', sessionId: 'session-1', extra: 1 })).status, 400)

    // Route archive (including establish/dropScratch/forcePlaceholder) & restore (formal + deadbeef).
    const restoredRoute = await post(route, { action: 'restore', sessionId: 'session-1', task: 'archive/records/2026/2026-12-24-demo' })
    assert.equal(restoredRoute.status, 200)
    assert.equal(restoredRoute.json.destination, 'records/2026-12-24-demo')
    const reArchivedRoute = await post(route, { action: 'archive', sessionId: 'session-1', task: '2026-12-24-demo' })
    assert.equal(reArchivedRoute.status, 200)
    assert.equal((await post(route, { action: 'archive', sessionId: 'session-1', task: 'demo', establish: true, forcePlaceholder: true })).status, 400)

    const stubCreate = await tool.execute({ action: 'create', slug: 'stub-ui', date: '2026-12-24', placeholder: true }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(stubCreate.ok, true)
    writeFileSync(join(root, 'records', '2026-12-24-stub-ui', 'extra.md'), '# Extra\n', 'utf8')
    const activeDrafts = await post(route, { action: 'list', sessionId: 'session-1', scope: 'all', includeDeadbeef: true })
    assert.equal((activeDrafts.json.records as { name: string; hasPlaceholder: boolean }[]).find(r => r.name === '2026-12-24-stub-ui')?.hasPlaceholder, true)
    const blocked = await post(route, { action: 'archive', sessionId: 'session-1', task: '2026-12-24-stub-ui' })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.json.reason, 'discard-protected')
    const discardRoute = await post(route, { action: 'archive', sessionId: 'session-1', task: '2026-12-24-stub-ui', forcePlaceholder: true })
    assert.equal(discardRoute.status, 200)
    assert.equal(discardRoute.json.bucket, 'deadbeef')
    const deadListRoute = await post(route, { action: 'list', sessionId: 'session-1', scope: 'archived', includeDeadbeef: true })
    assert.ok((deadListRoute.json.records as { name: string; archiveBucket: string }[]).some(r => r.name === '2026-12-24-stub-ui' && r.archiveBucket === 'deadbeef'))
    const restoreDeadRoute = await post(route, { action: 'restore', sessionId: 'session-1', task: 'archive/records/deadbeef/2026-12-24-stub-ui' })
    assert.equal(restoreDeadRoute.status, 200)
    assert.equal(restoreDeadRoute.json.bucket, 'deadbeef')
    const promotedRoute = await post(route, { action: 'archive', sessionId: 'session-1', task: '2026-12-24-stub-ui', establish: true })
    assert.equal(promotedRoute.status, 200)
    assert.equal(promotedRoute.json.bucket, 'formal')
    const restorePromotedRoute = await post(route, { action: 'restore', sessionId: 'session-1', task: '2026-12-24-stub-ui' })
    assert.equal(restorePromotedRoute.status, 200)
    // Cleanup stub-ui so subsequent demo assertions stay focused.
    rmSync(join(root, 'records', '2026-12-24-stub-ui'), { recursive: true, force: true })

    // Restore tool execution via agent.
    const toolRestored = await tool.execute({ action: 'restore', task: 'demo' }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(toolRestored.ok, true)
    assert.equal(toolRestored.destination, 'records/2026-12-24-demo')
    const toolReArc = await tool.execute({ action: 'archive', task: 'demo' }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(toolReArc.ok, true)

    const taskHandoff = await post(route, { action: 'handoff', sessionId: 'session-1', task: 'demo', locale: 'en' })
    assert.equal('archived' in taskHandoff.json, false)
    assert.ok(String(taskHandoff.json.openingText).includes('Read the referenced context above'))
    assert.deepEqual(taskHandoff.json.targets, [{
      kind: 'directory', path: `${root}/archive/records/2026/2026-12-24-demo/`, subpath: '2026/2026-12-24-demo/',
      label: '2026-12-24-demo/', mention: `@${root}/archive/records/2026/2026-12-24-demo/`,
    }])

    // Bare directory link without trailing '/' is upgraded to a folder target via Host statSync.
    mkdirSync(join(root, 'records', '2026-12-24-demo'), { recursive: true })
    writeFileSync(join(root, 'records', '2026-12-24-demo', 'README.md'), '# Demo Record\n', 'utf8')
    const pathsHandoff = await post(route, { action: 'handoff', sessionId: 'session-1', paths: ['records/2026-12-24-demo', 'records/2026-12-24-demo/README.md'] })
    assert.equal(pathsHandoff.status, 200)
    assert.deepEqual((pathsHandoff.json.targets as { kind: string; label: string }[]).map(t => ({ kind: t.kind, label: t.label })), [
      { kind: 'directory', label: '2026-12-24-demo/' },
      { kind: 'file', label: 'README.md' },
    ])

    assert.equal((await post(route, { action: 'handoff', sessionId: 'session-1' })).status, 400)
    assert.equal((await post(route, { action: 'handoff', sessionId: 'session-1', task: 'demo', paths: ['records/2026-12-24-demo'] })).status, 400)
    const missingTask = await post(route, { action: 'handoff', sessionId: 'session-1', task: 'unknown' })
    assert.equal(missingTask.status, 404)
    assert.equal(missingTask.json.reason, 'not-found')
    const outsidePath = await post(route, { action: 'handoff', sessionId: 'session-1', paths: ['../outside.md'] })
    assert.equal(outsidePath.status, 400)
    assert.equal(outsidePath.json.reason, 'outside-context')
    assert.equal((await post(route, { action: 'list', sessionId: 'missing' })).json.reason, 'unavailable')
    assert.equal((await post(route, { action: 'delete', sessionId: 'session-1' })).status, 400)

    const subHost = createMockHost({ sessionCwd: root, sessionOrigin: 'subagent' })
    apply(subHost.ctx, {})
    assert.equal((await post(subHost.routes[0]!, { action: 'list', sessionId: 'session-1' })).status, 403)
    const subPreview = await post(subHost.routes[0]!, { action: 'preview', sessionId: 'session-1', task: 'records/2026-12-24-demo' })
    assert.equal(subPreview.status, 403)
    assert.equal(subPreview.json.reason, 'subagent-excluded')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('workspace records use the selected environment without resolving an agent, including archived handoff and restore', async t => {
  const root = mkdtempSync(join(tmpdir(), 'fbcc-global-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const host = createMockHost({ workspaces: { selected: root } })
  apply(host.ctx, {})
  t.after(host.dispose)
  const run = (action: string, args = {}) => post(host.routes[0]!, { workspaceId: 'selected', action, ...args })
  const task = 'notes/2026-12-28-demo'
  const enabled = await run('workspace-enable')
  assert.equal(enabled.status, 200)
  const changed = await run('workspace-config-set', { patch: { contextDir: 'notes', archiveRootDir: 'past' } })
  assert.equal(changed.json.rootDir, realpathSync(root))
  const records = createContextContinuationService({ rootDir: root })
  await records.executeRecords({ action: 'create', slug: 'demo', date: '2026-12-28', body: '# Demo' })
  const config = await run('workspace-config-get')
  const listed = await run('list', { scope: 'all', includeDeadbeef: true })
  assert.equal(config.json.rootDir, changed.json.rootDir)
  assert.equal(config.json.enabled, true)
  assert.equal(listed.json.rootDir, changed.json.rootDir)
  assert.equal(listed.json.enabled, true)
  assert.deepEqual(listed.json.effective, config.json.effective)
  assert.deepEqual((listed.json.records as { taskDir: string }[]).map(row => row.taskDir), [task])
  const preview = await run('preview', { task })
  assert.deepEqual(preview.json, { ok: true, action: 'preview', text: '# Demo', truncated: false })
  const archived = await run('archive', { task })
  assert.equal(archived.json.destination, 'past/notes/2026/2026-12-28-demo')
  const fromArchive = { task: archived.json.destination }
  assert.equal((await run('preview', fromArchive)).json.text, '# Demo')
  const handoff = await run('handoff', fromArchive)
  assert.equal((handoff.json.targets as { path: string }[])[0]?.path, `${root}/${archived.json.destination}/`)
  assert.equal((await run('restore', fromArchive)).json.destination, task)
  assert.equal(host.getResolvedSessions(), 0)
  assert.equal(host.getEnsureCalls(), 0)
})

test('records reject ambiguous scopes, cross-scope options and paths outside the registered local root', async t => {
  const root = mkdtempSync(join(tmpdir(), 'fbcc-isolation-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const selected = join(root, 'workspace')
  mkdirSync(selected)
  const task = 'tasks/2026-12-28-demo'
  mkdirSync(join(root, task), { recursive: true })
  writeFileSync(join(root, task, 'README.md'), 'private')
  const host = createMockHost({ workspaces: { selected }, remoteHost: { id: 'ssh', cwd: root } })
  apply(host.ctx, {})
  t.after(host.dispose)
  const route = host.routes[0]!
  const workspaceId = 'selected'
  const sessionId = 'session-1'
  for (const request of [
    { action: 'list' }, { action: 'list', workspaceId: '' }, { action: 'list', workspaceId, sessionId },
    { action: 'archive', workspaceId, sessionId: null, task }, { action: 'list', workspaceId, rootDir: root },
    { action: 'session-config-get', workspaceId }, { action: 'workspace-config-set', sessionId, reset: true },
    { action: 'preview', sessionId, task, path: 'README.md' }, { action: 'preview', workspaceId, task, path: 'README.md' },
    { action: 'handoff', workspaceId, task, contextDir: root },
  ]) {
    const rejected = await post(route, request)
    assert.equal(rejected.status, 400, JSON.stringify(request))
    assert.equal(rejected.json.reason, 'invalid')
  }
  assert.equal(host.getResolvedSessions(), 0)
  assert.equal((await post(route, { action: 'list', sessionId })).json.reason, 'non-local-host')
  assert.equal((await post(route, { action: 'preview', sessionId, task })).json.reason, 'non-local-host')
  assert.equal((await post(route, { action: 'list', workspaceId: 'unknown' })).json.reason, 'not-found')
  mkdirSync(join(selected, '.fbcc'), { recursive: true })
  writeFileSync(join(selected, '.fbcc', 'config.json'), '{}\n', 'utf8')
  assert.equal((await post(route, { action: 'preview', workspaceId, task: `../${task}` })).json.reason, 'outside-context')
  symlinkSync(join(root, 'tasks'), join(selected, 'tasks'), 'dir')
  for (const action of ['list', 'preview', 'handoff', 'archive']) {
    const rejected = await post(route, { action, workspaceId, ...(action === 'list' ? {} : { task }) })
    assert.equal(rejected.json.reason, 'outside-context', action)
    assert.equal(rejected.json.text, undefined)
  }
  assert.equal(readFileSync(join(root, task, 'README.md'), 'utf8'), 'private')
  assert.ok(!existsSync(join(selected, 'archive')))
  rmSync(join(selected, '.fbcc'), { recursive: true, force: true })
  writeFileSync(join(root, 'config.json'), '{}')
  symlinkSync(root, join(selected, '.fbcc'), 'dir')
  const set = await post(route, { action: 'workspace-config-set', workspaceId, patch: { contextDir: 'new' } })
  assert.equal(set.json.reason, 'outside-context')
  assert.equal(readFileSync(join(root, 'config.json'), 'utf8'), '{}')
})

test('workspace previews read bounded UTF-8 only from regular record READMEs, including discards', async t => {
  const root = mkdtempSync(join(tmpdir(), 'fbcc-preview-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, '.fbcc'), { recursive: true })
  writeFileSync(join(root, '.fbcc', 'config.json'), '{}\n', 'utf8')
  const host = createMockHost({ workspaces: { selected: root } })
  apply(host.ctx, {})
  t.after(host.dispose)
  const preview = (task: string, extra: Record<string, unknown> = {}) => post(host.routes[0]!, { action: 'preview', workspaceId: 'selected', task, ...extra })
  const task = 'archive/tasks/deadbeef/2026-12-28-demo'
  mkdirSync(join(root, task), { recursive: true })
  const prefix = 'a'.repeat(256 * 1024 - 1)
  writeFileSync(join(root, task, 'README.md'), `${prefix}字`)
  const result = await preview(task)
  assert.equal(result.json.truncated, true)
  assert.equal(result.json.text, prefix)
  assert.equal('file' in result.json, false)

  // Companion file preview allows 1-2 segment non-dot non-scratch regular files and blocks traversal/symlinks/scratch.
  writeFileSync(join(root, task, 'plan.md'), '# Plan\n')
  mkdirSync(join(root, task, 'docs'), { recursive: true })
  writeFileSync(join(root, task, 'docs', 'notes.md'), '# Notes\n')
  mkdirSync(join(root, task, 'scratch'), { recursive: true })
  writeFileSync(join(root, task, 'scratch', 'tmp.md'), 'temp')
  writeFileSync(join(root, task, '.secret'), 'hidden')
  const companion = await preview(task, { file: 'docs/notes.md' })
  assert.deepEqual(companion.json, { ok: true, action: 'preview', file: 'docs/notes.md', text: '# Notes\n', truncated: false })
  for (const badFile of ['scratch/tmp.md', '.secret', '../README.md', 'a/b/c.md', '/etc/passwd', 'docs\\notes.md']) {
    const rejected = await preview(task, { file: badFile })
    assert.equal(rejected.json.reason, 'outside-context', badFile)
  }
  assert.equal((await preview(task, { path: 'plan.md' })).status, 400)

  const linked = 'tasks/2026-12-28-linked'
  mkdirSync(join(root, linked), { recursive: true })
  symlinkSync(join(root, task, 'README.md'), join(root, linked, 'README.md'))
  symlinkSync(join(root, task), join(root, 'tasks/2026-12-28-alias'), 'dir')
  for (const path of [linked, 'tasks/2026-12-28-alias', 'tasks/_template', `/${task}`, `tasks/../${task}`]) {
    const rejected = await preview(path)
    assert.equal(rejected.json.reason, 'outside-context', path)
    assert.equal(rejected.json.text, undefined)
  }
  assert.equal((await preview('tasks/2026-12-28-missing')).status, 404)
})

test('read-only route fast-paths sessions.get + workingDirectory.get, returns counts, and supports establish', async t => {
  const root = mkdtempSync(join(tmpdir(), 'fbcc-fastpath-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, '.fbcc'), { recursive: true })
  writeFileSync(join(root, '.fbcc', 'config.json'), '{}\n', 'utf8')
  const records = createContextContinuationService({ rootDir: root })
  await records.executeRecords({ action: 'create', slug: 'stub', date: '2026-12-29', title: 'Stub', placeholder: true })

  let resolveCalls = 0
  let ensureCalls = 0
  const routes: MockRoute[] = []
  const cleanups: (() => void)[] = []
  const session = { id: 'session-fast', header: { id: 'session-fast', cwd: root, origin: 'user' as const } }
  const agent = { session }
  const services: Record<string, unknown> = {
    sessions: { get: (id: string) => (id === 'session-fast' ? session : undefined) },
    workingDirectory: {
      get: () => root,
      ensure: async () => { ensureCalls += 1; return root },
      host: () => undefined,
    },
    sessionController: {
      resolveAgent: async () => { resolveCalls += 1; return { agent } },
    },
  }
  const effect = (fn: () => () => void) => { const c = fn(); cleanups.push(c); return c }
  const scope = { get: (k: string) => services[k], effect, connection: { fetch: { register: (r: MockRoute) => (routes.push(r), () => {}) } } }
  const ctx = {
    fiber: { id: 'fbcc-fast' },
    get: (k: string) => services[k],
    systemPrompt: { getSectionOrder: () => 9000, section: () => () => {} },
    inject: (deps: readonly string[], cb: (s: unknown) => void) => { if (deps.includes('connection')) cb(scope) },
    effect,
    on: () => () => {},
    emit: () => {},
  }
  apply(ctx as unknown as Context, Config({}))
  t.after(() => { for (const c of cleanups.reverse()) c() })

  const route = routes[0]!
  const listed = await post(route, { action: 'list', sessionId: 'session-fast', scope: 'active' })
  assert.equal(listed.status, 200)
  assert.equal(resolveCalls, 0)
  assert.equal(ensureCalls, 0)
  assert.deepEqual(listed.json.counts, { active: 1, archivedFormal: 0, archivedDeadbeef: 0 })

  const previewed = await post(route, { action: 'preview', sessionId: 'session-fast', task: 'tasks/2026-12-29-stub' })
  assert.equal(previewed.status, 200)
  assert.equal(previewed.json.text, '# Stub\n')
  assert.equal(resolveCalls, 0)
  assert.equal(ensureCalls, 0)

  const established = await post(route, { action: 'establish', sessionId: 'session-fast', task: 'tasks/2026-12-29-stub' })
  assert.equal(established.status, 200)
  assert.equal(established.json.hadPlaceholder, true)
  assert.equal(established.json.metadataPath, 'tasks/2026-12-29-stub/.fbcc.json')
  assert.equal(resolveCalls, 0)

  const handoff = await post(route, { action: 'handoff', sessionId: 'session-fast', task: '2026-12-29-stub' })
  assert.equal(handoff.status, 200)
  assert.equal(resolveCalls, 0)
  assert.equal(ensureCalls, 0)
})

test('workspace .fbcc/config.json scopes prompt, tool sandbox, handoff opening, and route writes', async () => {
  const wsConfigured = mkdtempSync(join(tmpdir(), 'fbcc-host-wscfg-a-'))
  const wsPlain = mkdtempSync(join(tmpdir(), 'fbcc-host-wscfg-b-'))
  try {
    mkdirSync(join(wsConfigured, '.fbcc'), { recursive: true })
    writeFileSync(join(wsConfigured, '.fbcc', 'config.json'), JSON.stringify({
      contextDir: 'ws-records',
      archiveRootDir: 'ws-archive',
      placeholderByDefault: true,
      requireTemplate: true,
      opening: { mode: 'custom', template: 'Pick up {{dir}}/' },
    }), 'utf8')
    mkdirSync(join(wsConfigured, 'ws-records', '2026-12-25-demo'), { recursive: true })
    writeFileSync(join(wsConfigured, 'ws-records', '2026-12-25-demo', 'README.md'), '# Demo\n', 'utf8')

    const host = createMockHost({
      sessionCwd: wsConfigured,
      sandboxMode: 'workspace-write',
      workspaces: { 'ws-a': wsConfigured, 'ws-b': wsPlain },
    })
    apply(host.ctx, { placeholderByDefault: false })

    // Per-session prompt rendering isolates configured vs plain workspaces and skips remote hosts.
    const render = host.sections[0]!.text as (context: AssembleContext) => string
    const promptA = render({ session: { header: { origin: 'user', cwd: wsConfigured } } } as AssembleContext)
    assert.equal(promptA, resolvePromptText({ contextDir: 'ws-records', placeholderByDefault: true }))
    // Uninitialized workspaces return an empty system prompt until explicitly enabled.
    const promptB = render({ session: { header: { origin: 'user', cwd: wsPlain } } } as AssembleContext)
    assert.equal(promptB, '')

    const remoteHost = createMockHost({ sessionCwd: wsConfigured, remoteHost: { id: 'ssh-1', cwd: '/remote' } })
    apply(remoteHost.ctx, {})
    const remoteRender = remoteHost.sections[0]!.text as (context: AssembleContext) => string
    assert.equal(remoteRender({ session: { header: { origin: 'user', cwd: wsConfigured } } } as AssembleContext), '')

    // Tool enforces workspace requireTemplate and placeholderByDefault.
    const tool = host.toolRegistries[0]!.get(TOOL_NAME, host.agent)!
    const blocked = await tool.execute({ action: 'create', slug: 'no-tpl', date: '2026-12-25' }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(blocked.reason, 'missing-template')
    mkdirSync(join(wsConfigured, 'ws-records', '_template'), { recursive: true })
    writeFileSync(join(wsConfigured, 'ws-records', '_template', 'README.md'), '# {{title}}\n', 'utf8')
    const created = await tool.execute({ action: 'create', slug: 'stub', date: '2026-12-25' }, makeExec(host.agent)) as Record<string, unknown>
    assert.equal(created.hasPlaceholder, true)
    assert.equal(created.metadataPath, 'ws-records/2026-12-25-stub/.fbcc.json')

    // Route handoff settles openingText directly (without workspaceOpening); workspace-config-get/set validates strictly and emits system-prompt/change.
    const route = host.routes.find(item => item.path === RECORDS_API_PATH)!
    const handoff = await post(route, { action: 'handoff', sessionId: 'session-1', task: 'demo', locale: 'en' })
    assert.equal(handoff.status, 200)
    assert.equal(handoff.json.openingText, 'Pick up ws-records/')
    assert.equal('workspaceOpening' in handoff.json, false)

    // Built-in opening follows the client-supplied locale on handoff requests.
    const wsDefault = mkdtempSync(join(tmpdir(), 'fbcc-host-wscfg-c-'))
    try {
      mkdirSync(join(wsDefault, '.fbcc'), { recursive: true })
      writeFileSync(join(wsDefault, '.fbcc', 'config.json'), '{}\n', 'utf8')
      mkdirSync(join(wsDefault, 'tasks', '2026-12-25-plain'), { recursive: true })
      writeFileSync(join(wsDefault, 'tasks', '2026-12-25-plain', 'README.md'), '# Plain\n', 'utf8')
      const defaultHost = createMockHost({ sessionCwd: wsDefault, sandboxMode: 'workspace-write' })
      apply(defaultHost.ctx, { placeholderByDefault: false })
      const defaultRoute = defaultHost.routes.find(item => item.path === RECORDS_API_PATH)!
      const zhHandoff = await post(defaultRoute, { action: 'handoff', sessionId: 'session-1', task: 'plain', locale: 'zh' })
      const enHandoff = await post(defaultRoute, { action: 'handoff', sessionId: 'session-1', task: 'plain', locale: 'en' })
      assert.equal(zhHandoff.status, 200)
      assert.equal(enHandoff.status, 200)
      assert.ok(String(zhHandoff.json.openingText).includes('先阅读上述上下文记录'))
      assert.ok(String(enHandoff.json.openingText).includes('Read the referenced context above'))
    } finally {
      rmSync(wsDefault, { recursive: true, force: true })
    }

    const getA = await post(route, { action: 'workspace-config-get', workspaceId: 'ws-a' })
    assert.equal(getA.status, 200)
    assert.equal((getA.json.effective as { contextDir: string }).contextDir, 'ws-records')
    assert.equal((getA.json.effective as { archiveRootDir: string }).archiveRootDir, 'ws-archive')
    for (const patch of [
      { prompt: { mode: 'disabled' } }, { contextDir: '/abs' }, { archiveRootDir: '/abs' },
    ]) {
      assert.equal((await post(route, { action: 'workspace-config-set', workspaceId: 'ws-b', patch })).status, 400)
    }

    // Changing folders is refused while the old one holds records, and setting config requires enabling first.
    const emittedBefore = host.emitted.length
    assert.equal((await post(route, { action: 'workspace-config-set', workspaceId: 'ws-b', patch: { requireTemplate: true } })).status, 404)
    assert.equal((await post(route, { action: 'workspace-enable', workspaceId: 'ws-b', contained: 'yes' })).status, 400)
    assert.equal((await post(route, { action: 'workspace-enable', sessionId: 'session-1' })).status, 400)
    assert.equal((await post(route, { action: 'workspace-disable', sessionId: 'session-1' })).status, 400)
    assert.equal((await post(route, { action: 'workspace-disable', workspaceId: 'ws-b', extra: true })).status, 400)
    const enabledB = await post(route, { action: 'workspace-enable', workspaceId: 'ws-b' })
    assert.equal(enabledB.status, 200)
    assert.equal(enabledB.json.enabled, true)
    assert.equal(host.emitted.length, emittedBefore + 1)
    assert.equal(render({ session: { header: { origin: 'user', cwd: wsPlain } } } as AssembleContext), resolvePromptText({ contextDir: 'tasks', placeholderByDefault: false }))
    for (const patch of [
      { contextDir: 'notes', archiveRootDir: 'notes/old' }, { contextDir: 'archive' },
    ]) {
      assert.equal((await post(route, { action: 'workspace-config-set', workspaceId: 'ws-b', patch })).status, 400)
    }
    const setB = await post(route, {
      action: 'workspace-config-set',
      workspaceId: 'ws-b',
      patch: { contextDir: 'notes', archiveRootDir: 'old', placeholderByDefault: true, requireTemplate: true },
    })
    assert.equal(setB.status, 200)
    assert.equal(host.emitted.length, emittedBefore + 2)
    assert.deepEqual(
      JSON.parse(readFileSync(join(wsPlain, '.fbcc', 'config.json'), 'utf8')),
      { contextDir: 'notes', archiveRootDir: 'old', placeholderByDefault: true, requireTemplate: true },
    )
    assert.equal((setB.json.effective as { archiveRootDir: string }).archiveRootDir, 'old')

    const resetB = await post(route, { action: 'workspace-config-set', workspaceId: 'ws-b', reset: true })
    assert.equal(resetB.status, 200)
    assert.equal(readFileSync(join(wsPlain, '.fbcc', 'config.json'), 'utf8'), '{}\n')
    assert.equal(host.emitted.length, emittedBefore + 3)

    const disabledB = await post(route, { action: 'workspace-disable', workspaceId: 'ws-b' })
    assert.equal(disabledB.status, 200)
    assert.equal(disabledB.json.enabled, false)
    assert.equal(render({ session: { header: { origin: 'user', cwd: wsPlain } } } as AssembleContext), '')
    assert.equal(host.emitted.length, emittedBefore + 4)

    const enabledContainedB = await post(route, { action: 'workspace-enable', workspaceId: 'ws-b', contained: true })
    assert.equal(enabledContainedB.status, 200)
    assert.equal(enabledContainedB.json.enabled, true)
    assert.equal((enabledContainedB.json.effective as { contextDir: string }).contextDir, '.fbcc/tasks')
    assert.equal((enabledContainedB.json.effective as { archiveRootDir: string }).archiveRootDir, '.fbcc/archive')
    assert.equal(host.emitted.length, emittedBefore + 5)
  } finally {
    rmSync(wsConfigured, { recursive: true, force: true })
    rmSync(wsPlain, { recursive: true, force: true })
  }
})

test('disposing host scope aborts in-flight records route work via composite signal', async () => {
  let ensureSignal: AbortSignal | undefined
  let markStarted!: () => void
  const started = new Promise<void>(resolve => { markStarted = resolve })
  const routes: MockRoute[] = []
  const cleanups: (() => void | Promise<void>)[] = []
  const session = { id: 'session-1', header: { id: 'session-1', origin: 'user' as const } }
  const agent = { session }
  const services: Record<string, unknown> = {
    workingDirectory: {
      get: () => undefined,
      host: () => undefined,
      ensure: async (_agent: unknown, signal: AbortSignal) => {
        ensureSignal = signal
        markStarted()
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason ?? new Error('aborted')), { once: true })
        })
        return '/repo'
      },
    },
    sessionController: { resolveAgent: async () => ({ agent }) },
  }
  const effect = (fn: () => () => void | Promise<void>) => {
    const cleanup = fn()
    cleanups.push(cleanup)
    return cleanup
  }
  const scope = {
    get: (key: string) => services[key],
    effect,
    connection: { fetch: { register: (route: MockRoute) => (routes.push(route), () => { routes.splice(routes.indexOf(route), 1) }) } },
  }
  const ctx = {
    fiber: { id: 'fbcc-fiber' },
    get: (key: string) => services[key],
    systemPrompt: { getSectionOrder: () => 9000, section: () => () => {} },
    inject: (deps: readonly string[], cb: (s: unknown) => void) => {
      if (deps.includes('connection')) cb(scope)
    },
    effect,
    on: () => () => {},
    emit: () => {},
  }

  apply(ctx as unknown as Context, Config({}))
  const route = routes.find(item => item.path === RECORDS_API_PATH)!
  assert.ok(route)

  const pending = route.fetch(new Request(`http://localhost${RECORDS_API_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'list', sessionId: 'session-1' }),
  }))
  await started
  assert.equal(ensureSignal?.aborted, false)

  for (const cleanup of cleanups.reverse()) await cleanup()
  assert.equal(ensureSignal?.aborted, true)
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(routes.length, 0)
})

test('child directories and repo folders stay disabled without local .fbcc/config.json and reject childRepos', async t => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'fbcc-host-noinherit-')))
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  const gitChild = join(parent, 'plugins', 'alpha')
  const jjChild = join(parent, 'other', 'beta')
  const subFolder = join(parent, 'docs')
  mkdirSync(join(parent, '.fbcc'), { recursive: true })
  writeFileSync(join(parent, '.fbcc', 'config.json'), JSON.stringify({
    contextDir: 'records',
    opening: { mode: 'custom', template: 'Resume {{dir}}/' },
  }), 'utf8')
  mkdirSync(join(gitChild, '.git'), { recursive: true })
  mkdirSync(join(jjChild, '.jj'), { recursive: true })
  mkdirSync(subFolder, { recursive: true })

  const host = createMockHost({
    sessionCwd: subFolder,
    workspaces: {
      parent,
      sub: subFolder,
      gitChild,
      jjChild,
    },
  })
  apply(host.ctx, {})
  t.after(host.dispose)
  const route = host.routes[0]!
  const render = host.sections[0]!.text as (context: AssembleContext) => string

  for (const [id, dir] of [['sub', subFolder], ['gitChild', gitChild], ['jjChild', jjChild]] as const) {
    assert.equal(render({ session: { header: { origin: 'user', cwd: dir } } } as AssembleContext), '')
    const cfg = await post(route, { action: 'workspace-config-get', workspaceId: id })
    assert.equal(cfg.status, 200)
    assert.equal(cfg.json.enabled, false)
    assert.equal(cfg.json.rootDir, dir)
    assert.equal((await post(route, { action: 'workspace-config-set', workspaceId: id, patch: { requireTemplate: true } })).status, 404)
  }

  assert.equal((await post(route, { action: 'workspace-config-set', workspaceId: 'parent', patch: { childRepos: ['plugins'] } })).status, 400)
})
