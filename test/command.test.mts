import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import React from 'react'
import * as jsxRuntime from 'react/jsx-runtime'
import type { Context } from '@deepseek-ai/cordis'
import { DEFAULT_OPENINGS } from '@miorin/file-based-context-continuation/core'
import { CONTINUE_COMMAND_NAME, RECORDS_API_PATH } from '../lib/dsh.js'
import { createCommandTest } from './command-test.mts'

const CLIENT_JS = readFileSync(resolve(import.meta.dirname, '..', 'client.js'), 'utf8')

function loadBuiltClient(fetchImpl: typeof fetch) {
  let loaded: {
    factory: (require: (id: string) => unknown) => {
      apply: (ctx: Context) => void
    }
  } | undefined

  const modules: Record<string, unknown> = {
    react: React,
    'react/jsx-runtime': jsxRuntime,
    '@deepseek-ai/dsh-client-ui-primitives': { Tooltip: ({ children }: { children: React.ReactNode }) => children },
    '@miorin/dsh-plugin-knobs-ui': {},
  }
  const loader = {
    load(entry: { factory: (require: (id: string) => unknown) => { apply: (ctx: Context) => void } }) {
      loaded = entry
    },
  }
  vm.runInNewContext(CLIENT_JS, {
    window: { __ModuleLoader__: loader },
    fetch: fetchImpl,
    AbortController,
    AbortSignal,
    Response,
    Request,
    URL,
    console,
    setTimeout,
    clearTimeout,
  })
  assert.ok(loaded)
  return loaded.factory((id) => {
    if (id in modules) return modules[id]
    throw new Error(`Unexpected module request: ${id}`)
  })
}

function makeHarness(options: {
  readonly locale: string
  readonly records: readonly { name: string; title: string; files: readonly string[]; hasPlaceholder: boolean }[]
}) {
  const app = createCommandTest({
    resolveFrom: resolve(import.meta.dirname, '..'),
    locale: options.locale,
  })
  const createdSessions: unknown[] = []
  const addedRefs: unknown[] = []
  const draftInits: unknown[] = []
  const openedSessions: string[] = []
  const fetchCalls: Record<string, unknown>[] = []

  const fetchImpl: typeof fetch = async (input, init) => {
    assert.equal(String(input), RECORDS_API_PATH)
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    fetchCalls.push(body)
    if (body.action === 'list') {
      return Response.json({ ok: true, action: 'list', contextDir: 'notes', records: options.records })
    }
    if (body.action === 'handoff') {
      const hit = options.records.find(r => r.name === body.task || r.name.endsWith(`-${String(body.task)}`))
      if (!hit) {
        return Response.json({ ok: false, reason: 'not-found', message: 'Not found' }, { status: 404 })
      }
      return Response.json({
        ok: true,
        action: 'handoff',
        contextDir: 'notes',
        targets: [{
          kind: 'directory',
          path: `/repo/notes/${hit.name}/`,
          subpath: `${hit.name}/`,
          label: `${hit.name}/`,
          mention: `@/repo/notes/${hit.name}/`,
        }],
      })
    }
    return Response.json({ ok: false, reason: 'invalid' }, { status: 400 })
  }

  const plugin = loadBuiltClient(fetchImpl)
  const cleanups: (() => void)[] = []
  const sessions = {
    list: { getSnapshot: () => ({ byId: { 'session-1': { id: 'session-1', cwd: '/repo', projectionValues: {} } } }) },
    binding: (id: string) => ({ ctx: { sessionId: id }, session: { id } }),
    sessionOf: (actx: unknown) => (actx === app.actx ? { id: 'session-1' } : undefined),
    subagentAddress: () => undefined,
    async create(opts: unknown) {
      createdSessions.push(opts)
      return 's-new'
    },
    async using<T>(id: string, _opts: unknown, fn: (ref: { binding: { ctx: { sessionId: string } } }) => Promise<T>) {
      return fn({ binding: { ctx: { sessionId: id } } })
    },
  }
  // Ensure `sessionOf(app.actx)` matches `binding(sessionId).session`.
  const sharedSession = { id: 'session-1' }
  sessions.binding = (id: string) => ({ ctx: { sessionId: id }, session: sharedSession })
  sessions.sessionOf = () => sharedSession

  const ctx = {
    locale: app.locale,
    sessions,
    workspaces: { list: { getSnapshot: () => ({ items: [{ workspaceId: 'ws-1', path: '/repo', sessionIds: ['session-1'] }], archivedSessionIds: [] }) } },
    uiWorkspace: { openSession: (id: string) => { openedSessions.push(id) } },
    conversation: {
      input: {
        for: () => ({
          addReferences: (refs: unknown[]) => { addedRefs.push(...refs); return true },
          notify: () => {},
          focus: () => {},
        }),
        requestDraftInitialization: (_binding: unknown, opts: unknown) => {
          draftInits.push(opts)
          return 'applied'
        },
      },
    },
    slots: {
      inject: () => () => {},
      register: () => () => {},
    },
    commandUi: app.commandUi,
    inputTriggers: app.inputTriggers,
    inject(deps: readonly string[], fn: (scope: unknown) => void) {
      if (deps.includes('commandUi') && deps.includes('inputTriggers')) fn(ctx)
    },
    effect(fn: () => () => void) {
      const dispose = fn()
      cleanups.push(dispose)
      return dispose
    },
  }

  plugin.apply(ctx as unknown as Context)
  return {
    app,
    createdSessions,
    addedRefs,
    draftInits,
    openedSessions,
    fetchCalls,
    dispose() {
      for (const fn of cleanups.reverse()) fn()
      app.dispose()
    },
  }
}

