/**
 * Client half of `@miorin/dsh-file-based-context-continuation`.
 *
 * Contributes:
 * 1. `conversation.chat.assistant-actions` button (`order: 32`) shown only when
 *    a finalized reply links at least one file or trailing-slash directory inside
 *    the configured context folder. Clicking creates a fresh session prefilled
 *    with those native `@file` / `@folder/` references and the configured (or
 *    localized default) opening prompt.
 * 2. `plugins.bundle.config` settings panel for global defaults and the active record warning.
 * 3. Context records in the global workbench and the current Session sidebar.
 * 4. Sidebar Workspace right-click submenu and `shell.overlay` native Modal
 *    for per-workspace relative `contextDir` and `archiveRootDir` paths.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Button, Tooltip, IconPlusOutlineMedium, IconCloseOutlineMedium, IconFolderCloseRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { ChatConversationViewNode, ChatNode, ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { ShortcutCommand } from '@deepseek-ai/dsh-client-shortcuts/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createLazyTransportFetch } from '@miorin/dsh-http-bridge/client'
import {
  DEFAULT_ACTIVE_WARNING_THRESHOLD,
  DEFAULT_CONFIG,
  DEFAULT_CONTEXT_DIR,
  extractAssistantMarkdown,
  extractContextTargets,
  type MatchedContextTarget,
} from '@miorin/file-based-context-continuation/core'
import { registerAtelier, workspaceScopeId } from '@miorin/dsh-atelier'
import { createSnapshotCache } from '@miorin/dsh-atelier/cache'
import {
  type PluginConfig,
  ENTRY_ID, PACKAGE_NAME, SIDEBAR_TAB_KIND, SIDEBAR_TAB_ID, SIDEBAR_GUIDE_ID, SIDEBAR_GUIDE_ORDER, SIDEBAR_SHORTCUT_ID,
} from '../lib/dsh.js'
import { createRecordsReading } from './reading.js'
import type { Listing } from './panel-chunk.js'
import {
  createContinueFromContextAction,
  createInsertIntoSessionAction,
  postContextRecordsRoute,
  sessionWorkingDirectory,
  shouldArchiveOnClick,
} from './continue.js'
import { ContextContinueIcon, ContextIcon } from './icon.js'
import { labels, namespace } from './locales.js'
import { ContextContinuationSettings } from './settings.js'
import { FbccToastOverlay, createFbccToastStore } from './toast.js'
import { createWorkspaceConfigClient, registerWorkspaceContextMenu } from './workspace-menu.js'
import { WorkspacePathsOverlay, createWorkspacePathsDialogStore } from './workspace-paths-modal.js'

declare const __DSH_LOAD_PANEL__: () => Promise<typeof import('./panel-chunk.js')>

const ASSISTANT_ACTIONS_SLOT = 'conversation.chat.assistant-actions'
const CONFIG_SLOT = 'plugins.bundle.config'
const OVERLAY_SLOT = 'shell.overlay'
const SIDEBAR_SHORTCUT_BINDING = { code: 'KeyE', modifiers: ['primary', 'shift'] } as const

/**
 * Per-profile defaults for toggling the right-sidebar Context records tab (`Mod+Shift+E`).
 * Linux Web is omitted because DSH's Web binding policy rejects this combination;
 * there the command starts unbound and can be bound in Settings → Shortcuts.
 */
const SIDEBAR_SHORTCUT_DEFAULTS: ShortcutCommand['defaults'] = Object.freeze({
  'desktop:macos': SIDEBAR_SHORTCUT_BINDING,
  'desktop:windows': SIDEBAR_SHORTCUT_BINDING,
  'desktop:linux': SIDEBAR_SHORTCUT_BINDING,
  'web:macos': SIDEBAR_SHORTCUT_BINDING,
  'web:windows': SIDEBAR_SHORTCUT_BINDING,
})

function placeholderFromForm(form: ConfigForm<PluginConfig> | undefined): boolean {
  if (form === undefined) return DEFAULT_CONFIG.placeholderByDefault
  return form.getSnapshot().value?.placeholderByDefault === true
}

