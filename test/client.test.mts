import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test, { after } from 'node:test'
import vm from 'node:vm'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import * as jsxRuntime from 'react/jsx-runtime'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { DEFAULT_CONFIG, type ContextContinuationConfig } from '@miorin/file-based-context-continuation/core'

const CLIENT_JS = readFileSync(resolve(import.meta.dirname, '..', 'client.js'), 'utf8')

type NarrowSummary = Pick<SessionSummary, 'id' | 'cwd' | 'projectionValues'>
type NarrowWorkspace = Pick<WorkspaceView, 'workspaceId' | 'path' | 'sessionIds'>

type _AssertSummary = SessionSummary extends NarrowSummary ? true : never
type _AssertWorkspace = WorkspaceView extends NarrowWorkspace ? true : never
const _typeCheck: [_AssertSummary, _AssertWorkspace] = [true, true]
void _typeCheck

const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

function setupDom() {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  })
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    Element: globalThis.Element,
    Event: globalThis.Event,
    MouseEvent: globalThis.MouseEvent,
    KeyboardEvent: globalThis.KeyboardEvent,
    IS_REACT_ACT_ENVIRONMENT: (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT,
  }
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Event: dom.window.Event,
    MouseEvent: dom.window.MouseEvent,
    KeyboardEvent: dom.window.KeyboardEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  return {
    dom,
    restore() {
      Object.assign(globalThis, prev)
      if (prevNavDesc !== undefined) Object.defineProperty(globalThis, 'navigator', prevNavDesc)
      else delete (globalThis as { navigator?: unknown }).navigator
      dom.window.close()
    },
  }
}

// Install JSDOM globals before importing react-dom/client so React detects modern input events.
const sharedDom = setupDom()
const { createRoot } = await import('react-dom/client')
type Root = ReturnType<typeof createRoot>
after(() => { sharedDom.restore() })

function loadClientModule() {
  let loaded: {
    id: string
    factory: (require: (id: string) => unknown) => {
      inject: readonly string[]
      apply: (ctx: Context) => void
    }
  } | undefined

  const primitives = {
    Tooltip: ({ label, children }: { label: string; children: React.ReactElement<{ title?: string }> }) =>
      React.createElement('span', { 'data-tooltip-label': label }, children),
    Button: React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement> & { icon?: React.ReactNode; variant?: string; size?: string }>(
      ({ icon, variant: _v, size: _s, children, ...rest }, ref) =>
        React.createElement('button', { ...rest, ref, type: rest.type ?? 'button' }, icon, children),
    ),
    Input: React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement> & { size?: string }>(
      ({ size: _s, ...rest }, ref) => React.createElement('input', { ...rest, ref }),
    ),
    StateDot: ({ state }: { state: string }) => React.createElement('span', { 'data-state-dot': state }),
    Switch: ({ checked, onChange, label, disabled, describedBy }: {
      checked: boolean
      onChange: (next: boolean) => void
      label: string
      disabled?: boolean
      describedBy?: string
    }) => React.createElement('button', {
      type: 'button',
      role: 'switch',
      'aria-checked': checked,
      'aria-label': label,
      'aria-describedby': describedBy,
      disabled,
      onClick: () => onChange(!checked),
    }),
    IconContextInjectionOutlineMedium: () => React.createElement('svg', { 'data-icon': 'context' }),
    IconFolderOpenOutlineMedium: () => React.createElement('svg', { 'data-icon': 'folder' }),
    IconListPenOutlineMedium: () => React.createElement('svg', { 'data-icon': 'placeholder' }),
    IconNewChatOutlineMedium: () => React.createElement('svg', { 'data-icon': 'new-chat' }),
    IconRefreshOutlineRegular: () => React.createElement('svg', { 'data-icon': 'refresh' }),
  }

  const fakeWindow = {
    __ModuleLoader__: {
      load(entry: typeof loaded) { loaded = entry },
    },
  }
  vm.runInNewContext(CLIENT_JS, {
    window: fakeWindow,
    document: globalThis.document,
    navigator: globalThis.navigator,
    AbortController,
    URL,
    console,
    setTimeout,
    clearTimeout,
  })
  assert.ok(loaded, 'client.js must register with __ModuleLoader__')
  assert.equal(loaded.id, '@miorin/dsh-file-based-context-continuation')

  const mod = loaded.factory((specifier: string) => {
    if (specifier === 'react') return React
    if (specifier === 'react/jsx-runtime') return jsxRuntime
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`Unexpected runtime require: ${specifier}`)
  })
  return mod
}