test('/context-continue searches in zh/en, opens popup picker, and continues selected record', async () => {
  const h = makeHarness({
    locale: 'zh',
    records: [
      { name: '2026-11-18-older', title: '更早记录', files: ['README.md'], hasPlaceholder: false },
      { name: '2026-12-24-auth', title: '登录流程排查', files: ['README.md', 'plan.md'], hasPlaceholder: true },
    ],
  })
  try {
    await h.app.edit('/上下文')
    assert.equal(h.app.rows().find(r => r.highlighted)?.name, CONTINUE_COMMAND_NAME)

    await h.app.edit('/context-continue')
    assert.equal(h.app.rows().find(r => r.highlighted)?.name, CONTINUE_COMMAND_NAME)

    await h.app.setLocale('en')
    await h.app.edit('/continue')
    assert.equal(h.app.rows().find(r => r.highlighted)?.name, CONTINUE_COMMAND_NAME)

    h.app.pick(CONTINUE_COMMAND_NAME)
    await h.app.flush()
    await new Promise(resolveTick => setTimeout(resolveTick, 10))
    const state = h.app.popupState()
    assert.equal(state.options.length, 2)
    assert.equal(state.options[0]!.id, '2026-12-24-auth')
    assert.equal(state.options[1]!.id, '2026-11-18-older')
    assert.ok(state.options[0]!.detail?.includes('placeholder'))

    await h.app.popup.select(0)
    await new Promise(resolveTick => setTimeout(resolveTick, 10))
    assert.equal(h.createdSessions.length, 1, `popup state: ${JSON.stringify(h.app.popupState())}, fetchCalls: ${JSON.stringify(h.fetchCalls)}`)
    assert.deepEqual(h.openedSessions, ['s-new'])
    assert.equal(h.addedRefs.length, 1)
    assert.deepEqual(JSON.parse(JSON.stringify(h.addedRefs)), [{
      source: 'reference',
      ref: '@/repo/notes/2026-12-24-auth/',
      label: '2026-12-24-auth/',
      appearance: 'folder',
      clipboardText: '@/repo/notes/2026-12-24-auth/',
    }])
    assert.deepEqual(JSON.parse(JSON.stringify(h.draftInits)), [{ prompt: DEFAULT_OPENINGS.en, whenDraftExists: 'append' }])
  } finally {
    h.dispose()
  }
})

test('/context-continue direct argument continues, rejects unknown records and attachments without sending chat', async () => {
  const h = makeHarness({
    locale: 'zh',
    records: [
      { name: '2026-12-24-demo', title: 'Demo', files: ['README.md'], hasPlaceholder: false },
    ],
  })
  try {
    // Unknown record returns error and preserves draft.
    await h.app.edit('/context-continue missing')
    const missingClaim = await h.app.adjudicate()
    assert.ok(missingClaim && 'claim' in missingClaim)
    const missingResult = await missingClaim.claim.submit('missing', h.app.actx, [])
    assert.equal(missingResult.kind, 'error')
    assert.ok(missingResult.text.includes('missing'))
    assert.equal(h.createdSessions.length, 0)

    // Attachment is rejected before calling route.
    const attachResult = await missingClaim.claim.submit('demo', h.app.actx, [{ id: 'a1' } as never])
    assert.equal(attachResult.kind, 'error')
    assert.equal(h.createdSessions.length, 0)

    // Valid slug succeeds.
    const okResult = await missingClaim.claim.submit('demo', h.app.actx, [])
    assert.equal(okResult.kind, 'success')
    assert.equal(h.createdSessions.length, 1)
    assert.deepEqual(JSON.parse(JSON.stringify(h.draftInits)), [{ prompt: DEFAULT_OPENINGS.zh, whenDraftExists: 'append' }])
  } finally {
    h.dispose()
  }
})
