import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test, { after } from 'node:test'
import React, { act } from 'react'
import * as jsxRuntime from 'react/jsx-runtime'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import { DEFAULT_CONFIG, DEFAULT_OPENINGS, type ContextContinuationConfig } from '@miorin/file-based-context-continuation/core'
import {
  createTestConfigForm,
  createTestContext,
  installDomEnvironment,
  loadClientBundle,
} from '@miorin/dsh-plugin-test-kit'
import { CONTINUE_COMMAND_NAME, RECORDS_API_PATH } from '../lib/dsh.js'
import { createCommandTest } from '@miorin/dsh-plugin-test-kit/command-test'

type NarrowSummary = Pick<SessionSummary, 'id' | 'cwd' | 'projectionValues'>
type NarrowWorkspace = Pick<WorkspaceView, 'workspaceId' | 'path' | 'sessionIds'>
type _Check = [SessionSummary extends NarrowSummary ? true : never, WorkspaceView extends NarrowWorkspace ? true : never]
void (undefined as unknown as _Check)

const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v))

// Install JSDOM globals before importing react-dom/client so React detects modern input events.
const dom = installDomEnvironment({
  fromUrl: import.meta.url,
  html: '<!doctype html><html><head></head><body><div id="root"></div></body></html>',
  url: 'http://localhost/',
})
const { createRoot } = await import('react-dom/client')
type Root = ReturnType<typeof createRoot>
after(() => { dom.restore() })

const CLIENT_BUNDLE_URL = new URL('../client.js', import.meta.url)

function loadClientModule(fetchImpl: typeof fetch = fetch) {
  const prevFetch = globalThis.fetch
  globalThis.fetch = fetchImpl
  const icon = (name: string) => () => React.createElement('svg', { 'data-icon': name })
  const primitives = {
    Tooltip: ({ label, children }: { label: string; children: React.ReactElement }) =>
      React.createElement('span', { 'data-tooltip-label': label }, children),
    Button: React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement> & { icon?: React.ReactNode; variant?: string; size?: string }>(
      ({ icon: i, variant: _v, size: _s, children, ...rest }, ref) => React.createElement('button', { ...rest, ref, type: rest.type ?? 'button' }, i, children),
    ),
    Checkbox: ({ checked, onChange, label, disabled, className }: { checked: boolean; onChange: (n: boolean) => void; label: string; disabled?: boolean; className?: string }) =>
      React.createElement(
        'label',
        { className },
        React.createElement('input', { type: 'checkbox', checked, disabled, 'aria-label': label, onChange: (e: React.ChangeEvent<HTMLInputElement>) => onChange(e.target.checked) }),
        label,
      ),
    Input: React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement> & { size?: string }>(
      ({ size: _s, ...rest }, ref) => React.createElement('input', { ...rest, ref }),
    ),
    SegmentedControl: ({ id, value, options, onChange, label, className }: {
      id: string
      value: string
      options: readonly { value: string; label: string; disabled?: boolean }[]
      onChange: (next: string) => void
      label: string
      className?: string
    }) => React.createElement(
      'div',
      { id, role: 'tablist', 'aria-label': label, className },
      ...options.map(opt => React.createElement(
        'button',
        {
          key: opt.value,
          type: 'button',
          role: 'tab',
          'aria-selected': opt.value === value,
          disabled: opt.disabled,
          onClick: () => { if (opt.value !== value) onChange(opt.value) },
        },
        opt.label,
      )),
    ),
    Tag: ({ tone, className, children }: { tone?: string; className?: string; children?: React.ReactNode }) =>
      React.createElement('span', { className, 'data-tag-tone': tone }, children),
    Modal: ({ open, onClose, title, closeLabel, description, className, children, footer }: {
      open: boolean
      onClose: () => void
      title: string
      closeLabel?: string
      description?: string
      className?: string
      children?: React.ReactNode
      footer?: React.ReactNode
    }) => open
      ? React.createElement(
        'div',
        { role: 'dialog', 'aria-label': title, className },
        React.createElement('h2', null, title),
        closeLabel ? React.createElement('button', { type: 'button', 'aria-label': closeLabel, onClick: onClose }) : null,
        description ? React.createElement('p', null, description) : null,
        children,
        footer,
      )
      : null,
    StateDot: ({ state }: { state: string }) => React.createElement('span', { 'data-state-dot': state }),
    Switch: ({ checked, onChange, label, disabled, describedBy }: { checked: boolean; onChange: (n: boolean) => void; label: string; disabled?: boolean; describedBy?: string }) =>
      React.createElement('button', { type: 'button', role: 'switch', 'aria-checked': checked, 'aria-label': label, 'aria-describedby': describedBy, disabled, onClick: () => onChange(!checked) }),
    IconContextInjectionOutlineMedium: icon('context'),
    IconFolderOpenOutlineMedium: icon('folder'),
    IconListPenOutlineMedium: icon('placeholder'),
    IconNewChatOutlineMedium: icon('new-chat'),
    IconRefreshOutlineRegular: icon('refresh'),
  }
  const loaded = loadClientBundle(CLIENT_BUNDLE_URL, {
    expectedId: '@miorin/dsh-file-based-context-continuation',
    react: React,
    jsxRuntime,
    primitives,
  })
  return {
    apply: (ctx: Context) => {
      globalThis.fetch = fetchImpl
      loaded.plugin.apply(ctx)
    },
    restoreFetch: () => { globalThis.fetch = prevFetch },
  }
}

function createFakeForm() {
  const form = createTestConfigForm<ContextContinuationConfig>({ ...DEFAULT_CONFIG }, {
    base: { ...DEFAULT_CONFIG },
  })
  const calls: { kind: 'set' | 'unset'; field: string; value?: unknown }[] = []
  const origSet = form.set.bind(form)
  const origUnset = form.unset.bind(form)
  form.set = async (field, value) => {
    calls.push({ kind: 'set', field: String(field), value })
    return origSet(field, value)
  }
  form.unset = async (field) => {
    calls.push({ kind: 'unset', field: String(field) })
    return origUnset(field)
  }
  return { form: form as unknown as ConfigForm<ContextContinuationConfig>, calls }
}

