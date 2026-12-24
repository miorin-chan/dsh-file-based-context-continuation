/**
 * Client half of `@miorin/dsh-file-based-context-continuation`.
 *
 * Contributes:
 * 1. `conversation.chat.assistant-actions` button (`order: 32`) shown only when
 *    a finalized reply links at least one file or trailing-slash directory inside
 *    the configured context folder. Clicking creates a fresh session prefilled
 *    with those native `@file` / `@folder/` references and the configured (or
 *    localized default) opening prompt.
 * 2. `plugins.bundle.config` settings panel for `contextDir`, `promptTemplate`,
 *    and `openingTemplate`.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { ChatConversationViewNode, ChatNode, ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-commands/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-input-trigger/client'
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
  extractAssistantMarkdown,
  extractContextTargets,
  normalizeContextDir,
  normalizeTemplateConfig,
  resolveOpeningText,
  type ContextContinuationConfig,
  type MatchedContextTarget,
  type TemplateConfig,
} from '@miorin/file-based-context-continuation/core'
import { ENTRY_ID, PACKAGE_NAME } from '../lib/dsh.js'
import { createContinueFromContextAction, sessionWorkingDirectory, shouldArchiveOnClick } from './continue.js'
import { registerContextContinueCommand, type ConfigMirrorSnapshot } from './commands.js'
import { ContextContinueIcon } from './icon.js'
import { labels, namespace } from './locales.js'
import { ContextContinuationSettings } from './settings.js'

const ASSISTANT_ACTIONS_SLOT = 'conversation.chat.assistant-actions'
const CONFIG_SLOT = 'plugins.bundle.config'

const DEFAULT_MIRROR: ConfigMirrorSnapshot = {
  contextDir: DEFAULT_CONFIG.contextDir,
  opening: DEFAULT_CONFIG.opening,
}

function sameTemplateConfig(a: TemplateConfig, b: TemplateConfig): boolean {
  if (a.mode !== b.mode) return false
  return a.mode !== 'custom' || (b.mode === 'custom' && a.template === b.template)
}

function mirrorFromForm(form: ConfigForm<ContextContinuationConfig> | undefined): ConfigMirrorSnapshot {
  if (form === undefined) return DEFAULT_MIRROR
  const snap = form.getSnapshot()
  return {
    contextDir: normalizeContextDir(snap.value?.contextDir),
    opening: normalizeTemplateConfig(snap.value?.opening),
  }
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

function formatTooltipTargets(targets: readonly MatchedContextTarget[]): string {
  const shown = targets.slice(0, 3).map(target => target.label)
  return targets.length > 3 ? `${shown.join(', ')}…` : shown.join(', ')
}

interface ActionInjected {
  readonly configStore: {
    readonly subscribe: (listener: () => void) => () => void
    readonly getSnapshot: () => ConfigMirrorSnapshot
  }
  readonly continueFromContext: ReturnType<typeof createContinueFromContextAction>
}

type ActionProps = PropsRuntime<typeof ASSISTANT_ACTIONS_SLOT> & PropsLocale<typeof namespace> & ActionInjected

function ContinueButton({
  sessionId,
  targets,
  config,
  canArchive,
  continueFromContext,
  t,
}: {
  readonly sessionId: SessionId
  readonly targets: readonly MatchedContextTarget[]
  readonly config: ConfigMirrorSnapshot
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
          const openingText = resolveOpeningText({
            contextDir: config.contextDir,
            opening: config.opening,
            localizedDefaultOpening: t('defaultOpening'),
          })
          try {
            await continueFromContext({
              sourceSessionId: sessionId,
              targets,
              openingText,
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
  const config = useSyncExternalStore(configStore.subscribe, configStore.getSnapshot, configStore.getSnapshot)
  const subagent = useSession(state => state.subagent)
  const remoteHost = useProjection?.('workingDirectoryHost')
  const workspace = useWorkspaces(state => state.items.find(item => item.sessionIds.includes(sessionId)))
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
      config={config}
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

  let configForm: ConfigForm<ContextContinuationConfig> | undefined
  let currentConfig: ConfigMirrorSnapshot = DEFAULT_MIRROR
  const configListeners = new Set<() => void>()

  const refreshConfig = (): void => {
    const next = mirrorFromForm(configForm)
    if (
      next.contextDir === currentConfig.contextDir
      && sameTemplateConfig(next.opening, currentConfig.opening)
    ) return
    currentConfig = next
    for (const listener of configListeners) listener()
  }

  const configStore = {
    subscribe(listener: () => void): (() => void) {
      configListeners.add(listener)
      return () => { configListeners.delete(listener) }
    },
    getSnapshot: (): ConfigMirrorSnapshot => currentConfig,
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

  const actionLifetime = new AbortController()
  ctx.effect(() => () => { actionLifetime.abort() }, `${ENTRY_ID}: action lifetime`)
  const continueFromContext = createContinueFromContextAction(ctx, actionLifetime.signal)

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
      getConfig: () => configStore.getSnapshot(),
      continueFromContext,
    })
  })
}
