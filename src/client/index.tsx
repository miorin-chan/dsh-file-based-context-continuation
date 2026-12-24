/**
 * Client half of `@miorin/dsh-file-based-context-switching`.
 *
 * Contributes:
 * 1. `conversation.chat.assistant-actions` button (`order: 32`) shown only when
 *    a finalized reply links at least one file inside the configured context
 *    folder. Clicking creates a fresh session prefilled with those `@file`
 *    references and the configured (or localized default) opening prompt.
 * 2. `plugins.bundle.config` settings panel for `contextDir`, `promptTemplate`,
 *    and `openingTemplate`.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { ChatConversationViewNode, ChatNode, ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import {
  DEFAULT_CONFIG,
  ENTRY_ID,
  PACKAGE_NAME,
  hasUserOverride,
  normalizeContextDir,
  resolveOpeningText,
  type ContextSwitchConfig,
} from '../lib/config.js'
import {
  extractAssistantMarkdown,
  extractContextFiles,
  type MatchedContextFile,
} from '../lib/links.js'
import { createBranchFromContextFilesAction, shouldArchiveOnClick } from './branch.js'
import { labels, namespace } from './locales.js'
import { ContextSwitchSettings } from './settings.js'

const ASSISTANT_ACTIONS_SLOT = 'conversation.chat.assistant-actions'
const CONFIG_SLOT = 'plugins.bundle.config'

/** Live client mirror of the Host configuration. */
interface ConfigMirrorSnapshot {
  readonly contextDir: string
  readonly openingTemplate: string
  readonly hasOpeningOverride: boolean
}

const DEFAULT_MIRROR: ConfigMirrorSnapshot = {
  contextDir: DEFAULT_CONFIG.contextDir,
  openingTemplate: DEFAULT_CONFIG.openingTemplate,
  hasOpeningOverride: false,
}

function mirrorFromForm(form: ConfigForm<ContextSwitchConfig> | undefined): ConfigMirrorSnapshot {
  if (form === undefined) return DEFAULT_MIRROR
  const snap = form.getSnapshot()
  return {
    contextDir: normalizeContextDir(snap.value?.contextDir),
    openingTemplate: typeof snap.value?.openingTemplate === 'string'
      ? snap.value.openingTemplate
      : DEFAULT_CONFIG.openingTemplate,
    hasOpeningOverride: hasUserOverride(snap.user, 'openingTemplate'),
  }
}

/**
 * Context-file branch icon: dog-eared document silhouette with transparent
 * fold/line cutouts paired with the lower-right shrunk Fork geometry shared
 * with `@miorin/dsh-session-mention` and `@miorin/dsh-session-distill`.
 */
function ContextBranchIcon({ size, className }: { readonly size?: number; readonly className?: string } = {}): ReactNode {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      className={className}
      fill="none"
      aria-hidden="true"
    >
      <path
        fill="currentColor"
        fillRule="evenodd"
        clipRule="evenodd"
        d="M2.2 0.8h3.4l2.1 2.1v3.7a.7.7 0 0 1-.7.7H2.2a.7.7 0 0 1-.7-.7V1.5a.7.7 0 0 1 .7-.7Zm3.05.9v1.55H6.8Zm-2.55 1.8h1.8v.65H2.7Zm0 1.4h3.6v.65H2.7Z"
      />
      <g stroke="currentColor" strokeLinecap="round">
        <path d="M3.5 9.5H8q1.1 0 2.1-1l2.2-2.1M8 9.5q1.1 0 2.1 1l2.2 2.1" />
        <circle cx="13.25" cy="5.5" r="1.35" />
        <circle cx="13.25" cy="13.5" r="1.35" />
      </g>
    </svg>
  )
}

const STYLES = `
.dsh-fbcs-btn {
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
.dsh-fbcs-btn svg {
  flex: none;
  width: calc(16px + var(--dsh-content-font-delta, 0px));
  height: calc(16px + var(--dsh-content-font-delta, 0px));
}
.dsh-fbcs-btn:disabled {
  cursor: progress;
  opacity: 0.5;
}
@media (hover: hover) {
  .dsh-fbcs-btn:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-secondary);
  }
}
.dsh-fbcs-btn:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
}
.dsh-fbcs-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
`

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