function createMockClient(opts: {
  locale?: string
  form?: ConfigForm<ContextContinuationConfig>
  createErrorOnce?: Error
  commandApp?: ReturnType<typeof createCommandTest>
  subagentAddr?: unknown
  remoteHost?: unknown
  withContextMenus?: boolean
  withSidebarRight?: boolean
  withShortcuts?: boolean
  mountedSession?: string | undefined
}) {
  let subagentAddr = opts.subagentAddr
  let remoteHost = opts.remoteHost
  let mountedSession: string | undefined = opts.mountedSession ?? 's-source'
  let sidebarExpanded = false
  let sidebarActiveKind: string | undefined
  const mountedListeners = new Set<() => void>()
  const registeredMenus: { id: string; target: string; order: number; resolve: (t: unknown, s: AbortSignal) => Promise<any[]> }[] = []
  const menuNotices: { text: string; success?: boolean }[] = []
  const registeredTabs: Record<string, any>[] = []
  const openedTabs: string[] = []
  const openedResources: { address: string; options?: unknown }[] = []
  const registeredShortcuts: Record<string, any>[] = []
  let toggleExpandedCalls = 0
  const createdSessions: Record<string, unknown>[] = []
  const addedRefs: unknown[] = []
  const draftInits: unknown[] = []
  const openedSessions: string[] = []
  const archivedSessions: string[] = []
  let focused = 0
  let pendingError = opts.createErrorOnce

  const workspacesState = {
    items: [{ workspaceId: 'ws-1', path: '/repo', sessionIds: ['s-source'] } satisfies NarrowWorkspace],
    archivedSessionIds: [] as string[],
  }
  const sessionsListState: { byId: Record<string, NarrowSummary & { updatedAt?: number }> } = {
    byId: { 's-source': { id: 's-source', cwd: '/repo', projectionValues: { agentPreset: 'coder' }, updatedAt: 100 } satisfies NarrowSummary & { updatedAt?: number } },
  }
  const sharedSession = {
    id: 's-source',
    projections: { faceOf: (key: string) => ({ getSnapshot: () => (key === 'workingDirectoryHost' ? remoteHost : null) }) },
  }

  const baseCtx = createTestContext({ activeLocale: opts.locale ?? 'en' })
  if (opts.commandApp) baseCtx.setService('locale', opts.commandApp.locale)
  if (opts.form) baseCtx.configForms.register('dsh-file-based-context-continuation', opts.form as any)
  else baseCtx.removeService('configForms')
  if (opts.commandApp) {
    baseCtx.setService('commandUi', opts.commandApp.commandUi)
    baseCtx.setService('inputTriggers', opts.commandApp.inputTriggers)
  }
  if (opts.withContextMenus) {
    baseCtx.setService('contextMenus', {
      register: (entry: typeof registeredMenus[number]) => {
        registeredMenus.push(entry)
        return () => { const idx = registeredMenus.indexOf(entry); if (idx !== -1) registeredMenus.splice(idx, 1) }
      },
      notify: (text: string, success?: boolean) => { menuNotices.push({ text, success }) },
    })
  }
  if (opts.withSidebarRight) {
    baseCtx.setService('sidebarRight', {
      mounted: {
        getSnapshot: () => mountedSession,
        subscribe: (listener: () => void) => {
          mountedListeners.add(listener)
          return () => { mountedListeners.delete(listener) }
        },
      },
      openTab: (kind: string) => {
        openedTabs.push(kind)
        sidebarExpanded = true
        sidebarActiveKind = kind
      },
      active: () => (sidebarActiveKind ? { kind: sidebarActiveKind } : undefined),
      isExpanded: () => sidebarExpanded,
      toggleExpanded: () => {
        toggleExpandedCalls += 1
        sidebarExpanded = !sidebarExpanded
      },
    })
    baseCtx.setService('sidebarRightTabs', {
      register: (def: Record<string, any>) => {
        registeredTabs.push(def)
        return () => { const idx = registeredTabs.indexOf(def); if (idx !== -1) registeredTabs.splice(idx, 1) }
      },
      candidates: (address: string) => (address.startsWith('dsh-resource://file/') ? [{ id: 'files' }] : []),
    })
  }
  if (opts.withShortcuts) {
    baseCtx.setService('shortcuts', {
      register: (cmd: Record<string, any>) => {
        registeredShortcuts.push(cmd)
        return () => { const idx = registeredShortcuts.indexOf(cmd); if (idx !== -1) registeredShortcuts.splice(idx, 1) }
      },
    })
  }
  baseCtx.setService('sessions', {
    list: { getSnapshot: () => sessionsListState, subscribe: () => () => {} },
    binding: (id: string) => ({ ctx: { sessionId: id }, session: sharedSession }),
    sessionOf: () => sharedSession,
    subagentAddress: () => subagentAddr,
    async create(args: Record<string, unknown>) {
      createdSessions.push(args)
      if (pendingError !== undefined) { const err = pendingError; pendingError = undefined; throw err }
      return 's-new'
    },
    async using<T>(id: string, _opts: unknown, fn: (ref: { binding: { ctx: { sessionId: string } } }) => Promise<T>) {
      return fn({ binding: { ctx: { sessionId: id } } })
    },
  })
  baseCtx.setService('workspaces', { list: { getSnapshot: () => workspacesState } })
  baseCtx.setService('uiWorkspace', {
    openSession: (id: string) => openedSessions.push(id),
    async archiveSession(id: string) { archivedSessions.push(id) },
  })
  baseCtx.setService('conversation', {
    input: {
      for: () => ({
        addReferences: (refs: unknown[]) => (addedRefs.push(...refs), true),
        notify: () => {},
        focus: () => { focused += 1 },
      }),
      requestDraftInitialization: (_b: unknown, o: unknown) => (draftInits.push(o), 'applied'),
    },
  })

  const registeredSlots = {
    get(name: string) {
      const entry = baseCtx.slots.entriesOfSlot(name)[0]
      return entry ? { options: entry.options as Record<string, unknown>, Component: entry.component as React.ComponentType<any> } : undefined
    },
  }

  return {
    ctx: baseCtx as unknown as Context,
    registeredSlots, registeredMenus, menuNotices, registeredTabs, openedTabs, openedResources, registeredShortcuts,
    createdSessions, addedRefs, draftInits, openedSessions, archivedSessions,
    workspacesState, sessionsListState,
    t: (ns: string) => baseCtx.locale.bind(ns),
    setLocale: (next: string) => { baseCtx.locale.setLocale(next) },
    setSubagent: (next: unknown) => { subagentAddr = next },
    setRemoteHost: (next: unknown) => { remoteHost = next },
    setMountedSession: (next: string | undefined) => {
      mountedSession = next
      for (const listener of mountedListeners) listener()
    },
    getToggleExpandedCalls: () => toggleExpandedCalls,
    getFocused: () => focused,
    dispose: () => { baseCtx.disposeSync() },
  }
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
  el.dispatchEvent(new window.Event('input', { bubbles: true }))
}

