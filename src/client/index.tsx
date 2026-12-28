/**
 * Client half of `@miorin/dsh-file-based-context-continuation`.
 *
 * Contributes:
 * 1. `conversation.chat.assistant-actions` button (`order: 32`) shown only when
 *    a finalized reply links at least one file or trailing-slash directory inside
 *    the configured context folder. Clicking creates a fresh session prefilled
 *    with those native `@file` / `@folder/` references and the configured (or
 *    localized default) opening prompt.
 * 2. `plugins.bundle.config` settings panel for global `placeholderByDefault`,
 *    `prompt`, and `opening` defaults.
 * 3. Sidebar Workspace right-click submenu and `shell.overlay` native Modal
 *    for per-workspace relative `contextDir` and `archiveRootDir` paths.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { ChatConversationViewNode, ChatNode, ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-commands/client'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-shortcuts/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createLazyTransportFetch } from '@miorin/dsh-http-bridge/client'
import {
  DEFAULT_CONFIG,
  DEFAULT_CONTEXT_DIR,
  extractAssistantMarkdown,
  extractContextTargets,
  type ContextContinuationConfig,
  type MatchedContextTarget,
} from '@miorin/file-based-context-continuation/core'
import { ENTRY_ID, PACKAGE_NAME, SIDEBAR_TAB_KIND } from '../lib/dsh.js'
import { createContinueFromContextAction, postContextRecordsRoute, sessionWorkingDirectory, shouldArchiveOnClick } from './continue.js'
import { registerContextContinueCommand } from './commands.js'
import { ContextContinueIcon } from './icon.js'
import { labels, namespace } from './locales.js'
import {
  RECORDS_SIDEBAR_STYLES,
  registerRecordsSidebar,
  registerRecordsSidebarShortcut,
  scheduleSidebarRecordsOpen,
} from './records-sidebar.js'
import { ContextContinuationSettings } from './settings.js'
import { createWorkspaceConfigClient, registerWorkspaceContextMenu, type ConfigMirrorSnapshot } from './workspace-menu.js'
import { WorkspacePathsOverlay, createWorkspacePathsDialogStore } from './workspace-paths-modal.js'

const ASSISTANT_ACTIONS_SLOT = 'conversation.chat.assistant-actions'
const CONFIG_SLOT = 'plugins.bundle.config'
const OVERLAY_SLOT = 'shell.overlay'

const DEFAULT_MIRROR: ConfigMirrorSnapshot = {
  contextDir: DEFAULT_CONTEXT_DIR,
  placeholderByDefault: DEFAULT_CONFIG.placeholderByDefault,
}

function placeholderFromForm(form: ConfigForm<ContextContinuationConfig> | undefined): boolean {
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
}
${RECORDS_SIDEBAR_STYLES}`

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
    readonly getSnapshot: () => ConfigMirrorSnapshot
    readonly getForTarget: (workspaceId: WorkspaceId | undefined, sessionId: SessionId) => ConfigMirrorSnapshot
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
  const eligibleStandalone = subagent === null && (remoteHost === undefined || remoteHost === null) && workspace === undefined
  useEffect(() => {
    if (eligibleStandalone) configStore.ensureSessionConfig(sessionId)
  }, [eligibleStandalone, configStore, sessionId])
  const config = useSyncExternalStore(
    configStore.subscribe,
    () => configStore.getForTarget(workspace?.workspaceId, sessionId),
    () => configStore.getForTarget(workspace?.workspaceId, sessionId),
  )
  const archived = useWorkspaces(state => state.archivedSessionIds.includes(sessionId))
  const canArchive = useAccess('workspace/archiveSession') && !archived
  const cwd = useSessions(list => sessionWorkingDirectory(list, sessionId, workspace?.path))

  const targets = useMemo(
    () => extractContextTargets({ markdown, contextDir: config.contextDir, cwd }),
    [markdown, config.contextDir, cwd],
  )

  if (subagent !== null) return null
  if (remoteHost !== undefined && remoteHost !== null) return null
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
export const inject = ['slots', 'locale', 'sessions', 'workspaces', 'uiWorkspace', 'conversation']

/** Register translations, styles, reply action button, and detail-page settings panel. */
export function apply(ctx: Context): void {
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
  const doFetch = createLazyTransportFetch()
  const workspaceConfigClient = createWorkspaceConfigClient({
    signal: actionLifetime.signal,
    loadFailedText: () => ctx.locale.bind(namespace)('workspaceMenuUnavailable'),
  })

  let configForm: ConfigForm<ContextContinuationConfig> | undefined
  let currentGlobalPlaceholder = DEFAULT_CONFIG.placeholderByDefault
  let currentConfig: ConfigMirrorSnapshot = DEFAULT_MIRROR
  const mergedConfigCache = new Map<string, ConfigMirrorSnapshot>()
  const sessionConfigCache = new Map<string, ConfigMirrorSnapshot>()
  const sessionConfigInflight = new Set<string>()
  const configListeners = new Set<() => void>()

  const notifyConfig = (): void => {
    mergedConfigCache.clear()
    for (const listener of configListeners) listener()
  }

  const refreshConfig = (): void => {
    const nextPlaceholder = placeholderFromForm(configForm)
    if (nextPlaceholder === currentGlobalPlaceholder) return
    currentGlobalPlaceholder = nextPlaceholder
    currentConfig = {
      contextDir: DEFAULT_CONTEXT_DIR,
      placeholderByDefault: nextPlaceholder,
    }
    notifyConfig()
  }

  ctx.effect(() => workspaceConfigClient.subscribe(notifyConfig), `${ENTRY_ID}: workspace config mirror`)

  // Re-validate primed workspace configs on window focus (throttled to >= 2000 ms).
  ctx.effect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {}
    let lastRefreshAt = 0
    const onFocus = (): void => {
      if (actionLifetime.signal.aborted) return
      const now = Date.now()
      if (now - lastRefreshAt < 2000) return
      lastRefreshAt = now
      const ids = ctx.workspaces.list.getSnapshot().items.map(item => item.workspaceId)
      for (const id of ids) {
        if (workspaceConfigClient.get(id) !== undefined) {
          workspaceConfigClient.load(id, { fresh: true }).catch(() => undefined)
        }
      }
    }
    window.addEventListener('focus', onFocus)
    return () => { window.removeEventListener('focus', onFocus) }
  }, `${ENTRY_ID}: window focus config refresh`)

  const ensureSessionConfig = (sessionId: SessionId): void => {
    if (actionLifetime.signal.aborted || sessionConfigCache.has(sessionId) || sessionConfigInflight.has(sessionId)) return
    sessionConfigInflight.add(sessionId)
    postContextRecordsRoute(
      doFetch,
      { action: 'session-config-get', sessionId },
      actionLifetime.signal,
      '',
    ).then((data) => {
      if (actionLifetime.signal.aborted || data.ok !== true) return
      const eff = data.effective as { readonly contextDir?: unknown; readonly placeholderByDefault?: unknown } | undefined
      if (eff && typeof eff.contextDir === 'string') {
        const next: ConfigMirrorSnapshot = {
          contextDir: eff.contextDir,
          placeholderByDefault: typeof eff.placeholderByDefault === 'boolean' ? eff.placeholderByDefault : currentGlobalPlaceholder,
        }
        const prev = sessionConfigCache.get(sessionId)
        if (prev?.contextDir !== next.contextDir || prev.placeholderByDefault !== next.placeholderByDefault) {
          sessionConfigCache.set(sessionId, next)
          notifyConfig()
        }
      }
    }).catch(() => undefined).finally(() => {
      sessionConfigInflight.delete(sessionId)
    })
  }

  const configStore = {
    subscribe(listener: () => void): (() => void) {
      configListeners.add(listener)
      return () => { configListeners.delete(listener) }
    },
    getSnapshot: (): ConfigMirrorSnapshot => currentConfig,
    getForTarget(workspaceId: WorkspaceId | undefined, sessionId: SessionId): ConfigMirrorSnapshot {
      if (workspaceId === undefined) return sessionConfigCache.get(sessionId) ?? currentConfig
      const wsCfg = workspaceConfigClient.get(workspaceId)
      if (wsCfg === undefined) return currentConfig
      const cached = mergedConfigCache.get(workspaceId)
      if (cached !== undefined) return cached
      const merged: ConfigMirrorSnapshot = {
        contextDir: wsCfg.contextDir ?? DEFAULT_CONTEXT_DIR,
        placeholderByDefault: wsCfg.placeholderByDefault ?? currentGlobalPlaceholder,
      }
      mergedConfigCache.set(workspaceId, merged)
      return merged
    },
    ensureSessionConfig,
  }

  ctx.inject(['slots', 'locale', 'configForms'], (scope) => {
    const form = scope.configForms.get<ContextContinuationConfig>(ENTRY_ID)
    configForm = form
    refreshConfig()

    scope.effect(() => {
      const unsubscribe = form.subscribe(refreshConfig)
      return () => {
        unsubscribe()
        if (configForm === form) {
          configForm = undefined
          refreshConfig()
        }
      }
    }, `${ENTRY_ID}: config mirror`)

    scope.effect(() => scope.slots.inject(CONFIG_SLOT, () => scope.slots.register({
      name: CONFIG_SLOT,
      key: PACKAGE_NAME,
      locale: namespace,
      inject: () => ({ form }),
    }, ContextContinuationSettings)), `${ENTRY_ID}: settings`)
  })

  ctx.effect(() => ctx.slots.inject(ASSISTANT_ACTIONS_SLOT, () => ctx.slots.register({
    name: ASSISTANT_ACTIONS_SLOT,
    id: ENTRY_ID,
    order: 32,
    locale: namespace,
    inject: () => ({ configStore, continueFromContext }),
  }, ContextContinueAction)), `${ENTRY_ID}: assistant action`)

  ctx.inject(['commandUi', 'inputTriggers'], (scope) => {
    registerContextContinueCommand({
      locale: ctx.locale,
      sessions: ctx.sessions,
      commandUi: scope.commandUi,
      inputTriggers: scope.inputTriggers,
      effect: scope.effect.bind(scope),
      continueFromContext,
    })
  })

  const pathsDialogStore = createWorkspacePathsDialogStore()
  ctx.effect(() => () => { pathsDialogStore.close() }, `${ENTRY_ID}: workspace paths dialog`)

  let activeSidebarRight: Pick<Context['sidebarRight'], 'mounted' | 'openTab'> | undefined
  let cancelPendingOpen: (() => void) | undefined
  ctx.effect(() => () => {
    cancelPendingOpen?.()
    cancelPendingOpen = undefined
  }, `${ENTRY_ID}: pending sidebar open`)

  ctx.inject(['sidebarRight', 'sidebarRightTabs'], (scope) => {
    const sidebarRight = scope.sidebarRight
    activeSidebarRight = sidebarRight
    scope.effect(() => () => {
      if (activeSidebarRight === sidebarRight) activeSidebarRight = undefined
    }, `${ENTRY_ID}: sidebar ref`)
    registerRecordsSidebar({
      locale: ctx.locale,
      slots: ctx.slots,
      sidebarRightTabs: scope.sidebarRightTabs,
      effect: scope.effect.bind(scope),
      continueFromContext,
      getDefaultContextDir: (wsId, sid) => configStore.getForTarget(wsId as WorkspaceId | undefined, sid).contextDir,
      onEffectiveConfig: (update) => {
        if (update.workspaceId !== undefined) {
          const cached = workspaceConfigClient.get(update.workspaceId)
          if (
            cached === undefined
            || (cached.contextDir ?? DEFAULT_CONTEXT_DIR) !== update.contextDir
            || (update.archiveRootDir !== undefined && (cached.archiveRootDir ?? 'archive') !== update.archiveRootDir)
            || (update.placeholderByDefault !== undefined && (cached.placeholderByDefault ?? currentGlobalPlaceholder) !== update.placeholderByDefault)
          ) {
            workspaceConfigClient.load(update.workspaceId, { fresh: true }).catch(() => undefined)
          }
        } else {
          const prev = sessionConfigCache.get(update.sessionId)
          const next: ConfigMirrorSnapshot = {
            contextDir: update.contextDir,
            placeholderByDefault: update.placeholderByDefault ?? currentGlobalPlaceholder,
          }
          if (prev?.contextDir !== next.contextDir || prev.placeholderByDefault !== next.placeholderByDefault) {
            sessionConfigCache.set(update.sessionId, next)
            notifyConfig()
          }
        }
      },
    })
  })

  ctx.inject(['shortcuts', 'sidebarRight'], (scope) => {
    registerRecordsSidebarShortcut({
      locale: ctx.locale,
      shortcuts: scope.shortcuts,
      sidebarRight: scope.sidebarRight,
      sessions: ctx.sessions,
      effect: scope.effect.bind(scope),
    })
  })

  const openRecordsView = async (workspaceId: WorkspaceId): Promise<void> => {
    const sidebarRight = activeSidebarRight
    if (sidebarRight === undefined) return
    const wsSnapshot = ctx.workspaces.list.getSnapshot()
    const workspace = wsSnapshot.items.find(item => item.workspaceId === workspaceId)
    if (workspace === undefined) return
    const archivedIds = new Set(wsSnapshot.archivedSessionIds)
    const mounted = sidebarRight.mounted.getSnapshot()
    if (
      mounted !== undefined
      && workspace.sessionIds.includes(mounted)
      && ctx.sessions.subagentAddress(mounted) === undefined
      && !archivedIds.has(mounted)
    ) {
      sidebarRight.openTab(SIDEBAR_TAB_KIND)
      return
    }
    const sessionsById = ctx.sessions.list.getSnapshot().byId
    const candidates = workspace.sessionIds
      .filter(id => !archivedIds.has(id) && ctx.sessions.subagentAddress(id) === undefined)
      .sort((a, b) => {
        const at = (Object.hasOwn(sessionsById, a) ? sessionsById[a]?.updatedAt : undefined) ?? 0
        const bt = (Object.hasOwn(sessionsById, b) ? sessionsById[b]?.updatedAt : undefined) ?? 0
        return bt - at
      })
    const targetId = candidates[0] ?? await ctx.sessions.create({ workspaceId })
    if (actionLifetime.signal.aborted || activeSidebarRight !== sidebarRight) return
    ctx.uiWorkspace.openSession(targetId)
    cancelPendingOpen?.()
    cancelPendingOpen = scheduleSidebarRecordsOpen(sidebarRight, targetId)
  }

  ctx.inject(['contextMenus'], (scope) => {
    const list = ctx.workspaces.list as { subscribe?: (listener: () => void) => () => void }
    const listWorkspaceIds = () => ctx.workspaces.list.getSnapshot().items.map(item => item.workspaceId)
    registerWorkspaceContextMenu({
      locale: ctx.locale,
      slots: ctx.slots,
      contextMenus: scope.contextMenus,
      effect: scope.effect.bind(scope),
      client: workspaceConfigClient,
      getGlobalPlaceholderByDefault: () => currentGlobalPlaceholder,
      openPathsDialog: request => { pathsDialogStore.open(request) },
      openRecordsView: workspaceId => openRecordsView(workspaceId),
      canOpenRecordsView: () => activeSidebarRight !== undefined,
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