const STYLES = `
.dsh-fbcc-btn {
  --size: calc(28px + var(--dsh-content-font-delta, 0px));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--size);
  height: var(--size);
  padding: 6px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  cursor: pointer;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
}
.dsh-fbcc-btn svg {
  flex: none;
  width: calc(16px + var(--dsh-content-font-delta, 0px));
  height: calc(16px + var(--dsh-content-font-delta, 0px));
}
.dsh-fbcc-btn:disabled {
  cursor: progress;
  opacity: 0.5;
}
@media (hover: hover) {
  .dsh-fbcc-btn:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-secondary);
  }
}
.dsh-fbcc-btn:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
}
.dsh-fbcc-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}`

function isAssistantStepNode(node: ChatConversationViewNode): node is ChatNode<'assistant-step'> {
  return node.kind === 'assistant-step'
}

function assistantMarkdownOf(
  snapshot: ChatSnapshot,
  messageId: MessageId,
  cachedNodeKey: { current: string | null },
): string {
  const knownKey = cachedNodeKey.current
  if (knownKey !== null) {
    const cached = snapshot.nodes.get(knownKey)
    if (cached !== undefined && isAssistantStepNode(cached) && cached.data.finalNode?.messageId === messageId) {
      return extractAssistantMarkdown(cached.data.blocks)
    }
  }
  for (const node of snapshot.nodes.values()) {
    if (!isAssistantStepNode(node)) continue
    if (node.data.finalNode?.messageId !== messageId) continue
    cachedNodeKey.current = node.key
    return extractAssistantMarkdown(node.data.blocks)
  }
  return ''
}

function formatTooltipTargets(targets: readonly MatchedContextTarget[]): string {
  const shown = targets.slice(0, 3).map(target => target.label)
  return targets.length > 3 ? `${shown.join(', ')}…` : shown.join(', ')
}

interface ActionInjected {
  readonly configStore: {
    readonly subscribe: (listener: () => void) => () => void
    readonly isEnabled: (workspaceId: WorkspaceId | undefined, sessionId: SessionId) => boolean | undefined
    readonly contextDir: (workspaceId: WorkspaceId | undefined, sessionId: SessionId) => string
    readonly ensureSessionConfig: (sessionId: SessionId) => void
  }
  readonly continueFromContext: ReturnType<typeof createContinueFromContextAction>
}

type ActionProps = PropsRuntime<typeof ASSISTANT_ACTIONS_SLOT> & PropsLocale<typeof namespace> & ActionInjected

function ContinueButton({
  sessionId,
  targets,
  canArchive,
  continueFromContext,
  t,
}: {
  readonly sessionId: SessionId
  readonly targets: readonly MatchedContextTarget[]
  readonly canArchive: boolean
  readonly continueFromContext: ActionInjected['continueFromContext']
  readonly t: ActionProps['t']
}): ReactNode {
  const [busy, setBusy] = useState(false)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform)
  const summary = targets.length === 1
    ? t('actionTooltipSingle', { target: targets[0]!.label })
    : t('actionTooltipMany', { n: targets.length, targets: formatTooltipTargets(targets) })
  const tooltipLabel = canArchive
    ? `${summary} · ${t('archiveHint', { key: isMac ? '⌥' : 'Alt' })}`
    : summary

  return (
    <Tooltip label={tooltipLabel} side="bottom">
      <button
        type="button"
        className="dsh-fbcc-btn"
        data-archive-safe=""
        data-atlas-landmark={ENTRY_ID}
        data-dsh-fbcc-trigger=""
        data-action-ongoing={busy || undefined}
        aria-label={t('actionLabel')}
        aria-busy={busy || undefined}
        disabled={busy}
        onClick={async (event) => {
          if (busy) return
          setBusy(true)
          try {
            await continueFromContext({
              sourceSessionId: sessionId,
              targets,
              archiveSource: shouldArchiveOnClick(event, canArchive),
              resolveViaHost: true,
              continueFailedText: t('continueFailed'),
              archiveFailedText: t('archiveFailed'),
            })
          } finally {
            if (mountedRef.current) setBusy(false)
          }
        }}
      >
        <ContextContinueIcon />
      </button>
    </Tooltip>
  )
}

