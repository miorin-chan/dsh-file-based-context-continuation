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
import { RECORDS_API_PATH } from '../lib/dsh.js'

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
window.HTMLElement.prototype.scrollIntoView ??= () => {}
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
  subagentAddr?: unknown
  remoteHost?: unknown
  withContextMenus?: boolean
  withSidebarRight?: boolean
  withShortcuts?: boolean
}) {
  const { subagentAddr, remoteHost } = opts
  const registeredMenus: { id: string; target: string; order: number; resolve: (t: unknown, s: AbortSignal) => Promise<any[]> }[] = []
  const menuNotices: { text: string; success?: boolean }[] = []
  const registeredTabs: Record<string, any>[] = []
  const registeredShortcuts: Record<string, any>[] = []
  const createdSessions: Record<string, unknown>[] = []
  const addedRefs: unknown[] = []
  const draftInits: unknown[] = []
  const openedSessions: string[] = []
  const selectedPanels: (string | null)[] = []
  const archivedSessions: string[] = []
  let focused = 0
  let pendingError = opts.createErrorOnce

  const workspacesState = {
    items: [{ workspaceId: 'ws-1', path: '/repo', title: 'Repo', sessionIds: ['s-source'] } satisfies NarrowWorkspace & { title: string }],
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
  baseCtx.setService('layout', {
    panelInfo: { getSnapshot: () => ({ activePanelId: selectedPanels.at(-1) ?? null }) },
    selectPanel: (id: string | null) => selectedPanels.push(id),
  })
  if (opts.form) baseCtx.configForms.register('dsh-file-based-context-continuation', opts.form as any)
  else baseCtx.removeService('configForms')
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
    baseCtx.setService('sidebarRight', {})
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
    registeredSlots, registeredMenus, menuNotices, registeredTabs, registeredShortcuts,
    createdSessions, addedRefs, draftInits, openedSessions, archivedSessions, selectedPanels,
    workspacesState, sessionsListState,
    t: (ns: string) => baseCtx.locale.bind(ns),
    setLocale: (next: string) => { baseCtx.locale.setLocale(next) },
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
    await act(async () => {
      openingTextarea.focus()
      openingTextarea.dispatchEvent(new window.Event('blur', { bubbles: true }))
    })
    assert.equal(fakeForm.calls.length, 0)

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
      return Response.json({ ok: true, action: 'workspace-config-get', rootDir: '/repo', workspaceConfig: { contextDir: 'notes' }, effective: { contextDir: 'notes', archiveRootDir: 'archive', placeholderByDefault: true, requireTemplate: false, opening: { mode: 'builtin' } } })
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

    // Plugin-specific identifiers must stay bound to the same tab, guide and shortcut.
    assert.equal(client.registeredTabs.length, 1)
    assert.equal(client.registeredTabs[0]!.kind, 'context-records')
    assert.equal(client.registeredTabs[0]!.title(), '上下文记录')
    assert.equal(client.registeredTabs[0]!.guide[0]!.order, 25)
    const shortcut = client.registeredShortcuts.find(item => item.id === 'context-continuation.view.toggle')!
    assert.deepEqual(shortcut.defaults, {})
    assert.equal(shortcut.id, client.registeredTabs[0]!.guide[0]!.commandId)

    // Render sidebar body and verify subagent guard skips RPCs.
    const bodyEntry = client.registeredSlots.get('sidebar.right.pane.tab')!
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
    await act(async () => {
      root!.render(React.createElement(bodyEntry.Component, {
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
    assert.ok(!routeCalls.some(c => c.action === 'list'))
    assert.ok(container.textContent?.includes('不支持管理上下文记录'))

    // Mount as local root session: loads scope='all' + includeDeadbeef=true, pins cited record.
    await act(async () => {
      root!.render(React.createElement(bodyEntry.Component, {
        sessionId: 's-source',
        useChat: (sel: (s: unknown) => unknown) => sel(chat),
        useSessions: (sel: (s: unknown) => unknown) => sel(client.sessionsListState),
        useWorkspaces: (sel: (s: unknown) => unknown) => sel(client.workspacesState),
        useSession: (sel: (s: unknown) => unknown) => sel({ subagent: null }),
        useProjection: () => null,
        useAccess: () => true,
        useWorkspaceAccess: (id: string, operation: string) => id === 'ws-1' && operation === 'session/create',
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
    assert.deepEqual(plain(routeCalls.find(c => c.action === 'archive' && c.task === 'notes/2026-12-22-heavy-stub')), {
      action: 'archive', sessionId: 's-source', task: 'notes/2026-12-22-heavy-stub', dropScratch: true, establish: true,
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

    // Only explicit navigation copies the session's filters. Both surfaces reuse
    // the same post-write snapshot, but citation ranking belongs to a Session.
    const count = routeCalls.filter(call => call.action === 'list').length
    const search = container.querySelector<HTMLInputElement>('.dsh-fbcc-panel-search')!
    await act(async () => setFieldValue(search, 'Discarded'))
    await act(async () => container.querySelector<HTMLButtonElement>('[data-dsh-fbcc-jump]')!.click())
    const main = client.registeredSlots.get('main')!
    assert.equal(client.selectedPanels.at(-1), main.options.key)
    await act(async () => root!.render(React.createElement(main.Component, {
      useWorkspaceAccess: () => true,
      useWorkspaces: (select: (state: unknown) => unknown) => select(client.workspacesState),
    })))
    assert.equal(container.querySelector<HTMLInputElement>('.dsh-fbcc-panel-search')?.value, 'Discarded')
    assert.ok(container.querySelector('[data-dsh-fbcc-record="2026-12-11-old-dead"]'))
    assert.equal(routeCalls.filter(call => call.action === 'list').length, count)
    await act(async () => setFieldValue(container.querySelector<HTMLInputElement>('.dsh-fbcc-panel-search')!, ''))
    assert.ok(!container.querySelector('[data-dsh-fbcc-record="2026-12-10-old-formal"]'))
    assert.ok(container.querySelector('[data-dsh-fbcc-record="2026-12-20-clean"]'))
    assert.ok(!container.querySelector('[data-current]'))
    await act(async () => root!.unmount())
    root = undefined
    client.dispose()
  } finally {
    if (root) await act(async () => { root!.unmount() })
    container.innerHTML = ''
    document.head.innerHTML = ''
  }
})

test('workspace records preview and manage without a Session, then continue into the selected workspace only', async () => {
  const container = document.getElementById('root')!
  const client = createMockClient({ locale: 'zh', form: createFakeForm().form, withContextMenus: true })
  const workspaceId = 'ws-empty'
  client.workspacesState.items.push({ workspaceId, title: 'Empty', path: '/empty', sessionIds: [] })
  client.sessionsListState.byId = {}
  const calls: Record<string, unknown>[] = []
  const task = 'tasks/2026-12-28-example'
  let failList = false
  const effective = { contextDir: 'tasks', archiveRootDir: 'archive' }
  const opened = loadClientModule(async (_input, init) => {
    const body = JSON.parse(String(init!.body))
    calls.push(body)
    const rootDir = body.workspaceId === workspaceId ? '/empty' : '/repo'
    if (body.action === 'workspace-config-get') return Response.json({ ok: true, workspaceConfig: {}, effective, rootDir })
    if (body.action === 'list' && failList) return Response.json({ ok: false, message: 'Offline' }, { status: 503 })
    if (body.action === 'list') return Response.json({ ok: true, effective, rootDir, records: [{
      name: '2026-12-28-example', title: 'Example', state: 'active', taskDir: task, readmePath: `${task}/README.md`,
      files: [], hasPlaceholder: false, scratchEntries: 0,
    }] })
    if (body.action === 'preview') return Response.json({ ok: true, text: '# Example <b>body</b>', truncated: true })
    if (body.action === 'handoff') return Response.json({ ok: true, openingText: 'Resume', targets: [{
      kind: 'directory', path: `/empty/${task}/`, subpath: '2026-12-28-example/', label: 'Example', mention: `@/empty/${task}/`,
    }] })
    return Response.json({ ok: false, message: 'Denied' }, { status: 403 })
  })
  const root = createRoot(container)
  try {
    opened.apply(client.ctx)
    const menu = client.registeredMenus[0]!
    const target = { workspaceId, path: '/empty', displayTitle: 'Empty' }
    const actions = async () => (await menu.resolve(target, new AbortController().signal))[0]!.children
    const manage = (await actions()).find((item: { id: string }) => item.id === 'manage-records')
    assert.equal(manage.label, '管理记录')
    await manage.run()
    const main = client.registeredSlots.get('main')!
    assert.equal(client.selectedPanels.at(-1), main.options.key)
    const render = async (canCreate: boolean) => act(async () => {
      root.render(React.createElement(main.Component, {
        useWorkspaceAccess: (id: string) => canCreate && id === workspaceId,
        useWorkspaces: (select: (state: unknown) => unknown) => select(client.workspacesState),
      }))
    })
    await render(false)
    assert.deepEqual(calls.find(c => c.action === 'list'), { action: 'list', workspaceId, scope: 'all', includeDeadbeef: true })
    const button = (text: string) => [...container.querySelectorAll('button')].find(el => el.textContent === text)!
    assert.ok(button('接续').disabled)
    await act(async () => button('Example').click())
    assert.deepEqual(calls.at(-1), { action: 'preview', workspaceId, task })
    assert.equal(container.querySelector('[data-dsh-fbcc-preview]')?.textContent, '# Example <b>body</b>')
    assert.ok(!container.querySelector('[data-dsh-fbcc-preview] b'))
    await act(async () => container.querySelector<HTMLButtonElement>('[role="dialog"] button')!.click())
    failList = true
    await act(async () => container.querySelector<HTMLButtonElement>('.dsh-fbcc-panel-refresh')!.click())
    assert.equal(container.querySelector('[role="alert"] span')?.textContent, 'Offline')
    assert.equal(container.querySelector('[data-selected] [data-dsh-fbcc-record-open]')?.textContent, 'Example')
    failList = false
    await act(async () => button('重试').click())
    assert.ok(!container.querySelector('[role="alert"]'))
    await act(async () => button('归档').click())
    assert.deepEqual(calls.at(-1), { action: 'archive', workspaceId, task })
    assert.equal(container.querySelector('[role="alert"] span')?.textContent, 'Denied')
    assert.equal(client.createdSessions.length, 0)
    assert.equal(client.openedSessions.length, 0)
    await render(true)
    await act(async () => { button('接续').dispatchEvent(new window.MouseEvent('click', { bubbles: true, altKey: true })) })
    assert.deepEqual(calls.at(-1), { action: 'handoff', workspaceId, task, locale: 'zh' })
    assert.deepEqual(client.createdSessions, [{ workspaceId }])
    assert.deepEqual(client.openedSessions, ['s-new'])
    assert.deepEqual(client.archivedSessions, [])
    assert.deepEqual(client.draftInits, [{ prompt: 'Resume', whenDraftExists: 'append' }])

    const settings = client.registeredSlots.get('plugins.bundle.config')!
    await act(async () => root.render(React.createElement(settings.Component, {
      ...(settings.options.inject as () => Record<string, unknown>)(), view: 'page', t: client.t('dsh-file-based-context-continuation'),
    })))
    const toggle = container.querySelector<HTMLButtonElement>('[data-dsh-fbcc-workbench-switch] button')!
    await act(async () => toggle.click())
    assert.ok(!(await actions()).some((item: { id: string }) => item.id === 'manage-records'))
    await act(async () => toggle.click())
  } finally {
    await act(async () => root.unmount())
    client.dispose()
    opened.restoreFetch()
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