test('reply action restricts to root local sessions, host-verifies bare dirs into folder chips, and archives on Alt-click', async () => {
  const container = document.getElementById('root')!
  let root: Root | undefined
  const routeCalls: Record<string, unknown>[] = []
  const hostFetch: typeof fetch = async (input, init) => {
    assert.equal(String(input), RECORDS_API_PATH)
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    routeCalls.push(body)
    const paths = body.paths as string[]
    return Response.json({
      ok: true,
      action: 'handoff',
      contextDir: 'tasks',
      openingText: body.locale === 'zh' ? DEFAULT_OPENINGS.zh : DEFAULT_OPENINGS.en,
      targets: paths.map((p) => {
        const isDir = !p.endsWith('.md')
        const normalized = isDir && !p.endsWith('/') ? `${p}/` : p
        const label = normalized.split('/').filter(Boolean).at(-1)! + (isDir ? '/' : '')
        return {
          kind: isDir ? 'directory' : 'file',
          path: normalized,
          subpath: normalized.replace(/^.*\/tasks\//, ''),
          label,
          mention: /\s/u.test(normalized) ? `@"${normalized}"` : `@${normalized}`,
        }
      }),
    })
  }
  try {
    const presetError = Object.assign(new Error('missing'), { name: 'SessionCreateError', rpcError: { code: 'agent-preset/not-found' } })
    const client = createMockClient({ locale: 'zh', form: createFakeForm().form, createErrorOnce: presetError })
    loadClientModule(hostFetch).apply(client.ctx)

    const entry = client.registeredSlots.get('conversation.chat.assistant-actions')!
    const injected = (entry.options.inject as () => Record<string, unknown>)()
    root = createRoot(container)
    const render = async (markdown: string, extra: { subagent?: unknown; remoteHost?: unknown } = {}) => {
      const chat = { nodes: new Map([['n1', { key: 'n1', kind: 'assistant-step', data: { finalNode: { messageId: 'm-1' }, blocks: [{ kind: 'text', text: markdown }] } }]]) }
      await act(async () => {
        root!.render(React.createElement(entry.Component, {
          ...injected, sessionId: 's-source', messageId: 'm-1',
          useChat: (sel: (s: unknown) => unknown) => sel(chat),
          useSessions: (sel: (s: unknown) => unknown) => sel(client.sessionsListState),
          useWorkspaces: (sel: (s: unknown) => unknown) => sel(client.workspacesState),
          useSession: (sel: (s: unknown) => unknown) => sel({ subagent: extra.subagent ?? null }),
          useProjection: (key: string) => (key === 'workingDirectoryHost' ? (extra.remoteHost ?? null) : null),
          useAccess: () => true, useWorkspaceAccess: () => true,
          t: client.t('dsh-file-based-context-continuation'),
        }))
      })
    }

    await render('Outside [doc](docs/README.md) and root [tasks](tasks/).')
    assert.ok(!container.querySelector('[data-dsh-fbcc-trigger]'))

    // Both continuable subagents and remote execution hosts hide the button.
    await render('[README](tasks/2026-12-24-demo/README.md)', { subagent: { address: { mode: 'continuable' } } })
    assert.ok(!container.querySelector('[data-dsh-fbcc-trigger]'))
    await render('[README](tasks/2026-12-24-demo/README.md)', { remoteHost: { id: 'ssh-1', cwd: '/remote' } })
    assert.ok(!container.querySelector('[data-dsh-fbcc-trigger]'))

    // Bare directory link without trailing '/' is upgraded to a folder chip on click via Host route.
    await render('Updated [README](tasks/2026-12-24-demo/README.md) and [my demo](<tasks/my demo>).')
    const button = container.querySelector<HTMLButtonElement>('[data-dsh-fbcc-trigger]')!
    assert.ok(button.getAttribute('data-atlas-landmark') === 'dsh-file-based-context-continuation' && button.getAttribute('data-archive-safe') === '')
    await act(async () => { button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, altKey: true })) })

    assert.deepEqual(plain(routeCalls[0]), {
      action: 'handoff',
      sessionId: 's-source',
      paths: ['/repo/tasks/2026-12-24-demo/README.md', '/repo/tasks/my demo'],
      locale: 'zh',
    })
    assert.deepEqual(plain(client.createdSessions), [{ workspaceId: 'ws-1', agentPreset: 'coder' }, { workspaceId: 'ws-1' }])
    assert.deepEqual(plain(client.addedRefs), [
      { source: 'reference', ref: '@/repo/tasks/2026-12-24-demo/README.md', label: 'README.md', appearance: 'file', clipboardText: '@/repo/tasks/2026-12-24-demo/README.md' },
      { source: 'reference', ref: '@"/repo/tasks/my demo/"', label: 'my demo/', appearance: 'folder', clipboardText: '@"/repo/tasks/my demo/"' },
    ])
    assert.deepEqual(plain(client.draftInits), [{ prompt: DEFAULT_OPENINGS.zh, whenDraftExists: 'append' }])
    assert.deepEqual(plain(client.openedSessions), ['s-new'])
    assert.deepEqual(plain(client.archivedSessions), ['s-source'])
    assert.equal(client.getFocused(), 1)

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

test('settings panel persists typed TemplateConfig unions, tracks locale, and avoids reset/blur races', async () => {
  const container = document.getElementById('root')!
  let root: Root | undefined
  try {
    const fakeForm = createFakeForm()
    const client = createMockClient({ locale: 'en', form: fakeForm.form })
    loadClientModule().apply(client.ctx)
    const entry = client.registeredSlots.get('plugins.bundle.config')!
    const injected = (entry.options.inject as () => Record<string, unknown>)()
    root = createRoot(container)
    const renderView = async (view: 'summary' | 'page') => {
      await act(async () => { root!.render(React.createElement(entry.Component, { ...injected, view, t: client.t('dsh-file-based-context-continuation') })) })
    }

    await renderView('summary')
    assert.ok(!container.querySelector('[data-dsh-fbcc-settings]'))
    await renderView('page')

    assert.ok(!container.querySelector('input'))
    const placeholderSwitch = container.querySelector<HTMLButtonElement>('[data-dsh-fbcc-placeholder-switch] button[role="switch"]')!
    const promptTextarea = container.querySelector<HTMLTextAreaElement>('[data-dsh-fbcc-prompt-input]')!
    const openingTextarea = container.querySelector<HTMLTextAreaElement>('[data-dsh-fbcc-opening-input]')!
    assert.ok(placeholderSwitch.getAttribute('aria-checked') === 'false' && !promptTextarea.value.includes('.deadbeef') && openingTextarea.value.includes('Read the referenced context above'))

    await act(async () => { placeholderSwitch.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    assert.deepEqual(plain(fakeForm.calls.at(-1)), { kind: 'set', field: 'placeholderByDefault', value: true })
    assert.ok(promptTextarea.value.includes('.deadbeef'))
    await act(async () => { placeholderSwitch.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    assert.deepEqual(plain(fakeForm.calls.at(-1)), { kind: 'unset', field: 'placeholderByDefault' })
    fakeForm.calls.length = 0

    client.setLocale('zh')
    await renderView('page')
    assert.ok(openingTextarea.value.includes('先阅读上述上下文记录'))

    // Custom opening -> { mode: 'custom', template }, blank -> { mode: 'disabled' }, Reset -> unset.
    await act(async () => { openingTextarea.focus(); setFieldValue(openingTextarea, 'Custom {{dir}}/') })
    await act(async () => { openingTextarea.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true })) })
    assert.deepEqual(plain(fakeForm.calls.at(-1)), { kind: 'set', field: 'opening', value: { mode: 'custom', template: 'Custom {{dir}}/' } })

    await act(async () => { openingTextarea.focus(); setFieldValue(openingTextarea, '   ') })
    await act(async () => { openingTextarea.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true })) })
    assert.deepEqual(plain(fakeForm.calls.at(-1)), { kind: 'set', field: 'opening', value: { mode: 'disabled' } })

    const resetBtn = container.querySelector<HTMLButtonElement>('button[aria-label="将新对话开头恢复为默认值"]')!
    await act(async () => {
      resetBtn.dispatchEvent(new window.Event('pointerdown', { bubbles: true, cancelable: true }))
      resetBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    const callsAfterReset = fakeForm.calls.length
    await act(async () => { openingTextarea.dispatchEvent(new window.Event('blur', { bubbles: true })) })
    assert.ok(document.activeElement !== openingTextarea && fakeForm.calls.length === callsAfterReset)
    assert.deepEqual(plain(fakeForm.calls.at(-1)), { kind: 'unset', field: 'opening' })

    await act(async () => { placeholderSwitch.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    await act(async () => { promptTextarea.focus(); setFieldValue(promptTextarea, 'Custom {{dir}}/') })
    await act(async () => { promptTextarea.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true })) })
    assert.deepEqual(plain(fakeForm.calls.at(-1)), { kind: 'set', field: 'prompt', value: { mode: 'custom', template: 'Custom {{dir}}/' } })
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

test('/context-continue restricts to root local sessions, searches in zh/en, picks folder chip, and handles direct arguments', async () => {
  const records = [
    { name: '2026-11-18-older', title: '更早记录', state: 'active', files: ['README.md'], hasPlaceholder: false },
    { name: '2026-12-24-auth', title: '登录流程排查', state: 'active', files: ['README.md', 'plan.md'], hasPlaceholder: true },
    { name: '2026-12-25-legacy', title: '旧归档记录', state: 'archived', files: ['README.md'], hasPlaceholder: false },
  ]
  let lastListBody: Record<string, unknown> | undefined
  const fetchImpl: typeof fetch = async (input, init) => {
    assert.equal(String(input), RECORDS_API_PATH)
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    if (body.action === 'list') {
      lastListBody = body
      const scope = body.scope ?? 'active'
      const filtered = scope === 'active'
        ? records.filter(r => r.state !== 'archived')
        : scope === 'archived'
          ? records.filter(r => r.state === 'archived')
          : records
      return Response.json({ ok: true, action: 'list', contextDir: 'notes', archiveDir: 'archive/notes', scope, records: filtered })
    }
    const hit = records.find(r => r.name === body.task || r.name.endsWith(`-${String(body.task)}`))
    if (!hit) return Response.json({ ok: false, reason: 'not-found', message: 'Not found' }, { status: 404 })
    const targetPath = hit.state === 'archived' ? `/repo/archive/notes/2026/${hit.name}/` : `/repo/notes/${hit.name}/`
    const subpath = hit.state === 'archived' ? `2026/${hit.name}/` : `${hit.name}/`
    return Response.json({
      ok: true,
      action: 'handoff',
      contextDir: 'notes',
      openingText: body.locale === 'zh' ? DEFAULT_OPENINGS.zh : DEFAULT_OPENINGS.en,
      targets: [{ kind: 'directory', path: targetPath, subpath, label: `${hit.name}/`, mention: `@${targetPath}` }],
    })
  }
  const app = createCommandTest({ resolveFrom: resolve(import.meta.dirname, '..'), locale: 'zh' })
  const client = createMockClient({ locale: 'zh', commandApp: app })
  loadClientModule(fetchImpl).apply(client.ctx)
  try {
    client.setSubagent({ mode: 'continuable' })
    await app.edit('/context-continue')
    assert.equal(app.rows().find(r => r.name === CONTINUE_COMMAND_NAME), undefined)

    client.setSubagent(undefined)
    client.setRemoteHost({ id: 'ssh-1', cwd: '/remote' })
    await app.edit('/context-continue')
    assert.equal(app.rows().find(r => r.name === CONTINUE_COMMAND_NAME), undefined)

    client.setRemoteHost(null)
    for (const [locale, query] of [['zh', '/上下文'], ['zh', '/context-continue'], ['en', '/continue']] as const) {
      await app.setLocale(locale)
      await app.edit(query)
      assert.equal(app.rows().find(r => r.highlighted)?.name, CONTINUE_COMMAND_NAME)
    }

    app.pick(CONTINUE_COMMAND_NAME)
    await app.flush()
    await new Promise(r => setTimeout(r, 10))
    const state = app.popupState()
    assert.deepEqual(plain(lastListBody), { action: 'list', sessionId: 'session-1' })
    assert.deepEqual(plain(state.options.map(o => o.id)), ['2026-12-24-auth', '2026-11-18-older'])
    assert.ok(state.options[0]!.detail?.includes('placeholder'))
    assert.ok(state.searchLabels.empty.includes('/context-continue'))
    assert.ok(state.searchLabels.noResults.includes('/context-continue'))

    await app.popup.select(0)
    await new Promise(r => setTimeout(r, 10))
    assert.deepEqual(plain(client.openedSessions), ['s-new'])
    assert.deepEqual(plain(client.addedRefs), [{ source: 'reference', ref: '@/repo/notes/2026-12-24-auth/', label: '2026-12-24-auth/', appearance: 'folder', clipboardText: '@/repo/notes/2026-12-24-auth/' }])
    assert.deepEqual(plain(client.draftInits), [{ prompt: DEFAULT_OPENINGS.en, whenDraftExists: 'append' }])

    await app.setLocale('zh')
    await app.edit('/context-continue missing')
    const claimed = await app.adjudicate()
    assert.ok(claimed && 'claim' in claimed)
    assert.equal((await claimed.claim.submit('missing', app.actx, [])).kind, 'error')
    assert.equal((await claimed.claim.submit('auth', app.actx, [{ id: 'a1' } as never])).kind, 'error')
    assert.equal(client.createdSessions.length, 1)
    assert.equal((await claimed.claim.submit('auth', app.actx, [])).kind, 'success')
    assert.equal(client.createdSessions.length, 2)
    assert.equal((await claimed.claim.submit('legacy', app.actx, [])).kind, 'success')
    assert.equal(client.createdSessions.length, 3)
    assert.deepEqual(
      plain(client.addedRefs.at(-1)),
      { source: 'reference', ref: '@/repo/archive/notes/2026/2026-12-25-legacy/', label: '2026-12-25-legacy/', appearance: 'folder', clipboardText: '@/repo/archive/notes/2026/2026-12-25-legacy/' },
    )
  } finally {
    client.dispose()
    app.dispose()
  }
})

test('workspace context menu toggles .dsh/context-continuation.json flags, edits paths via modal, resets to global, and updates reply action', async () => {
  const container = document.getElementById('root')!
  let root: Root | undefined
  let overlayRoot: Root | undefined
  const overlayEl = document.createElement('div')
  document.body.appendChild(overlayEl)
  let wsConfig: Record<string, unknown> = { contextDir: 'notes', opening: { mode: 'custom', template: 'Workspace {{dir}}/' } }
  let failNextSet = false
  const routeCalls: Record<string, unknown>[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    assert.equal(String(input), RECORDS_API_PATH)
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    routeCalls.push(body)
    if (body.action === 'workspace-config-get') {
      return Response.json({ ok: true, action: 'workspace-config-get', workspaceConfig: wsConfig, effective: { contextDir: wsConfig.contextDir ?? 'tasks', archiveRootDir: wsConfig.archiveRootDir ?? 'archive', placeholderByDefault: wsConfig.placeholderByDefault ?? false, requireTemplate: wsConfig.requireTemplate ?? false, opening: wsConfig.opening ?? { mode: 'builtin' } } })
    }
    if (body.action === 'workspace-config-set') {
      if (failNextSet) {
        failNextSet = false
        return Response.json({ ok: false, reason: 'invalid-input', message: 'Save rejected' }, { status: 400 })
      }
      if (body.reset === true) {
        wsConfig = {}
      } else {
        const next: Record<string, unknown> = { ...wsConfig }
        for (const [k, v] of Object.entries(body.patch as Record<string, unknown>)) {
          if (v === null) delete next[k]
          else next[k] = v
        }
        wsConfig = next
      }
      return Response.json({ ok: true, action: 'workspace-config-set', workspaceConfig: wsConfig, effective: { contextDir: wsConfig.contextDir ?? 'tasks', archiveRootDir: wsConfig.archiveRootDir ?? 'archive', placeholderByDefault: wsConfig.placeholderByDefault ?? false, requireTemplate: wsConfig.requireTemplate ?? false, opening: wsConfig.opening ?? { mode: 'builtin' } } })
    }
    return Response.json({
      ok: true,
      action: 'handoff',
      contextDir: 'notes',
      openingText: 'Workspace notes/',
      targets: [{ kind: 'file', path: '/repo/notes/2026-12-25-a/README.md', subpath: '2026-12-25-a/README.md', label: 'README.md', mention: '@/repo/notes/2026-12-25-a/README.md' }],
    })
  }

  try {
    const client = createMockClient({ locale: 'zh', form: createFakeForm().form, withContextMenus: true })
    loadClientModule(fetchImpl).apply(client.ctx)
    // Wait for initial workspace config prime so reply button sees workspace contextDir 'notes'.
    await new Promise(r => setTimeout(r, 15))

    const menu = client.registeredMenus[0]!
    assert.equal(menu.target, 'workspace')
    assert.equal(menu.id, 'workspace.context-continuation')
    const target = { workspaceId: 'ws-1', path: '/repo', displayTitle: 'repo' }
    const [parent] = await menu.resolve(target, new AbortController().signal)
    assert.ok(parent.label.includes('工作区设置'))
    assert.equal(parent.children.find((c: { id: string }) => c.id === 'paths')?.label, '设置路径…')
    const togglePlaceholder = parent.children.find((c: { id: string }) => c.id === 'toggle-placeholder')!
    await togglePlaceholder.run()
    assert.deepEqual(plain(routeCalls.at(-1)), { action: 'workspace-config-set', workspaceId: 'ws-1', patch: { placeholderByDefault: true } })
    assert.ok(client.menuNotices.at(-1)?.success === true)

    const [afterToggle] = await menu.resolve(target, new AbortController().signal)
    assert.ok(afterToggle.children.find((c: { id: string }) => c.id === 'toggle-placeholder')?.label.endsWith(' ✓'))
    await afterToggle.children.find((c: { id: string }) => c.id === 'toggle-require-template')!.run()
    assert.deepEqual(plain(routeCalls.at(-1)), { action: 'workspace-config-set', workspaceId: 'ws-1', patch: { requireTemplate: true } })

    const entry = client.registeredSlots.get('conversation.chat.assistant-actions')!
    const injected = (entry.options.inject as () => Record<string, unknown>)()
    root = createRoot(container)
    const chat = { nodes: new Map([['n1', { key: 'n1', kind: 'assistant-step', data: { finalNode: { messageId: 'm-1' }, blocks: [{ kind: 'text', text: '[README](notes/2026-12-25-a/README.md)' }] } }]]) }
    await act(async () => {
      root!.render(React.createElement(entry.Component, {
        ...injected, sessionId: 's-source', messageId: 'm-1',
        useChat: (sel: (s: unknown) => unknown) => sel(chat),
        useSessions: (sel: (s: unknown) => unknown) => sel(client.sessionsListState),
        useWorkspaces: (sel: (s: unknown) => unknown) => sel(client.workspacesState),
        useSession: (sel: (s: unknown) => unknown) => sel({ subagent: null }),
        useProjection: () => null,
        useAccess: () => true, useWorkspaceAccess: () => true,
        t: client.t('dsh-file-based-context-continuation'),
      }))
    })
    const btn = container.querySelector<HTMLButtonElement>('[data-dsh-fbcc-trigger]')!
    assert.ok(btn)
    await act(async () => { btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    assert.deepEqual(plain(client.draftInits), [{ prompt: 'Workspace notes/', whenDraftExists: 'append' }])

    // Open paths dialog from submenu and mount shell.overlay entry.
    const overlayEntry = client.registeredSlots.get('shell.overlay')!
    const overlayInjected = (overlayEntry.options.inject as () => Record<string, unknown>)()
    overlayRoot = createRoot(overlayEl)
    await act(async () => {
      overlayRoot!.render(React.createElement(overlayEntry.Component, {
        ...overlayInjected,
        useWorkspaces: (sel: (s: unknown) => unknown) => sel(client.workspacesState),
        t: client.t('dsh-file-based-context-continuation'),
      }))
    })
    assert.ok(!overlayEl.querySelector('[role="dialog"]'))

    await act(async () => {
      await afterToggle.children.find((c: { id: string }) => c.id === 'paths')!.run()
    })
    const dialog = overlayEl.querySelector('[role="dialog"]')!
    assert.ok(dialog)
    let ctxInput = overlayEl.querySelector<HTMLInputElement>('[data-dsh-fbcc-context-dir]')!
    let arcInput = overlayEl.querySelector<HTMLInputElement>('[data-dsh-fbcc-archive-dir]')!
    assert.equal(ctxInput.value, 'notes')
    assert.equal(arcInput.value, '')
    assert.ok(dialog.textContent?.includes('archive/notes/'))

    const buttonWithText = (label: string) =>
      [...overlayEl.querySelectorAll('button')].find(el => el.textContent === label)!

    // Live preview updates as valid relative archive root is entered.
    await act(async () => { setFieldValue(arcInput, 'old') })
    assert.ok(dialog.textContent?.includes('old/notes/'))

    // Rejects absolute paths, traversal, and overlapping context/archive folders without calling route.
    const callsBeforeInvalid = routeCalls.length
    for (const [ctxVal, arcVal, invalidSelector] of [
      ['/abs', '', '[data-dsh-fbcc-context-dir]'],
      ['notes', '../escape', '[data-dsh-fbcc-archive-dir]'],
      ['notes', 'notes', '[data-dsh-fbcc-archive-dir]'],
      ['archive', '', '[data-dsh-fbcc-archive-dir]'],
    ] as const) {
      await act(async () => {
        setFieldValue(ctxInput, ctxVal)
        setFieldValue(arcInput, arcVal)
      })
      await act(async () => { buttonWithText('保存').dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
      assert.equal(overlayEl.querySelector(invalidSelector)?.getAttribute('aria-invalid'), 'true')
      assert.ok(overlayEl.querySelector('[role="alert"]'))
      assert.equal(routeCalls.length, callsBeforeInvalid)
    }

    // Route failure keeps dialog open with user drafts intact.
    failNextSet = true
    await act(async () => {
      setFieldValue(ctxInput, './notes/')
      setFieldValue(arcInput, './history/')
    })
    await act(async () => { buttonWithText('保存').dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    assert.ok(overlayEl.querySelector('[role="dialog"]'))
    assert.equal(overlayEl.querySelector<HTMLInputElement>('[data-dsh-fbcc-archive-dir]')?.value, './history/')
    assert.ok(overlayEl.querySelector('[role="alert"]')?.textContent?.includes('Save rejected'))

    // Valid save normalizes relative paths, closes modal, and shows toast.
    await act(async () => { buttonWithText('保存').dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    assert.deepEqual(plain(routeCalls.at(-1)), {
      action: 'workspace-config-set',
      workspaceId: 'ws-1',
      patch: { contextDir: 'notes', archiveRootDir: 'history' },
    })
    assert.ok(!overlayEl.querySelector('[role="dialog"]'))
    assert.ok(client.menuNotices.at(-1)?.success === true)

    // Re-open, reset drafts to defaults, and save clears path overrides and updates reply action immediately.
    const [afterPaths] = await menu.resolve(target, new AbortController().signal)
    await act(async () => {
      await afterPaths.children.find((c: { id: string }) => c.id === 'paths')!.run()
    })
    ctxInput = overlayEl.querySelector<HTMLInputElement>('[data-dsh-fbcc-context-dir]')!
    arcInput = overlayEl.querySelector<HTMLInputElement>('[data-dsh-fbcc-archive-dir]')!
    assert.equal(ctxInput.value, 'notes')
    assert.equal(arcInput.value, 'history')
    await act(async () => { buttonWithText('恢复默认').dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    assert.equal(ctxInput.value, '')
    assert.equal(arcInput.value, '')
    await act(async () => { buttonWithText('保存').dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    assert.deepEqual(plain(routeCalls.at(-1)), {
      action: 'workspace-config-set',
      workspaceId: 'ws-1',
      patch: { contextDir: null, archiveRootDir: null },
    })
    assert.ok(!container.querySelector('[data-dsh-fbcc-trigger]'))

    await act(async () => {
      await afterToggle.children.find((c: { id: string }) => c.id === 'global')!.run()
    })
    assert.deepEqual(plain(routeCalls.at(-1)), { action: 'workspace-config-set', workspaceId: 'ws-1', reset: true })
    const [afterReset] = await menu.resolve(target, new AbortController().signal)
    assert.ok(afterReset.label.includes('全局默认'))
    assert.equal(afterReset.children.find((c: { id: string }) => c.id === 'global')?.disabled, true)

    client.dispose()
  } finally {
    if (overlayRoot) await act(async () => { overlayRoot!.unmount() })
    overlayEl.remove()
    if (root) await act(async () => { root!.unmount() })
    container.innerHTML = ''
    document.head.innerHTML = ''
  }
})

test('client records requests prefer globalThis.__DSH_TRANSPORT__.fetch over globalThis.fetch', async () => {
  const carrierCalls: string[] = []
  let globalFetchCalls = 0
  const transportHost = globalThis as { __DSH_TRANSPORT__?: { fetch?: (input: string, init?: RequestInit) => Promise<Response> } }
  const prevTransport = transportHost.__DSH_TRANSPORT__
  const prevFetch = globalThis.fetch

  transportHost.__DSH_TRANSPORT__ = {
    async fetch(input, init) {
      carrierCalls.push(`${init?.method ?? 'GET'}:${input}`)
      return Response.json({
        ok: true,
        action: 'workspace-config-get',
        workspaceConfig: {},
        effective: { contextDir: 'tasks', placeholderByDefault: false, requireTemplate: false, opening: { mode: 'builtin' } },
      })
    },
  }
  const failingGlobalFetch: typeof fetch = async () => {
    globalFetchCalls += 1
    throw new Error('globalThis.fetch should not be called when __DSH_TRANSPORT__.fetch is present')
  }

  try {
    const client = createMockClient({ locale: 'zh', form: createFakeForm().form, withContextMenus: true })
    const loaded = loadClientBundle(CLIENT_BUNDLE_URL, {
      expectedId: '@miorin/dsh-file-based-context-continuation',
      react: React,
      jsxRuntime,
      primitives: {
        Tooltip: ({ children }: { children: React.ReactElement }) => children,
        Button: 'button',
        Checkbox: 'label',
        Input: 'input',
        Modal: () => null,
        SegmentedControl: 'div',
        StateDot: 'span',
        Switch: 'button',
        Tag: 'span',
        IconContextInjectionOutlineMedium: () => null,
        IconFolderOpenOutlineMedium: () => null,
        IconListPenOutlineMedium: () => null,
        IconNewChatOutlineMedium: () => null,
        IconRefreshOutlineRegular: () => null,
      },
    })
    globalThis.fetch = failingGlobalFetch
    loaded.plugin.apply(client.ctx)
    await new Promise(resolve => setTimeout(resolve, 15))

    assert.ok(carrierCalls.length >= 1, 'expected at least one request through __DSH_TRANSPORT__.fetch')
    assert.ok(carrierCalls.every(entry => entry === `POST:${RECORDS_API_PATH}`))
    assert.equal(globalFetchCalls, 0)
    client.dispose()
  } finally {
    globalThis.fetch = prevFetch
    if (prevTransport === undefined) delete transportHost.__DSH_TRANSPORT__
    else transportHost.__DSH_TRANSPORT__ = prevTransport
    document.head.innerHTML = ''
  }
})

test('right-sidebar context records view manages active/archived/deadbeef records, inline scratch confirm, restore-and-continue, and file previews', async () => {
  const container = document.getElementById('root')!
  let root: Root | undefined
  let records = [
    {
      name: '2026-12-20-clean',
      title: 'Clean Record',
      status: '进行中',
      state: 'active',
      taskDir: 'notes/2026-12-20-clean',
      readmePath: 'notes/2026-12-20-clean/README.md',
      files: ['README.md'],
      hasPlaceholder: false,
      scratchEntries: 0,
    },
    {
      name: '2026-12-22-heavy-stub',
      title: 'Heavy Stub',
      status: '占位',
      state: 'active',
      taskDir: 'notes/2026-12-22-heavy-stub',
      readmePath: 'notes/2026-12-22-heavy-stub/README.md',
      files: ['README.md', 'extra.md'],
      hasPlaceholder: true,
      placeholderEstablished: true as const,
      scratchEntries: 2,
    },
    {
      name: '2026-12-23-light-stub',
      title: 'Light Stub',
      status: '占位',
      state: 'active',
      taskDir: 'notes/2026-12-23-light-stub',
      readmePath: 'notes/2026-12-23-light-stub/README.md',
      files: ['README.md'],
      hasPlaceholder: true,
      scratchEntries: 0,
    },
    {
      name: '2026-12-10-old-formal',
      title: 'Old Formal Archive',
      status: '已完成',
      state: 'archived',
      archiveBucket: 'formal' as const,
      taskDir: 'archive/notes/2026/2026-12-10-old-formal',
      readmePath: 'archive/notes/2026/2026-12-10-old-formal/README.md',
      files: ['README.md'],
      hasPlaceholder: false,
      scratchEntries: 0,
    },
    {
      name: '2026-12-11-old-dead',
      title: 'Discarded Idea',
      status: '占位',
      state: 'archived',
      archiveBucket: 'deadbeef' as const,
      taskDir: 'archive/notes/deadbeef/2026-12-11-old-dead',
      readmePath: 'archive/notes/deadbeef/2026-12-11-old-dead/README.md',
      files: ['README.md'],
      hasPlaceholder: true,
      scratchEntries: 0,
    },
  ]
  const routeCalls: Record<string, unknown>[] = []
  const openedResources: { address: string; options?: unknown }[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    assert.equal(String(input), RECORDS_API_PATH)
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    routeCalls.push(body)
    if (body.action === 'list') {
      return Response.json({
        ok: true,
        action: 'list',
        rootDir: '/repo',
        contextDir: 'notes',
        archiveDir: 'archive/notes',
        scope: body.scope ?? 'all',
        effective: { contextDir: 'notes', archiveRootDir: 'archive', placeholderByDefault: true },
        records,
      })
    }
    if (body.action === 'archive') {
      const target = records.find(r => r.name === body.task || r.taskDir === body.task)!
      const bucket = (target.hasPlaceholder && !body.establish) ? 'deadbeef' : 'formal'
      const dest = bucket === 'deadbeef' ? `archive/notes/deadbeef/${target.name}` : `archive/notes/2026/${target.name}`
      records = records.map(r => r.name === target.name ? { ...r, state: 'archived', archiveBucket: bucket, taskDir: dest, readmePath: `${dest}/README.md`, hasPlaceholder: bucket === 'deadbeef', scratchEntries: 0 } : r)
      return Response.json({
        ok: true,
        action: 'archive',
        name: target.name,
        source: target.taskDir,
        destination: dest,
        bucket,
        externalReferences: target.name === '2026-12-20-clean' ? [{ file: 'docs/INDEX.md', line: 3 }] : [],
      })
    }
    if (body.action === 'restore') {
      const target = records.find(r => r.taskDir === body.task || r.name === body.task)!
      const dest = `notes/${target.name}`
      records = records.map(r => r.name === target.name ? { ...r, state: 'active', archiveBucket: undefined, taskDir: dest, readmePath: `${dest}/README.md` } : r)
      return Response.json({
        ok: true,
        action: 'restore',
        name: target.name,
        source: target.taskDir,
        destination: dest,
        bucket: target.archiveBucket ?? 'formal',
        externalReferences: [],
      })
    }
    if (body.action === 'handoff') {
      const target = records.find(r => r.name === body.task || r.taskDir === body.task)!
      const abs = `/repo/${target.taskDir}/`
      return Response.json({
        ok: true,
        action: 'handoff',
        contextDir: 'notes',
        openingText: DEFAULT_OPENINGS.zh,
        targets: [{ kind: 'directory', path: abs, subpath: `${target.name}/`, label: `${target.name}/`, mention: `@${abs}` }],
      })
    }
    if (body.action === 'workspace-config-get') {
      return Response.json({ ok: true, action: 'workspace-config-get', workspaceConfig: { contextDir: 'notes' }, effective: { contextDir: 'notes', archiveRootDir: 'archive', placeholderByDefault: true, requireTemplate: false, opening: { mode: 'builtin' } } })
    }
    return Response.json({ ok: false, reason: 'invalid' }, { status: 400 })
  }

  try {
    const client = createMockClient({
      locale: 'zh',
      form: createFakeForm().form,
      withContextMenus: true,
      withSidebarRight: true,
      withShortcuts: true,
    })
    loadClientModule(fetchImpl).apply(client.ctx)

    // Verify tab registration, guide card, and unbound shortcut toggle behavior.
    assert.equal(client.registeredTabs.length, 1)
    assert.equal(client.registeredTabs[0]!.kind, 'context-records')
    assert.equal(client.registeredTabs[0]!.title(), '上下文记录')
    assert.equal(client.registeredTabs[0]!.guide[0]!.order, 25)
    assert.equal(client.registeredShortcuts.length, 1)
    assert.deepEqual(client.registeredShortcuts[0]!.defaults, {})
    const resolvedOpen = client.registeredShortcuts[0]!.resolve()
    assert.equal(resolvedOpen.status, 'handled')
    resolvedOpen.run()
    assert.deepEqual(client.openedTabs, ['context-records'])
    const resolvedClose = client.registeredShortcuts[0]!.resolve()
    resolvedClose.run()
    assert.equal(client.getToggleExpandedCalls(), 1)

    // Workspace context menu includes "管理记录" and jumps directly when mounted session matches.
    const menu = client.registeredMenus[0]!
    const [parent] = await menu.resolve({ workspaceId: 'ws-1', path: '/repo', displayTitle: 'repo' }, new AbortController().signal)
    const manageItem = parent.children.find((c: { id: string }) => c.id === 'manage-records')!
    assert.equal(manageItem.label, '管理记录')
    await manageItem.run()
    assert.equal(client.openedTabs.length, 2)

    // Switching workspace menu jump onto another session switches session first and opens tab once mounted.
    client.setMountedSession('s-other')
    client.workspacesState.items.push({ workspaceId: 'ws-2', path: '/other', sessionIds: ['s-ws2'] })
    client.sessionsListState.byId['s-ws2'] = { id: 's-ws2', cwd: '/other', projectionValues: {}, updatedAt: 200 }
    const [parent2] = await menu.resolve({ workspaceId: 'ws-2', path: '/other', displayTitle: 'other' }, new AbortController().signal)
    await parent2.children.find((c: { id: string }) => c.id === 'manage-records')!.run()
    assert.deepEqual(client.openedSessions, ['s-ws2'])
    assert.equal(client.openedTabs.length, 2)
    client.setMountedSession('s-ws2')
    assert.equal(client.openedTabs.length, 3)

    // Render sidebar body and verify subagent guard skips RPCs.
    const bodyEntry = client.registeredSlots.get('sidebar.right.pane.tab')!
    const bodyInjected = (bodyEntry.options.inject as () => Record<string, unknown>)()
    let boundCommands: { refresh?: () => void } = {}
    const tabInfo = {
      tab: {
        visible: true,
        actions: {
          bindCommands: (cmds: { refresh?: () => void }) => { boundCommands = cmds; return () => {} },
          openResource: (address: string, options?: unknown) => { openedResources.push({ address, options }) },
        },
      },
    }
    const chat = {
      nodes: {
        values: () => [
          {
            kind: 'assistant-step',
            data: { blocks: [{ kind: 'text', text: 'Working on [clean](notes/2026-12-20-clean/README.md).' }] },
          },
        ],
      },
    }
    root = createRoot(container)
    const callsBeforeSub = routeCalls.length
    await act(async () => {
      root!.render(React.createElement(bodyEntry.Component, {
        ...bodyInjected,
        sessionId: 's-source',
        useChat: (sel: (s: unknown) => unknown) => sel(chat),
        useSessions: (sel: (s: unknown) => unknown) => sel(client.sessionsListState),
        useWorkspaces: (sel: (s: unknown) => unknown) => sel(client.workspacesState),
        useSession: (sel: (s: unknown) => unknown) => sel({ subagent: { mode: 'continuable' } }),
        useProjection: () => null,
        useAccess: () => true,
        useTabInfo: () => tabInfo,
        t: client.t('dsh-file-based-context-continuation'),
      }))
    })
    assert.equal(routeCalls.length, callsBeforeSub)
    assert.ok(container.textContent?.includes('不支持管理上下文记录'))

    // Mount as local root session: loads scope='all' + includeDeadbeef=true, pins cited record.
    await act(async () => {
      root!.render(React.createElement(bodyEntry.Component, {
        ...bodyInjected,
        sessionId: 's-source',
        useChat: (sel: (s: unknown) => unknown) => sel(chat),
        useSessions: (sel: (s: unknown) => unknown) => sel(client.sessionsListState),
        useWorkspaces: (sel: (s: unknown) => unknown) => sel(client.workspacesState),
        useSession: (sel: (s: unknown) => unknown) => sel({ subagent: null }),
        useProjection: () => null,
        useAccess: () => true,
        useTabInfo: () => tabInfo,
        t: client.t('dsh-file-based-context-continuation'),
      }))
    })
    await new Promise(r => setTimeout(r, 20))
    const listCall = routeCalls.find(c => c.action === 'list')!
    assert.deepEqual(plain(listCall), { action: 'list', sessionId: 's-source', scope: 'all', includeDeadbeef: true })
    assert.ok(typeof boundCommands.refresh === 'function')

    const activeCards = [...container.querySelectorAll('[data-dsh-fbcc-record]')].map(el => el.getAttribute('data-dsh-fbcc-record'))
    assert.deepEqual(activeCards, ['2026-12-20-clean', '2026-12-23-light-stub', '2026-12-22-heavy-stub'])
    assert.ok(container.querySelector('[data-dsh-fbcc-record="2026-12-20-clean"]')?.getAttribute('data-current') === 'true')

    // Click title opens native file viewer.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-dsh-fbcc-record="2026-12-20-clean"] [data-dsh-fbcc-record-open]')!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    })
    assert.equal(openedResources[0]?.address, 'dsh-resource://file/session/s-source//repo/notes/2026-12-20-clean/README.md')

    // Clean archive emits clickable external reference warning.
    const cleanArchiveBtn = [...container.querySelectorAll('[data-dsh-fbcc-record="2026-12-20-clean"] button')].find(b => b.textContent === '归档')!
    await act(async () => { cleanArchiveBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    await new Promise(r => setTimeout(r, 20))
    const refLink = container.querySelector<HTMLButtonElement>('[data-dsh-fbcc-ref-link]')!
    assert.ok(refLink && refLink.textContent === 'docs/INDEX.md:3')
    await act(async () => { refLink.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    assert.equal(openedResources[1]?.address, 'dsh-resource://file/session/s-source//repo/docs/INDEX.md')

    // Heavy placeholder with scratch=2 requires inline confirmation before sending establish+dropScratch.
    const heavyPromoteBtn = [...container.querySelectorAll('[data-dsh-fbcc-record="2026-12-22-heavy-stub"] button')].find(b => b.textContent === '正式归档')!
    const callsBeforeHeavy = routeCalls.length
    await act(async () => { heavyPromoteBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    assert.ok(container.querySelector('[data-dsh-fbcc-scratch-confirm]'))
    assert.equal(routeCalls.length, callsBeforeHeavy)
    const confirmBtn = [...container.querySelectorAll('[data-dsh-fbcc-scratch-confirm] button')].find(b => b.textContent === '确认归档')!
    await act(async () => { confirmBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    await new Promise(r => setTimeout(r, 20))
    assert.deepEqual(plain(routeCalls.find(c => c.action === 'archive' && c.task === '2026-12-22-heavy-stub')), {
      action: 'archive', sessionId: 's-source', task: '2026-12-22-heavy-stub', dropScratch: true, establish: true,
    })

    // Switch to Archived tab: deadbeef hidden by default, checkbox reveals it, Restore & Continue is primary.
    const archivedTab = [...container.querySelectorAll('[role="tab"]')].find(el => el.textContent?.startsWith('已归档'))!
    await act(async () => { archivedTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    assert.ok(!container.querySelector('[data-dsh-fbcc-record="2026-12-11-old-dead"]'))
    assert.ok(container.querySelector('[data-dsh-fbcc-record="2026-12-10-old-formal"]'))
    const deadToggle = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    await act(async () => { deadToggle.click() })
    assert.ok(container.querySelector('[data-dsh-fbcc-record="2026-12-11-old-dead"]'))
    assert.ok(![...container.querySelectorAll('[data-dsh-fbcc-record="2026-12-11-old-dead"] button')].some(b => b.textContent === '只读接续'))
    assert.ok([...container.querySelectorAll('[data-dsh-fbcc-record="2026-12-10-old-formal"] button')].some(b => b.textContent === '只读接续'))

    // Primary "恢复并接续" restores and opens a new session with active folder mention.
    const restoreContinueBtn = [...container.querySelectorAll('[data-dsh-fbcc-record="2026-12-10-old-formal"] button')].find(b => b.textContent === '恢复并接续')!
    await act(async () => { restoreContinueBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })
    await new Promise(r => setTimeout(r, 20))
    assert.ok(routeCalls.some(c => c.action === 'restore' && c.task === 'archive/notes/2026/2026-12-10-old-formal'))
    assert.deepEqual(plain(client.addedRefs.at(-1)), {
      source: 'reference',
      ref: '@/repo/notes/2026-12-10-old-formal/',
      label: '2026-12-10-old-formal/',
      appearance: 'folder',
      clipboardText: '@/repo/notes/2026-12-10-old-formal/',
    })

    client.dispose()
  } finally {
    if (root) await act(async () => { root!.unmount() })
    container.innerHTML = ''
    document.head.innerHTML = ''
  }
})

test('standalone cwd session fetches session-config-get so reply button honors workspace contextDir', async () => {
  const container = document.getElementById('root')!
  let root: Root | undefined
  const routeCalls: Record<string, unknown>[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    assert.equal(String(input), RECORDS_API_PATH)
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
    routeCalls.push(body)
    if (body.action === 'session-config-get') {
      return Response.json({
        ok: true,
        action: 'session-config-get',
        rootDir: '/standalone',
        effective: { contextDir: 'custom-notes', archiveRootDir: 'archive', placeholderByDefault: false, requireTemplate: false, opening: { mode: 'builtin' } },
      })
    }
    return Response.json({ ok: true })
  }
  try {
    const client = createMockClient({ locale: 'en', form: createFakeForm().form })
    client.workspacesState.items = []
    client.sessionsListState.byId['s-source'] = { id: 's-source', cwd: '/standalone', projectionValues: {} }
    loadClientModule(fetchImpl).apply(client.ctx)
    const entry = client.registeredSlots.get('conversation.chat.assistant-actions')!
    const injected = (entry.options.inject as () => Record<string, unknown>)()
    const chat = { nodes: new Map([['n1', { key: 'n1', kind: 'assistant-step', data: { finalNode: { messageId: 'm-1' }, blocks: [{ kind: 'text', text: '[README](custom-notes/2026-12-28-solo/README.md)' }] } }]]) }
    root = createRoot(container)
    await act(async () => {
      root!.render(React.createElement(entry.Component, {
        ...injected, sessionId: 's-source', messageId: 'm-1',
        useChat: (sel: (s: unknown) => unknown) => sel(chat),
        useSessions: (sel: (s: unknown) => unknown) => sel(client.sessionsListState),
        useWorkspaces: (sel: (s: unknown) => unknown) => sel(client.workspacesState),
        useSession: (sel: (s: unknown) => unknown) => sel({ subagent: null }),
        useProjection: () => null,
        useAccess: () => true, useWorkspaceAccess: () => true,
        t: client.t('dsh-file-based-context-continuation'),
      }))
    })
    await new Promise(r => setTimeout(r, 20))
    assert.deepEqual(plain(routeCalls), [{ action: 'session-config-get', sessionId: 's-source' }])
    assert.ok(container.querySelector('[data-dsh-fbcc-trigger]'))
    client.dispose()
  } finally {
    if (root) await act(async () => { root!.unmount() })
    container.innerHTML = ''
    document.head.innerHTML = ''
  }
})