function createFakeForm(initial: ConfigFormSnapshot<ContextContinuationConfig>) {
  let snapshot = initial
  const listeners = new Set<() => void>()
  const calls: { kind: 'set' | 'unset'; field: string; value?: unknown }[] = []

  const emit = () => {
    for (const listener of [...listeners]) listener()
  }

  const form: ConfigForm<ContextContinuationConfig> = {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    async mutate() { return false },
    async set(field, value) {
      calls.push({ kind: 'set', field, value })
      const userObj = (snapshot.user && typeof snapshot.user === 'object' ? { ...(snapshot.user as Record<string, unknown>) } : {})
      userObj[field] = value
      const nextVal = { ...(snapshot.value ?? DEFAULT_CONFIG), [field]: value }
      snapshot = { ...snapshot, value: nextVal, user: userObj, revision: (snapshot.revision ?? 0) + 1 }
      emit()
      return true
    },
    async unset(field) {
      calls.push({ kind: 'unset', field })
      const userObj = (snapshot.user && typeof snapshot.user === 'object' ? { ...(snapshot.user as Record<string, unknown>) } : {})
      delete userObj[field]
      const nextVal = { ...(snapshot.value ?? DEFAULT_CONFIG), [field]: DEFAULT_CONFIG[field as keyof ContextContinuationConfig] }
      snapshot = { ...snapshot, value: nextVal, user: userObj, revision: (snapshot.revision ?? 0) + 1 }
      emit()
      return true
    },
  }
  return {
    form,
    calls,
    update(next: ConfigFormSnapshot<ContextContinuationConfig>) {
      snapshot = next
      emit()
    },
  }
}

function createMockClient(options: {
  locale?: string
  form: ConfigForm<ContextContinuationConfig>
  createErrorOnce?: Error
}) {
  let activeLocale = options.locale ?? 'en'
  const dicts = new Map<string, Record<string, Record<string, string>>>()
  const registeredSlots = new Map<string, { options: Record<string, unknown>; Component: React.ComponentType<any> }>()
  const createdSessions: Record<string, unknown>[] = []
  const addedRefs: unknown[] = []
  const draftInits: unknown[] = []
  const openedSessions: string[] = []
  const archivedSessions: string[] = []
  const notices: { sessionId: string; level: string; text: string }[] = []
  let focused = 0
  let pendingError = options.createErrorOnce

  const workspacesState = {
    items: [{
      workspaceId: 'ws-1',
      path: '/repo',
      sessionIds: ['s-source'],
    } satisfies NarrowWorkspace],
    archivedSessionIds: [] as string[],
  }

  const sessionsListState: { byId: Record<string, NarrowSummary> } = {
    byId: {
      's-source': {
        id: 's-source',
        cwd: '/repo',
        projectionValues: { agentPreset: 'coder' },
      } satisfies NarrowSummary,
    },
  }

  const t = (ns: string) => (key: string, params?: Record<string, unknown>) => {
    const raw = dicts.get(ns)?.[activeLocale]?.[key] ?? dicts.get(ns)?.en?.[key] ?? key
    if (!params) return raw
    return raw.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? ''))
  }

  const effectCleanups: (() => void)[] = []
  const ctx = {
    locale: {
      register(ns: string, table: Record<string, Record<string, string>>) {
        dicts.set(ns, table)
        return () => { dicts.delete(ns) }
      },
      getSnapshot: () => ({ active: activeLocale }),
    },
    slots: {
      inject(_name: string, fn: () => () => void) {
        return fn()
      },
      register(opts: Record<string, unknown>, Component: React.ComponentType<any>) {
        registeredSlots.set(String(opts.name), { options: opts, Component })
        return () => { registeredSlots.delete(String(opts.name)) }
      },
    },
    configForms: {
      get: () => options.form,
    },
    sessions: {
      list: {
        getSnapshot: () => sessionsListState,
        subscribe: () => () => {},
      },
      binding(id: string) {
        return { ctx: { sessionId: id } }
      },
      async create(opts: Record<string, unknown>) {
        createdSessions.push(opts)
        if (pendingError !== undefined) {
          const err = pendingError
          pendingError = undefined
          throw err
        }
        return 's-new'
      },
      async using<T>(id: string, _opts: unknown, fn: (ref: { binding: { ctx: { sessionId: string } } }) => Promise<T>) {
        return fn({ binding: { ctx: { sessionId: id } } })
      },
    },
    workspaces: {
      list: {
        getSnapshot: () => workspacesState,
      },
    },
    uiWorkspace: {
      openSession(id: string) { openedSessions.push(id) },
      async archiveSession(id: string) { archivedSessions.push(id) },
    },
    conversation: {
      input: {
        for(scopeCtx: { sessionId: string }) {
          return {
            addReferences(refs: unknown[]) {
              addedRefs.push(...refs)
              return true
            },
            notify(level: string, text: string) {
              notices.push({ sessionId: scopeCtx.sessionId, level, text })
            },
            focus() { focused += 1 },
          }
        },
        requestDraftInitialization(_binding: unknown, opts: unknown) {
          draftInits.push(opts)
          return 'applied'
        },
      },
    },
    inject(deps: readonly string[], fn: (scope: unknown) => void) {
      if (deps.every(dep => dep in ctx)) fn(ctx)
    },
    effect(fn: () => () => void) {
      const cleanup = fn()
      effectCleanups.push(cleanup)
      return cleanup
    },
  }

  return {
    ctx: ctx as unknown as Context,
    registeredSlots,
    createdSessions,
    addedRefs,
    draftInits,
    openedSessions,
    archivedSessions,
    notices,
    workspacesState,
    sessionsListState,
    t,
    setLocale(next: string) { activeLocale = next },
    getFocused: () => focused,
    dispose() {
      for (const cleanup of effectCleanups.reverse()) cleanup()
    },
  }
}