function WorkspaceCreateGate(props: {
  readonly workspaceId: WorkspaceId
  readonly useWorkspaceAccess: ActionProps['useWorkspaceAccess']
  readonly children: ReactNode
}): ReactNode {
  return props.useWorkspaceAccess(props.workspaceId, 'session/create') ? props.children : null
}

function GlobalCreateGate(props: {
  readonly useAccess: ActionProps['useAccess']
  readonly children: ReactNode
}): ReactNode {
  return props.useAccess('session/create') ? props.children : null
}

function ContextContinueAction(props: ActionProps): ReactNode {
  const {
    sessionId,
    messageId,
    useChat,
    useSessions,
    useWorkspaces,
    useSession,
    useProjection,
    useAccess,
    useWorkspaceAccess,
    configStore,
    continueFromContext,
    t,
  } = props
  const cachedNodeKey = useRef<string | null>(null)
  const markdown = useChat(chat => assistantMarkdownOf(chat, messageId, cachedNodeKey))
  const subagent = useSession(state => state.subagent)
  const remoteHost = useProjection?.('workingDirectoryHost')
  const workspace = useWorkspaces(state => state.items.find(item => item.sessionIds.includes(sessionId)))
  const cwd = useSessions(list => sessionWorkingDirectory(list, sessionId, workspace?.path))
  const configId = cwd === workspace?.path ? workspace?.workspaceId : undefined
  const eligibleStandalone = subagent === null && remoteHost == null && configId === undefined
  useEffect(() => {
    if (eligibleStandalone) configStore.ensureSessionConfig(sessionId)
  }, [eligibleStandalone, configStore, sessionId, cwd])
  const enabled = useSyncExternalStore(configStore.subscribe, () => configStore.isEnabled(configId, sessionId))
  const contextDir = useSyncExternalStore(configStore.subscribe, () => configStore.contextDir(configId, sessionId))
  const archived = useWorkspaces(state => state.archivedSessionIds.includes(sessionId))
  const canArchive = useAccess('workspace/archiveSession') && !archived

  const targets = useMemo(
    () => extractContextTargets({ markdown, contextDir, cwd }),
    [markdown, contextDir, cwd],
  )

  if (subagent !== null) return null
  if (remoteHost !== undefined && remoteHost !== null) return null
  if (enabled === false) return null
  if (targets.length === 0) return null

  const button = (
    <ContinueButton
      sessionId={sessionId}
      targets={targets}
      canArchive={canArchive}
      continueFromContext={continueFromContext}
      t={t}
    />
  )

  return workspace !== undefined ? (
    <WorkspaceCreateGate workspaceId={workspace.workspaceId} useWorkspaceAccess={useWorkspaceAccess}>
      {button}
    </WorkspaceCreateGate>
  ) : (
    <GlobalCreateGate useAccess={useAccess}>
      {button}
    </GlobalCreateGate>
  )
}

/** Required services for the browser half. */
export const inject = ['slots', 'locale', 'sessions', 'workspaces', 'uiWorkspace', 'conversation'] satisfies (keyof Context)[]
export type PluginContext = Pick<Context, (typeof inject)[number] | 'effect' | 'get' | 'inject'>