function formatTooltipFiles(files: readonly MatchedContextFile[]): string {
  const shown = files.slice(0, 3).map(file => file.label)
  return files.length > 3 ? `${shown.join(', ')}…` : shown.join(', ')
}

interface ActionInjected {
  readonly subscribeConfig: (listener: () => void) => () => void
  readonly getConfig: () => ConfigMirrorSnapshot
  readonly subscribeSessions: (listener: () => void) => () => void
  readonly getSessions: () => SessionListState
  readonly branch: ReturnType<typeof createBranchFromContextFilesAction>
}

type ActionProps = PropsRuntime<typeof ASSISTANT_ACTIONS_SLOT> & PropsLocale<typeof namespace> & ActionInjected

function BranchButton({
  sessionId,
  files,
  config,
  canArchive,
  branch,
  t,
}: {
  readonly sessionId: SessionId
  readonly files: readonly MatchedContextFile[]
  readonly config: ConfigMirrorSnapshot
  readonly canArchive: boolean
  readonly branch: ActionInjected['branch']
  readonly t: ActionProps['t']
}): ReactNode {
  const [busy, setBusy] = useState(false)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform)
  const summary = files.length === 1
    ? t('actionTooltipSingle', { file: files[0]!.label })
    : t('actionTooltipMany', { n: files.length, files: formatTooltipFiles(files) })
  const tooltipLabel = canArchive
    ? `${summary} · ${t('archiveHint', { key: isMac ? '⌥' : 'Alt' })}`
    : summary

  return (
    <Tooltip label={tooltipLabel} side="bottom">
      <button
        type="button"
        className="dsh-fbcs-btn"
        data-archive-safe=""
        data-atlas-landmark={ENTRY_ID}
        data-dsh-fbcs-trigger=""
        data-action-ongoing={busy || undefined}
        aria-label={t('actionLabel')}
        aria-busy={busy || undefined}
        disabled={busy}
        onClick={async (event) => {
          if (busy) return
          setBusy(true)
          const openingText = resolveOpeningText({
            contextDir: config.contextDir,
            configuredOpening: config.openingTemplate,
            hasOpeningOverride: config.hasOpeningOverride,
            localizedDefaultOpening: t('defaultOpening'),
          })
          try {
            await branch({
              sourceSessionId: sessionId,
              files,
              openingText,
              archiveSource: shouldArchiveOnClick(event, canArchive),
              branchFailedText: t('branchFailed'),
              archiveFailedText: t('archiveFailed'),
            })
          } finally {
            if (mountedRef.current) setBusy(false)
          }
        }}
      >
        <ContextBranchIcon />
      </button>
    </Tooltip>
  )
}

function WorkspaceBranchSeat(props: {
  readonly workspaceId: WorkspaceId
  readonly useWorkspaceAccess: ActionProps['useWorkspaceAccess']
  readonly sessionId: SessionId
  readonly files: readonly MatchedContextFile[]
  readonly config: ConfigMirrorSnapshot
  readonly canArchive: boolean
  readonly branch: ActionInjected['branch']
  readonly t: ActionProps['t']
}): ReactNode {
  const canCreate = props.useWorkspaceAccess(props.workspaceId, 'session/create')
  if (!canCreate) return null
  return (
    <BranchButton
      sessionId={props.sessionId}
      files={props.files}
      config={props.config}
      canArchive={props.canArchive}
      branch={props.branch}
      t={props.t}
    />
  )
}

function GlobalBranchSeat(props: {
  readonly useAccess: ActionProps['useAccess']
  readonly sessionId: SessionId
  readonly files: readonly MatchedContextFile[]
  readonly config: ConfigMirrorSnapshot
  readonly canArchive: boolean
  readonly branch: ActionInjected['branch']
  readonly t: ActionProps['t']
}): ReactNode {
  const canCreate = props.useAccess('session/create')
  if (!canCreate) return null
  return (
    <BranchButton
      sessionId={props.sessionId}
      files={props.files}
      config={props.config}
      canArchive={props.canArchive}
      branch={props.branch}
      t={props.t}
    />
  )
}