function makeChatSnapshot(messageId: string, markdown: string) {
  return {
    nodes: new Map([
      ['node-1', {
        key: 'node-1',
        kind: 'assistant-step',
        data: {
          finalNode: { messageId },
          blocks: [{ kind: 'text', text: markdown }],
        },
      }],
    ]),
  }
}

test('reply action hides without context links, branches with preset fallback, and archives on Alt-click', async () => {
  const container = document.getElementById('root')!
  container.innerHTML = ''
  let root: Root | undefined
  try {
    const mod = loadClientModule()
    const fakeForm = createFakeForm({
      status: 'ready',
      value: { ...DEFAULT_CONFIG },
      base: { ...DEFAULT_CONFIG },
      user: {},
      revision: 1,
      writable: true,
    })
    const presetError = Object.assign(new Error('missing preset'), {
      name: 'SessionCreateError',
      rpcError: { code: 'agent-preset/not-found' },
    })
    const client = createMockClient({ locale: 'zh', form: fakeForm.form, createErrorOnce: presetError })
    mod.apply(client.ctx)

    const actionEntry = client.registeredSlots.get('conversation.chat.assistant-actions')
    assert.ok(actionEntry, 'assistant action slot must be registered')
    const injected = (actionEntry.options.inject as () => Record<string, unknown>)()
    const Action = actionEntry.Component

    root = createRoot(container)

    const renderReply = async (markdown: string) => {
      const chat = makeChatSnapshot('m-1', markdown)
      await act(async () => {
        root!.render(React.createElement(Action, {
          ...injected,
          sessionId: 's-source',
          messageId: 'm-1',
          useChat: (sel: (s: unknown) => unknown) => sel(chat),
          useSessions: (sel: (s: unknown) => unknown) => sel(client.sessionsListState),
          useWorkspaces: (sel: (s: unknown) => unknown) => sel(client.workspacesState),
          useSession: (sel: (s: unknown) => unknown) => sel({ subagent: null }),
          useAccess: () => true,
          useWorkspaceAccess: () => true,
          t: client.t('dsh-file-based-context-continuation'),
        }))
      })
    }

    await renderReply('Just prose and [doc](docs/README.md) outside tasks, plus [root](tasks/).')
    assert.ok(!container.querySelector('[data-dsh-fbcc-trigger]'))

    await renderReply('Updated [README](tasks/2026-12-24-demo/README.md) and [my demo/](<tasks/my demo/>).')
    const button = container.querySelector<HTMLButtonElement>('[data-dsh-fbcc-trigger]')
    assert.ok(button, 'continue button must render when tasks/ targets are linked')
    assert.equal(button.getAttribute('data-atlas-landmark'), 'dsh-file-based-context-continuation')
    assert.equal(button.getAttribute('data-archive-safe'), '')

    await act(async () => {
      button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, altKey: true }))
    })

    // First attempt carried agentPreset, fell back cleanly after agent-preset/not-found.
    assert.deepEqual(plain(client.createdSessions), [
      { workspaceId: 'ws-1', agentPreset: 'coder' },
      { workspaceId: 'ws-1' },
    ])
    assert.deepEqual(plain(client.addedRefs), [
      {
        source: 'reference',
        ref: '@/repo/tasks/2026-12-24-demo/README.md',
        label: 'README.md',
        appearance: 'file',
        clipboardText: '@/repo/tasks/2026-12-24-demo/README.md',
      },
      {
        source: 'reference',
        ref: '@"/repo/tasks/my demo/"',
        label: 'my demo/',
        appearance: 'folder',
        clipboardText: '@"/repo/tasks/my demo/"',
      },
    ])
    assert.deepEqual(plain(client.draftInits), [{
      prompt: '先阅读上述上下文记录，承接其中的目标、已确认结论与未完事项，继续推进。',
      whenDraftExists: 'append',
    }])
    assert.deepEqual(plain(client.openedSessions), ['s-new'])
    assert.deepEqual(plain(client.archivedSessions), ['s-source'])
    assert.equal(client.getFocused(), 1)

    // projectionValues.workingDirectory takes precedence over cwd (e.g. Git worktrees).
    client.sessionsListState.byId['s-source'] = {
      id: 's-source',
      cwd: '/repo',
      projectionValues: { agentPreset: 'coder', workingDirectory: '/worktree-a' },
    }
    client.addedRefs.length = 0
    await renderReply('Updated [README](tasks/2026-12-24-demo/README.md).')
    const worktreeBtn = container.querySelector<HTMLButtonElement>('[data-dsh-fbcc-trigger]')!
    assert.ok(worktreeBtn)
    await act(async () => {
      worktreeBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    assert.deepEqual(plain(client.addedRefs), [{
      source: 'reference',
      ref: '@/worktree-a/tasks/2026-12-24-demo/README.md',
      label: 'README.md',
      appearance: 'file',
      clipboardText: '@/worktree-a/tasks/2026-12-24-demo/README.md',
    }])

    await act(async () => { root!.unmount() })
    root = undefined
    client.dispose()
    assert.ok(!document.querySelector('style[data-plugin="dsh-file-based-context-continuation"]'))
  } finally {
    if (root) await act(async () => { root!.unmount() })
    container.innerHTML = ''
    document.head.innerHTML = ''
  }
})