/** Register translations, styles, reply action button, and detail-page settings panel. */
export function apply(owner: Context): void {
  const ctx: PluginContext = owner
  ctx.effect(() => ctx.locale.register(namespace, labels), `${ENTRY_ID}: locale`)

  ctx.effect(() => {
    if (typeof document === 'undefined' || !document.head) return () => {}
    const style = document.createElement('style')
    style.dataset.plugin = namespace
    style.textContent = STYLES
    document.head.appendChild(style)
    return () => { style.remove() }
  }, `${ENTRY_ID}: styles`)

  const actionLifetime = new AbortController()
  ctx.effect(() => () => { actionLifetime.abort() }, `${ENTRY_ID}: action lifetime`)
  const continueFromContext = createContinueFromContextAction(ctx, actionLifetime.signal)
  const insertIntoSession = createInsertIntoSessionAction(ctx, actionLifetime.signal)
  const toastStore = createFbccToastStore()
  ctx.effect(() => () => { toastStore.dismiss() }, `${ENTRY_ID}: toast`)
  const doFetch = createLazyTransportFetch()
  const workspaceConfigClient = createWorkspaceConfigClient({
    signal: actionLifetime.signal,
    loadFailedText: () => ctx.locale.bind(namespace)('workspaceMenuUnavailable'),
  })

  let configForm: ConfigForm<PluginConfig> | undefined
  // Reply matching depends only on enabled state and the record directory. The Host resolves the opening text on click.
  const sessionConfigCache = new Map<string, { cwd: string | undefined; enabled: boolean; contextDir: string }>()
  const sessionConfigInflight = new Map<string, string | undefined>()
  const configListeners = new Set<() => void>()

  const notifyConfig = (): void => {
    for (const listener of configListeners) listener()
  }

  const prevWorkspaceMeta = new Map<string, { enabled: boolean; recordsKey: string | null }>()
  ctx.effect(() => workspaceConfigClient.subscribe(() => {
    let staleAny = false
    for (const item of ctx.workspaces.list.getSnapshot().items) {
      const snap = workspaceConfigClient.snapshot(item.workspaceId)
      const rk = workspaceConfigClient.recordsKey(item.workspaceId)
      const prev = prevWorkspaceMeta.get(item.workspaceId)
      if (snap === undefined) {
        if (prev !== undefined) {
          prevWorkspaceMeta.delete(item.workspaceId)
          cache.invalidate(workspaceScopeId(item.workspaceId), prev.recordsKey)
          for (const sid of item.sessionIds) {
            sessionConfigCache.delete(sid)
            staleAny = true
          }
        }
        continue
      }
      if (prev !== undefined && (prev.enabled !== snap.enabled || prev.recordsKey !== rk)) {
        cache.invalidate(workspaceScopeId(item.workspaceId), prev.recordsKey)
        if (rk !== prev.recordsKey && rk !== null) {
          cache.invalidate(workspaceScopeId(item.workspaceId), rk)
        }
        for (const sid of item.sessionIds) {
          sessionConfigCache.delete(sid)
          staleAny = true
        }
      }
      prevWorkspaceMeta.set(item.workspaceId, { enabled: snap.enabled, recordsKey: rk })
    }
    if (staleAny) cache.markAllStale()
    notifyConfig()
  }), `${ENTRY_ID}: workspace config mirror`)

  let lastRefreshAt = 0
  const directory = (id: SessionId) => sessionWorkingDirectory(ctx.sessions.list.getSnapshot(), id)
  function rememberSessionConfig(sessionId: SessionId, cwd: string | undefined, enabled: boolean, contextDir: unknown) {
    if (actionLifetime.signal.aborted || directory(sessionId) !== cwd) return
    const normalizedDir = typeof contextDir === 'string' && contextDir.trim() !== '' ? contextDir : DEFAULT_CONTEXT_DIR
    const prev = sessionConfigCache.get(sessionId)
    if (prev?.enabled === enabled && prev.contextDir === normalizedDir && prev.cwd === cwd) return
    sessionConfigCache.set(sessionId, { cwd, enabled, contextDir: normalizedDir })
    notifyConfig()
  }

  const ensureSessionConfig = (sessionId: SessionId): void => {
    const cwd = directory(sessionId)
    if (actionLifetime.signal.aborted || (sessionConfigCache.has(sessionId) && sessionConfigCache.get(sessionId)?.cwd === cwd)
      || (sessionConfigInflight.has(sessionId) && sessionConfigInflight.get(sessionId) === cwd)) return
    sessionConfigInflight.set(sessionId, cwd)
    postContextRecordsRoute(
      doFetch,
      { action: 'session-config-get', sessionId },
      actionLifetime.signal,
      '',
    ).then((data) => {
      if (data.ok === true && (!sessionConfigCache.has(sessionId) || sessionConfigCache.get(sessionId)?.cwd !== cwd)) {
        const effectiveDir = typeof data.effective === 'object' && data.effective !== null && 'contextDir' in data.effective
          ? (data.effective as { contextDir?: unknown }).contextDir
          : undefined
        rememberSessionConfig(sessionId, cwd, data.enabled === true, effectiveDir)
      }
    }).catch(() => undefined).finally(() => {
      if (sessionConfigInflight.get(sessionId) === cwd) sessionConfigInflight.delete(sessionId)
    })
  }

  const configStore = {
    activeWarningThreshold(): number {
      const snapshot = configForm?.getSnapshot()
      if (snapshot?.status !== 'ready') return 0
      return snapshot.value?.activeWarningThreshold ?? DEFAULT_ACTIVE_WARNING_THRESHOLD
    },
    subscribe(listener: () => void): (() => void) {
      configListeners.add(listener)
      return () => { configListeners.delete(listener) }
    },
    isEnabled(workspaceId: WorkspaceId | undefined, sessionId: SessionId): boolean | undefined {
      if (workspaceId !== undefined) return workspaceConfigClient.snapshot(workspaceId)?.enabled
      const entry = sessionConfigCache.get(sessionId)
      return entry && entry.cwd === directory(sessionId) ? entry.enabled : undefined
    },
    contextDir(workspaceId: WorkspaceId | undefined, sessionId: SessionId): string {
      if (workspaceId !== undefined) return workspaceConfigClient.contextDir(workspaceId) ?? DEFAULT_CONTEXT_DIR
      const entry = sessionConfigCache.get(sessionId)
      return entry && entry.cwd === directory(sessionId) ? entry.contextDir : DEFAULT_CONTEXT_DIR
    },
    ensureSessionConfig,
  }

  const reading = createRecordsReading()
  const cache = createSnapshotCache<Listing>({ freshMs: 30_000 })
  ctx.effect(() => () => { cache.dispose(); reading.dispose() }, `${ENTRY_ID}: records`)
  const t = ctx.locale.bind(namespace)
  const title = () => t('sidebarTabTitle')
  const atelier = registerAtelier(owner, {
    panelId: 'dsh-context-records-workbench',
    order: 32,
    storagePrefix: 'fbcc.workbench',
    namespace,
    navLabel: title,
    Icon: ContextIcon,
    icons: { IconPlusOutlineMedium, IconCloseOutlineMedium, IconFolderCloseRegular },
    Tooltip,
    Button,
    sidebar: {
      id: SIDEBAR_TAB_ID,
      kind: SIDEBAR_TAB_KIND,
      guideId: SIDEBAR_GUIDE_ID,
      order: SIDEBAR_GUIDE_ORDER,
      title,
      description: () => t('sidebarGuideDesc'),
    },
    shortcuts: {
      sidebar: {
        id: SIDEBAR_SHORTCUT_ID,
        label: () => t('sidebarToggleShortcut'),
        defaults: SIDEBAR_SHORTCUT_DEFAULTS,
        aliases: ['context records', 'tasks', 'archive'],
      },
      workbench: { id: 'context-continuation.workbench.toggle', label: () => t('workbenchToggle') },
      close: { id: 'context-continuation.workbench.close', label: () => t('workbenchClose'), defaults: {} },
      refresh: { id: 'context-continuation.workbench.refresh', label: () => t('workbenchRefresh'), defaults: {} },
    },
    load: __DSH_LOAD_PANEL__,
    renderBody: ({ Records }, view) => <Records view={view} t={t} doFetch={doFetch} signal={actionLifetime.signal}
      cache={cache} reading={reading} config={workspaceConfigClient} toast={toastStore}
      continueFromContext={continueFromContext} insertIntoSession={insertIntoSession}
      getSessionContextDir={id => configStore.contextDir(undefined, id)}
      ensureSessionConfig={configStore.ensureSessionConfig}
      getActiveWarningThreshold={configStore.activeWarningThreshold}
      subscribeConfig={configStore.subscribe}
      rememberSessionConfig={rememberSessionConfig}
      candidates={address => ctx.get('sidebarRightTabs')?.candidates(address) ?? []} />,
    acceptSession(id, row) {
      return ctx.sessions.subagentAddress(id as SessionId) === undefined && row.projectionValues?.workingDirectoryHost == null
    },
    handoff: reading.handoff,
    onFocus() {
      const now = Date.now()
      if (now - lastRefreshAt < 5000) return
      lastRefreshAt = now
      for (const { workspaceId } of ctx.workspaces.list.getSnapshot().items) {
        if (workspaceConfigClient.get(workspaceId) !== undefined) {
          void workspaceConfigClient.load(workspaceId, { fresh: true }).catch(() => undefined)
        }
      }
    },
    onInvalidate(reason) {
      if (reason === 'reset') cache.invalidateAll()
      else cache.markAllStale()
    },
    onRemove(workspace) {
      const scopeId = workspaceScopeId(workspace.workspaceId)
      cache.drop(scopeId, workspaceConfigClient.recordsKey(workspace.workspaceId))
      prevWorkspaceMeta.delete(workspace.workspaceId)
      workspaceConfigClient.drop(workspace.workspaceId)
      reading.drop(scopeId)
      for (const id of workspace.sessionIds) {
        cache.drop(id)
        reading.drop(id)
        sessionConfigCache.delete(id)
      }
    },
  })

  ctx.inject(['slots', 'locale', 'configForms'], (scope: Pick<Context, 'effect' | 'slots' | 'configForms'>) => {
    const form = scope.configForms.get<PluginConfig>(ENTRY_ID)
    scope.effect(() => {
      configForm = form
      const unsubscribe = form.subscribe(notifyConfig)
      notifyConfig()
      return () => {
        unsubscribe()
        if (configForm === form) configForm = undefined
        notifyConfig()
      }
    }, `${ENTRY_ID}: config form`)

    scope.effect(() => scope.slots.inject(CONFIG_SLOT, () => scope.slots.register({
      name: CONFIG_SLOT,
      key: PACKAGE_NAME,
      locale: namespace,
      inject: () => ({ form, preference: atelier.preference }),
    }, ContextContinuationSettings)), `${ENTRY_ID}: settings`)
  })

  ctx.effect(() => ctx.slots.inject(ASSISTANT_ACTIONS_SLOT, () => ctx.slots.register({
    name: ASSISTANT_ACTIONS_SLOT,
    id: ENTRY_ID,
    order: 32,
    locale: namespace,
    inject: () => ({ configStore, continueFromContext }),
  }, ContextContinueAction)), `${ENTRY_ID}: assistant action`)

  const pathsDialogStore = createWorkspacePathsDialogStore()
  ctx.effect(() => () => { pathsDialogStore.close() }, `${ENTRY_ID}: workspace paths dialog`)

  ctx.effect(() => ctx.slots.inject(OVERLAY_SLOT, () => ctx.slots.register({
    name: OVERLAY_SLOT,
    id: `${ENTRY_ID}.toast`,
    locale: namespace,
    inject: () => ({ store: toastStore }),
  }, FbccToastOverlay)), `${ENTRY_ID}: toast overlay`)

  ctx.inject(['contextMenus'], (scope: Pick<Context, 'effect' | 'contextMenus'>) => {
    const list = ctx.workspaces.list as { subscribe?: (listener: () => void) => () => void }
    const listWorkspaceIds = () => ctx.workspaces.list.getSnapshot().items.map(item => item.workspaceId)
    registerWorkspaceContextMenu({
      locale: ctx.locale,
      slots: ctx.slots,
      contextMenus: scope.contextMenus,
      effect: scope.effect.bind(scope),
      client: workspaceConfigClient,
      getGlobalPlaceholderByDefault: () => placeholderFromForm(configForm),
      openPathsDialog: request => { pathsDialogStore.open(request) },
      openRecordsView: atelier.openWorkspace,
      canOpenRecordsView: atelier.preference.getSnapshot,
      listWorkspaceIds,
      subscribeWorkspaces: typeof list.subscribe === 'function' ? listener => list.subscribe!(listener) : undefined,
    })

    scope.effect(() => ctx.slots.inject(OVERLAY_SLOT, () => ctx.slots.register({
      name: OVERLAY_SLOT,
      id: `${ENTRY_ID}.workspace-paths`,
      locale: namespace,
      inject: () => ({
        store: pathsDialogStore,
        client: workspaceConfigClient,
        listWorkspaceIds,
        notify: (text: string, success: boolean) => { scope.contextMenus.notify(text, success) },
      }),
    }, WorkspacePathsOverlay)), `${ENTRY_ID}: workspace paths overlay`)
  })
}