function ContextBranchAction(props: ActionProps): ReactNode {
  const {
    sessionId,
    messageId,
    useChat,
    useWorkspaces,
    useSession,
    useAccess,
    useWorkspaceAccess,
    subscribeConfig,
    getConfig,
    subscribeSessions,
    getSessions,
    branch,
    t,
  } = props
  const cachedNodeKey = useRef<string | null>(null)
  const markdown = useChat(chat => assistantMarkdownOf(chat, messageId, cachedNodeKey))
  const config = useSyncExternalStore(subscribeConfig, getConfig, getConfig)
  const sessions = useSyncExternalStore(subscribeSessions, getSessions, getSessions)
  const subagent = useSession(state => state.subagent)
  const workspace = useWorkspaces(state => state.items.find(item => item.sessionIds.includes(sessionId)))
  const archived = useWorkspaces(state => state.archivedSessionIds.includes(sessionId))
  const canArchive = useAccess('workspace/archiveSession') && !archived

  const cwd = sessions.byId[sessionId]?.cwd ?? workspace?.path
  const files = useMemo(
    () => extractContextFiles({ markdown, contextDir: config.contextDir, cwd }),
    [markdown, config.contextDir, cwd],
  )

  if (subagent !== null && subagent.address.mode !== 'continuable') return null
  if (files.length === 0) return null

  if (workspace !== undefined) {
    return (
      <WorkspaceBranchSeat
        workspaceId={workspace.workspaceId}
        useWorkspaceAccess={useWorkspaceAccess}
        sessionId={sessionId}
        files={files}
        config={config}
        canArchive={canArchive}
        branch={branch}
        t={t}
      />
    )
  }

  return (
    <GlobalBranchSeat
      useAccess={useAccess}
      sessionId={sessionId}
      files={files}
      config={config}
      canArchive={canArchive}
      branch={branch}
      t={t}
    />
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

  let configForm: ConfigForm<ContextSwitchConfig> | undefined
  let currentConfig: ConfigMirrorSnapshot = DEFAULT_MIRROR
  const configListeners = new Set<() => void>()

  const refreshConfig = (): void => {
    const next = mirrorFromForm(configForm)
    if (
      next.contextDir === currentConfig.contextDir
      && next.openingTemplate === currentConfig.openingTemplate
      && next.hasOpeningOverride === currentConfig.hasOpeningOverride
    ) return
    currentConfig = next
    for (const listener of configListeners) listener()
  }

  const subscribeConfig = (listener: () => void): (() => void) => {
    configListeners.add(listener)
    return () => { configListeners.delete(listener) }
  }
  const getConfig = (): ConfigMirrorSnapshot => currentConfig

  ctx.inject(['slots', 'locale', 'configForms'], (scope) => {
    const form = scope.configForms.get<ContextSwitchConfig>(ENTRY_ID)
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
    }, ContextSwitchSettings)), `${ENTRY_ID}: settings`)
  })

  ctx.effect(() => {
    const lifetime = new AbortController()
    const branch = createBranchFromContextFilesAction(ctx, lifetime.signal)
    const disposeAction = ctx.slots.inject(ASSISTANT_ACTIONS_SLOT, () => ctx.slots.register({
      name: ASSISTANT_ACTIONS_SLOT,
      id: ENTRY_ID,
      order: 32,
      locale: namespace,
      inject: () => ({
        subscribeConfig,
        getConfig,
        subscribeSessions: listener => ctx.sessions.list.subscribe(listener),
        getSessions: () => ctx.sessions.list.getSnapshot(),
        branch,
      }),
    }, ContextBranchAction))
    return () => {
      lifetime.abort()
      disposeAction()
    }
  }, `${ENTRY_ID}: assistant action`)
}