test('settings panel renders only in page view, validates contextDir, tracks locale default, and resets safely', async () => {
  const container = document.getElementById('root')!
  container.innerHTML = ''
  let root: Root | undefined
  try {
    const mod = loadClientModule()
    const fakeForm = createFakeForm({
      status: 'ready',
      value: { ...DEFAULT_CONFIG },
      base: { ...DEFAULT_CONFIG },
      user: {},
      revision: 1,
      writable: true,
    })
    const client = createMockClient({ locale: 'en', form: fakeForm.form })
    mod.apply(client.ctx)

    const settingsEntry = client.registeredSlots.get('plugins.bundle.config')
    assert.ok(settingsEntry, 'settings slot must be registered')
    const injected = (settingsEntry.options.inject as () => Record<string, unknown>)()
    const Settings = settingsEntry.Component

    root = createRoot(container)

    const renderView = async (view: 'summary' | 'page') => {
      await act(async () => {
        root!.render(React.createElement(Settings, {
          ...injected,
          view,
          t: client.t('dsh-file-based-context-continuation'),
        }))
      })
    }

    await renderView('summary')
    assert.ok(!container.querySelector('[data-dsh-fbcc-settings]'))

    await renderView('page')
    assert.ok(container.querySelector('[data-dsh-fbcc-settings]'))

    const dirInput = container.querySelector<HTMLInputElement>('input')!
    const placeholderSwitch = container.querySelector<HTMLButtonElement>('[data-dsh-fbcc-placeholder-switch] button[role="switch"]')!
    const promptTextarea = container.querySelector<HTMLTextAreaElement>('[data-dsh-fbcc-prompt-input]')!
    const openingTextarea = container.querySelector<HTMLTextAreaElement>('[data-dsh-fbcc-opening-input]')!
    assert.equal(placeholderSwitch.getAttribute('aria-checked'), 'false')
    assert.ok(!promptTextarea.value.includes('.deadbeef'))
    assert.ok(openingTextarea.value.includes('Read the referenced context above'))

    // Toggling placeholderByDefault updates form and switches the uncustomized prompt preview.
    await act(async () => {
      placeholderSwitch.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    assert.equal(placeholderSwitch.getAttribute('aria-checked'), 'true')
    assert.deepEqual(plain(fakeForm.calls.at(-1)), { kind: 'set', field: 'placeholderByDefault', value: true })
    assert.ok(promptTextarea.value.includes('.deadbeef'))

    await act(async () => {
      placeholderSwitch.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    assert.equal(placeholderSwitch.getAttribute('aria-checked'), 'false')
    assert.deepEqual(plain(fakeForm.calls.at(-1)), { kind: 'unset', field: 'placeholderByDefault' })
    assert.ok(!promptTextarea.value.includes('.deadbeef'))
    fakeForm.calls.length = 0

    // Switch locale while uncustomized: opening textarea tracks active UI language.
    client.setLocale('zh')
    await renderView('page')
    assert.ok(openingTextarea.value.includes('先阅读上述上下文记录'))

    // Invalid contextDir shows aria-invalid and blocks form.set.
    await act(async () => {
      dirInput.focus()
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
      setter.call(dirInput, '../outside')
      dirInput.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await act(async () => {
      dirInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    assert.equal(dirInput.getAttribute('aria-invalid'), 'true')
    assert.equal(fakeForm.calls.length, 0)

    // Valid contextDir commits normalized value.
    await act(async () => {
      dirInput.focus()
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
      setter.call(dirInput, './notes/work/')
      dirInput.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await act(async () => {
      dirInput.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    assert.deepEqual(plain(fakeForm.calls), [{ kind: 'set', field: 'contextDir', value: 'notes/work' }])

    // Edit opening prompt via Cmd+Enter, then click Reset while focused.
    await act(async () => {
      openingTextarea.focus()
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(openingTextarea, 'Custom opening for {{dir}}/')
      openingTextarea.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await act(async () => {
      openingTextarea.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }))
    })
    assert.deepEqual(plain(fakeForm.calls.at(-1)), { kind: 'set', field: 'openingTemplate', value: 'Custom opening for {{dir}}/' })

    const resetOpeningBtn = container.querySelector<HTMLButtonElement>('button[aria-label="将新对话开头恢复为默认值"]')!
    assert.ok(resetOpeningBtn)
    await act(async () => {
      resetOpeningBtn.dispatchEvent(new window.Event('pointerdown', { bubbles: true, cancelable: true }))
      resetOpeningBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    assert.notEqual(document.activeElement, openingTextarea)
    assert.deepEqual(plain(fakeForm.calls.at(-1)), { kind: 'unset', field: 'openingTemplate' })
    const callsAfterReset = fakeForm.calls.length
    await act(async () => {
      openingTextarea.dispatchEvent(new window.Event('blur', { bubbles: true }))
    })
    assert.equal(fakeForm.calls.length, callsAfterReset)

    // Custom prompt + placeholderByDefault=true shows the automatic placeholder rules hint.
    await act(async () => {
      placeholderSwitch.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    await act(async () => {
      promptTextarea.focus()
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(promptTextarea, 'Custom prompt for {{dir}}/')
      promptTextarea.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
    await act(async () => {
      promptTextarea.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }))
    })
    assert.ok(container.textContent?.includes('会自动追加 .deadbeef / establish'))

    await act(async () => { root!.unmount() })
    root = undefined
    client.dispose()
  } finally {
    if (root) await act(async () => { root!.unmount() })
    container.innerHTML = ''
    document.head.innerHTML = ''
  }
})
