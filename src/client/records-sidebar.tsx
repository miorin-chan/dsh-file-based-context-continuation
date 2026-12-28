/**
 * Right-Sidebar tab (`context-records`) for browsing, continuing, archiving,
 * and restoring active, formal archived, and optional discarded (`deadbeef/`)
 * task records for the mounted local root session.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Button,
  Checkbox,
  IconRefreshOutlineRegular,
  Input,
  SegmentedControl,
  Tag,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { Context } from '@deepseek-ai/cordis'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ChatConversationViewNode, ChatNode, ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { ShortcutCommandId, Shortcuts } from '@deepseek-ai/dsh-client-shortcuts/client'
import type {
  SidebarRightTabDefinition,
  UseSidebarRightTabInfo,
} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createLazyTransportFetch, type TransportFetch } from '@miorin/dsh-http-bridge/client'
import {
  extractAssistantMarkdown,
  extractContextTargets,
  matchContextTargets,
} from '@miorin/file-based-context-continuation/core'
import {
  ENTRY_ID,
  SIDEBAR_GUIDE_ID,
  SIDEBAR_GUIDE_ORDER,
  SIDEBAR_SHORTCUT_ID,
  SIDEBAR_TAB_ID,
  SIDEBAR_TAB_KIND,
} from '../lib/dsh.js'
import {
  isMatchedTarget,
  postContextRecordsRoute,
  readActiveLocale,
  sessionWorkingDirectory,
  shouldArchiveOnClick,
  type ActiveLocaleReader,
  type createContinueFromContextAction,
} from './continue.js'
import { ContextContinueIcon } from './icon.js'
import { namespace } from './locales.js'

const RECORD_NAME_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*$/
const MENTION_TOKEN_RE = /(?:^|[\s([{"'])@(?:"([^"\n]+)"|([^\s,.;:!?)\]}"']+))/g

type TabScope = 'active' | 'archived'
type ArchiveMode = 'default' | 'establish' | 'forcePlaceholder'

interface SidebarRecordRow {
  readonly name: string
  readonly title: string
  readonly status?: string
  readonly state: 'active' | 'archived'
  readonly archiveBucket?: 'formal' | 'deadbeef'
  readonly taskDir: string
  readonly readmePath?: string
  readonly files: readonly string[]
  readonly hasPlaceholder: boolean
  readonly placeholderEstablished?: true
  readonly scratchEntries: number
}

interface ExternalRefItem {
  readonly file: string
  readonly line: number
}

interface PanelNotice {
  readonly tone: 'info' | 'warning' | 'error'
  readonly text: string
  readonly refs?: readonly ExternalRefItem[]
}

export const RECORDS_SIDEBAR_STYLES = `
.dsh-fbcc-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  padding: 10px 12px 12px;
  gap: 8px;
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
}
.dsh-fbcc-panel-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.dsh-fbcc-panel .dsh-fbcc-panel-segment {
  flex: 1 1 auto;
  min-width: 0;
}
.dsh-fbcc-panel .dsh-fbcc-panel-refresh {
  flex: none;
}
.dsh-fbcc-panel .dsh-fbcc-panel-search {
  box-sizing: border-box;
  width: 100%;
}
.dsh-fbcc-panel .dsh-fbcc-panel-deadbeef-toggle {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-fbcc-panel-notice {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm);
  border: 1px solid var(--dsw-alias-border-primary);
  background: var(--dsw-alias-bg-layer-2);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.dsh-fbcc-panel-notice[data-tone='warning'] {
  border-color: var(--dsw-alias-state-warning-primary);
}
.dsh-fbcc-panel-notice[data-tone='error'] {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.dsh-fbcc-panel-notice-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.dsh-fbcc-panel-refs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.dsh-fbcc-panel-ref-btn {
  padding: 1px 6px;
  border-radius: var(--dsw-radius-xs, 4px);
  border: 1px solid var(--dsw-alias-border-primary);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
  cursor: pointer;
}
@media (hover: hover) {
  .dsh-fbcc-panel-ref-btn:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-fbcc-panel-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-right: 2px;
}
.dsh-fbcc-panel-empty {
  margin: 16px 4px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  text-align: center;
}
.dsh-fbcc-record-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-md, 8px);
  border: 1px solid var(--dsw-alias-border-primary);
  background: var(--dsw-alias-bg-layer-1);
  min-width: 0;
}
.dsh-fbcc-record-card[data-current='true'] {
  border-color: var(--dsw-alias-state-business-primary);
}
.dsh-fbcc-record-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.dsh-fbcc-record-title-btn {
  display: block;
  width: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 18px;
  font-weight: 500;
  text-align: start;
  cursor: pointer;
  overflow-wrap: anywhere;
}
.dsh-fbcc-record-title-btn:disabled {
  cursor: default;
}
@media (hover: hover) {
  .dsh-fbcc-record-title-btn:hover:not(:disabled) {
    color: var(--dsw-alias-state-business-primary);
    text-decoration: underline;
  }
}
.dsh-fbcc-record-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.dsh-fbcc-record-name {
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.dsh-fbcc-record-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.dsh-fbcc-record-confirm {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px 8px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-fbcc-panel-tab-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.dsh-fbcc-panel-tab-title svg {
  flex: none;
  width: 14px;
  height: 14px;
}
@media (pointer: coarse) {
  .dsh-fbcc-panel .dsh-fbcc-panel-search input {
    font-size: 16px;
  }
}
`

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/%3A/gi, ':')
}

function isWindowsStylePath(value: string): boolean {
  return /^[A-Za-z]:[/\\]/.test(value) || value.startsWith('\\\\')
}

/** Build a DSH `dsh-resource://file/session/...` URI for opening records or references in the native File Viewer. */
export function fileAddressFor(sessionId: string, rootDir: string, relOrAbsPath: string): string {
  const isAbs = relOrAbsPath.startsWith('/') || isWindowsStylePath(relOrAbsPath)
  const sep = isWindowsStylePath(rootDir) && rootDir.includes('\\') ? '\\' : '/'
  const full = isAbs || rootDir === ''
    ? relOrAbsPath
    : `${rootDir.replace(/[/\\]+$/, '')}${sep}${relOrAbsPath.replace(/^(?:\.?[/\\])+/, '')}`
  const normalized = full.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '')
  return `dsh-resource://file/session/${encodeSegment(sessionId)}/${normalized.split('/').map(encodeSegment).join('/')}`
}

function isAssistantStepNode(node: ChatConversationViewNode): node is ChatNode<'assistant-step'> {
  return node.kind === 'assistant-step'
}

function extractUserTextFromNode(node: ChatConversationViewNode): string {
  if (node.kind !== 'user' && node.kind !== 'steering') return ''
  const data = node.data as { readonly text?: unknown; readonly content?: unknown } | undefined
  if (!data) return ''
  if (typeof data.text === 'string') return data.text
  if (Array.isArray(data.content)) {
    const parts: string[] = []
    for (const block of data.content) {
      if (typeof block === 'string') {
        parts.push(block)
      } else if (typeof block === 'object' && block !== null && 'text' in block) {
        const text = (block as { readonly text?: unknown }).text
        if (typeof text === 'string') parts.push(text)
      }
    }
    return parts.join('\n')
  }
  return ''
}

function extractMentionPaths(text: string): readonly string[] {
  if (!text.includes('@')) return []
  const found: string[] = []
  MENTION_TOKEN_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = MENTION_TOKEN_RE.exec(text)) !== null) {
    const raw = match[1] ?? match[2]
    if (raw !== undefined && raw.trim() !== '') found.push(raw)
  }
  return found
}

/** Collect active dated record names (`YYYY-MM-DD-<slug>`) cited in assistant links or user `@` mentions. */
export function extractSessionCitedRecordNames(
  chat: ChatSnapshot | undefined,
  contextDir: string,
  cwd: string | undefined,
): ReadonlySet<string> {
  const names = new Set<string>()
  if (chat === undefined) return names
  const addTargets = (targets: readonly { readonly subpath: string }[]) => {
    for (const target of targets) {
      const lead = target.subpath.split('/', 1)[0]
      if (lead !== undefined && RECORD_NAME_RE.test(lead)) names.add(lead)
    }
  }
  for (const node of chat.nodes.values()) {
    if (isAssistantStepNode(node)) {
      const markdown = extractAssistantMarkdown(node.data.blocks)
      if (markdown !== '') {
        addTargets(extractContextTargets({ markdown, contextDir, cwd, scope: 'all' }))
      }
      continue
    }
    const userText = extractUserTextFromNode(node)
    if (userText !== '') {
      const mentionPaths = extractMentionPaths(userText)
      if (mentionPaths.length > 0) {
        addTargets(matchContextTargets({ targetPaths: mentionPaths, contextDir, cwd }))
      }
      addTargets(extractContextTargets({ markdown: userText, contextDir, cwd, scope: 'all' }))
    }
  }
  return names
}

/** Open `SIDEBAR_TAB_KIND` once `sidebarRight.mounted` settles on `targetSessionId`. */
export function scheduleSidebarRecordsOpen(
  sidebarRight: Pick<Context['sidebarRight'], 'mounted' | 'openTab'>,
  targetSessionId: string,
  options?: {
    readonly maxAttempts?: number
    readonly schedule?: (fn: () => void) => () => void
  },
): () => void {
  const mountedNow = sidebarRight.mounted.getSnapshot()
  if (mountedNow === targetSessionId) {
    sidebarRight.openTab(SIDEBAR_TAB_KIND)
    return () => {}
  }

  let cancelled = false
  let attempts = 0
  let cancelScheduled: (() => void) | undefined
  let unsubscribeMounted: (() => void) | undefined
  const maxAttempts = options?.maxAttempts ?? 20
  const schedule = options?.schedule ?? ((fn: () => void) => {
    if (typeof requestAnimationFrame === 'function') {
      const id = requestAnimationFrame(fn)
      return () => { cancelAnimationFrame(id) }
    }
    const id = setTimeout(fn, 16)
    return () => { clearTimeout(id) }
  })

  const cleanup = (): void => {
    if (cancelled) return
    cancelled = true
    cancelScheduled?.()
    unsubscribeMounted?.()
  }

  const tryOpen = (): boolean => {
    if (cancelled) return true
    if (sidebarRight.mounted.getSnapshot() !== targetSessionId) return false
    sidebarRight.openTab(SIDEBAR_TAB_KIND)
    return true
  }

  const step = (): void => {
    if (cancelled) return
    const current = sidebarRight.mounted.getSnapshot()
    if (current !== undefined && current !== targetSessionId) {
      cleanup()
      return
    }
    if (tryOpen()) {
      cleanup()
      return
    }
    attempts += 1
    if (attempts >= maxAttempts) {
      cleanup()
      return
    }
    cancelScheduled = schedule(step)
  }

  unsubscribeMounted = sidebarRight.mounted.subscribe(() => {
    if (cancelled) return
    const current = sidebarRight.mounted.getSnapshot()
    if (current !== undefined && current !== targetSessionId) {
      cleanup()
      return
    }
    if (tryOpen()) cleanup()
  })
  cancelScheduled = schedule(step)
  return cleanup
}

function isSidebarRecordRow(value: unknown): value is SidebarRecordRow {
  if (typeof value !== 'object' || value === null) return false
  const row = value as Partial<SidebarRecordRow>
  return typeof row.name === 'string'
    && typeof row.title === 'string'
    && (row.state === 'active' || row.state === 'archived')
    && typeof row.taskDir === 'string'
    && Array.isArray(row.files)
    && typeof row.hasPlaceholder === 'boolean'
    && typeof row.scratchEntries === 'number'
}

function parseExternalRefs(value: unknown): readonly ExternalRefItem[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is ExternalRefItem => (
    typeof item === 'object'
    && item !== null
    && typeof (item as { file?: unknown }).file === 'string'
    && typeof (item as { line?: unknown }).line === 'number'
  ))
}

export interface EffectiveConfigUpdate {
  readonly workspaceId?: string
  readonly sessionId: SessionId
  readonly contextDir: string
  readonly archiveRootDir?: string
  readonly placeholderByDefault?: boolean
}

interface SidebarTabInjected {
  readonly locale: ActiveLocaleReader
  readonly sidebarRightTabs: Pick<Context['sidebarRightTabs'], 'candidates'>
  readonly continueFromContext: ReturnType<typeof createContinueFromContextAction>
  readonly getDefaultContextDir: (workspaceId: string | undefined, sessionId: SessionId) => string
  readonly onEffectiveConfig?: (update: EffectiveConfigUpdate) => void
  readonly fetchImpl?: TransportFetch
}

type SidebarTabProps = PropsRuntime<'sidebar.right.pane.tab'>
  & PropsLocale<typeof namespace>
  & { readonly hooks: { readonly tabInfo: UseSidebarRightTabInfo } }
  & SidebarTabInjected

function RecordsSidebarTitle(props: { readonly t: PropsLocale<typeof namespace>['t'] }): ReactNode {
  return (
    <span className="dsh-fbcc-panel-tab-title">
      <ContextContinueIcon size={14} />
      <span>{props.t('sidebarTabTitle')}</span>
    </span>
  )
}

function RecordsSidebarTab(props: SidebarTabProps): ReactNode {
  const {
    sessionId,
    useChat,
    useSessions,
    useWorkspaces,
    useSession,
    useProjection,
    useAccess,
    useTabInfo,
    locale,
    sidebarRightTabs,
    continueFromContext,
    getDefaultContextDir,
    onEffectiveConfig,
    fetchImpl,
    t,
  } = props

  const doFetch = useMemo(() => createLazyTransportFetch(fetchImpl), [fetchImpl])
  const tabInfo = useTabInfo()
  const visible = tabInfo.tab.visible
  const subagent = useSession(state => state.subagent)
  const remoteHost = useProjection?.('workingDirectoryHost')
  const workspace = useWorkspaces(state => state.items.find(item => item.sessionIds.includes(sessionId)))
  const archived = useWorkspaces(state => state.archivedSessionIds.includes(sessionId))
  const canArchive = useAccess('workspace/archiveSession') && !archived
  const cwd = useSessions(list => sessionWorkingDirectory(list, sessionId, workspace?.path))
  const eligible = subagent === null && (remoteHost === undefined || remoteHost === null)

  const segmentId = useId()
  const [scope, setScope] = useState<TabScope>('active')
  const [search, setSearch] = useState('')
  const [includeDeadbeef, setIncludeDeadbeef] = useState(false)
  const [records, setRecords] = useState<readonly SidebarRecordRow[]>([])
  const [rootDir, setRootDir] = useState('')
  const [effectiveContextDir, setEffectiveContextDir] = useState(() => getDefaultContextDir(workspace?.workspaceId, sessionId))
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busyRecord, setBusyRecord] = useState<string | null>(null)
  const [pendingConfirm, setPendingConfirm] = useState<{ readonly name: string; readonly mode: ArchiveMode } | null>(null)
  const [notice, setNotice] = useState<PanelNotice | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
    }
  }, [])

  const chat = useChat(snapshot => snapshot)
  const citedNames = useMemo(
    () => extractSessionCitedRecordNames(chat, effectiveContextDir, cwd),
    [chat, effectiveContextDir, cwd],
  )

  const refresh = useCallback(async (): Promise<void> => {
    if (!eligible) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLoading(true)
    setLoadError(null)
    try {
      const data = await postContextRecordsRoute(
        doFetch,
        { action: 'list', sessionId, scope: 'all', includeDeadbeef: true },
        controller.signal,
        t('commandLoadFailed'),
      )
      if (!mountedRef.current || controller.signal.aborted) return
      if (data.ok !== true || !Array.isArray(data.records)) {
        setLoadError(typeof data.message === 'string' ? data.message : t('commandLoadFailed'))
        return
      }
      const nextRows = data.records.filter(isSidebarRecordRow)
      setRecords(nextRows)
      if (typeof data.rootDir === 'string') setRootDir(data.rootDir)
      const eff = data.effective as { readonly contextDir?: unknown; readonly archiveRootDir?: unknown; readonly placeholderByDefault?: unknown } | undefined
      if (eff && typeof eff.contextDir === 'string') {
        setEffectiveContextDir(eff.contextDir)
        onEffectiveConfig?.({
          workspaceId: workspace?.workspaceId,
          sessionId,
          contextDir: eff.contextDir,
          ...(typeof eff.archiveRootDir === 'string' ? { archiveRootDir: eff.archiveRootDir } : {}),
          ...(typeof eff.placeholderByDefault === 'boolean' ? { placeholderByDefault: eff.placeholderByDefault } : {}),
        })
      } else if (typeof data.contextDir === 'string') {
        setEffectiveContextDir(data.contextDir)
      }
      setLoaded(true)
    } catch (error) {
      if (!mountedRef.current || controller.signal.aborted) return
      setLoadError(error instanceof Error && error.message.trim() !== '' ? error.message : t('commandLoadFailed'))
    } finally {
      if (mountedRef.current && abortRef.current === controller) {
        abortRef.current = null
        setLoading(false)
      }
    }
  }, [eligible, doFetch, sessionId, t, onEffectiveConfig, workspace?.workspaceId])

  useEffect(() => {
    if (!eligible || !visible || loaded || loading) return
    void refresh()
  }, [eligible, visible, loaded, loading, refresh])

  useEffect(() => {
    if (!eligible) return undefined
    return tabInfo.tab.actions.bindCommands({ refresh: () => { void refresh() } })
  }, [eligible, tabInfo.tab.actions, refresh])

  const openFile = useCallback((relOrAbsPath: string): void => {
    const base = rootDir !== '' ? rootDir : (cwd ?? '')
    if (base === '') return
    const address = fileAddressFor(sessionId, base, relOrAbsPath)
    if (sidebarRightTabs.candidates(address).length === 0) return
    tabInfo.tab.actions.openResource(address, { preferNewPane: true })
  }, [rootDir, cwd, sessionId, sidebarRightTabs, tabInfo.tab.actions])

  const runHandoff = useCallback(async (task: string, archiveSource: boolean): Promise<boolean> => {
    const activeLocale = readActiveLocale(locale)
    const data = await postContextRecordsRoute(
      doFetch,
      { action: 'handoff', sessionId, task, ...(activeLocale !== undefined ? { locale: activeLocale } : {}) },
      new AbortController().signal,
      t('commandLoadFailed'),
    )
    if (data.ok !== true) {
      setNotice({
        tone: 'error',
        text: data.reason === 'not-found'
          ? t('commandNotFound', { task })
          : (typeof data.message === 'string' ? data.message : t('commandLoadFailed')),
      })
      return false
    }
    const targets = Array.isArray(data.targets) ? data.targets.filter(isMatchedTarget) : []
    if (targets.length === 0) {
      setNotice({ tone: 'error', text: t('commandEmptyTargets') })
      return false
    }
    const ok = await continueFromContext({
      sourceSessionId: sessionId,
      targets,
      openingText: typeof data.openingText === 'string' ? data.openingText : '',
      archiveSource,
      continueFailedText: t('continueFailed'),
      archiveFailedText: t('archiveFailed'),
    })
    if (!ok) setNotice({ tone: 'error', text: t('continueFailed') })
    return ok
  }, [locale, doFetch, sessionId, t, continueFromContext])

  const performArchive = useCallback(async (record: SidebarRecordRow, mode: ArchiveMode, dropScratch: boolean): Promise<void> => {
    setBusyRecord(record.name)
    setPendingConfirm(null)
    try {
      const data = await postContextRecordsRoute(
        doFetch,
        {
          action: 'archive',
          sessionId,
          task: record.name,
          ...(dropScratch ? { dropScratch: true } : {}),
          ...(mode === 'establish' ? { establish: true } : {}),
          ...(mode === 'forcePlaceholder' ? { forcePlaceholder: true } : {}),
        },
        new AbortController().signal,
        t('sidebarMutationFailed'),
      )
      if (!mountedRef.current) return
      if (data.ok !== true) {
        setNotice({
          tone: 'error',
          text: typeof data.message === 'string' ? data.message : t('sidebarMutationFailed'),
        })
        return
      }
      const refs = parseExternalRefs(data.externalReferences)
      setNotice({
        tone: refs.length > 0 ? 'warning' : 'info',
        text: t('sidebarArchivedNotice', { name: record.name }),
        ...(refs.length > 0 ? { refs } : {}),
      })
      await refresh()
    } catch (error) {
      if (!mountedRef.current) return
      setNotice({
        tone: 'error',
        text: error instanceof Error && error.message.trim() !== '' ? error.message : t('sidebarMutationFailed'),
      })
    } finally {
      if (mountedRef.current) setBusyRecord(null)
    }
  }, [doFetch, sessionId, t, refresh])

  const performRestore = useCallback(async (
    record: SidebarRecordRow,
    options: { readonly continueAfter: boolean; readonly archiveSource: boolean },
  ): Promise<void> => {
    setBusyRecord(record.name)
    try {
      const data = await postContextRecordsRoute(
        doFetch,
        { action: 'restore', sessionId, task: record.taskDir },
        new AbortController().signal,
        t('sidebarMutationFailed'),
      )
      if (!mountedRef.current) return
      if (data.ok !== true) {
        setNotice({
          tone: 'error',
          text: typeof data.message === 'string' ? data.message : t('sidebarMutationFailed'),
        })
        return
      }
      const refs = parseExternalRefs(data.externalReferences)
      const restoredName = typeof data.name === 'string' ? data.name : record.name
      setNotice({
        tone: refs.length > 0 ? 'warning' : 'info',
        text: t('sidebarRestoredNotice', { name: restoredName }),
        ...(refs.length > 0 ? { refs } : {}),
      })
      await refresh()
      if (options.continueAfter && mountedRef.current) {
        await runHandoff(restoredName, options.archiveSource)
      }
    } catch (error) {
      if (!mountedRef.current) return
      setNotice({
        tone: 'error',
        text: error instanceof Error && error.message.trim() !== '' ? error.message : t('sidebarMutationFailed'),
      })
    } finally {
      if (mountedRef.current) setBusyRecord(null)
    }
  }, [doFetch, sessionId, t, refresh, runHandoff])

  const requestArchive = useCallback((record: SidebarRecordRow, mode: ArchiveMode): void => {
    if (record.scratchEntries > 0) {
      setPendingConfirm({ name: record.name, mode })
      return
    }
    void performArchive(record, mode, false)
  }, [performArchive])

  if (!eligible) {
    return (
      <div className="dsh-fbcc-panel" data-dsh-fbcc-panel="">
        <p className="dsh-fbcc-panel-empty">{t('sidebarUnavailable')}</p>
      </div>
    )
  }

  const activeRows = records.filter(row => row.state === 'active')
  const archivedRows = records.filter(row => (
    row.state === 'archived' && (includeDeadbeef || row.archiveBucket !== 'deadbeef')
  ))
  const needle = search.trim().toLowerCase()
  const matchesSearch = (row: SidebarRecordRow): boolean => {
    if (needle === '') return true
    return row.title.toLowerCase().includes(needle)
      || row.name.toLowerCase().includes(needle)
      || (row.status?.toLowerCase().includes(needle) ?? false)
      || row.files.some(file => file.toLowerCase().includes(needle))
  }

  const shownRows = (scope === 'active'
    ? [...activeRows].sort((a, b) => {
      const aCited = citedNames.has(a.name) ? 1 : 0
      const bCited = citedNames.has(b.name) ? 1 : 0
      if (aCited !== bCited) return bCited - aCited
      return b.name.localeCompare(a.name)
    })
    : [...archivedRows].sort((a, b) => b.name.localeCompare(a.name))
  ).filter(matchesSearch)

  const canOpenFile = (relOrAbsPath: string): boolean => {
    const base = rootDir !== '' ? rootDir : (cwd ?? '')
    if (base === '') return false
    return sidebarRightTabs.candidates(fileAddressFor(sessionId, base, relOrAbsPath)).length > 0
  }

  return (
    <div className="dsh-fbcc-panel" data-dsh-fbcc-panel="">
      <div className="dsh-fbcc-panel-toolbar">
        <SegmentedControl<TabScope>
          id={segmentId}
          className="dsh-fbcc-panel-segment"
          label={t('sidebarSegmentLabel')}
          value={scope}
          onChange={next => { setScope(next); setPendingConfirm(null) }}
          options={[
            { value: 'active', label: t('sidebarTabActive', { n: activeRows.length }) },
            { value: 'archived', label: t('sidebarTabArchived', { n: archivedRows.length }) },
          ]}
        />
        <Tooltip label={t('sidebarRefresh')} side="bottom">
          <Button
            variant="ghost"
            size="sm"
            className="dsh-fbcc-panel-refresh"
            aria-label={t('sidebarRefresh')}
            disabled={loading}
            icon={<IconRefreshOutlineRegular size={16} />}
            onClick={() => { void refresh() }}
          />
        </Tooltip>
      </div>

      <Input
        className="dsh-fbcc-panel-search"
        type="search"
        value={search}
        placeholder={t('pickerPlaceholder')}
        aria-label={t('pickerPlaceholder')}
        onChange={event => { setSearch(event.target.value) }}
      />

      {scope === 'archived' && (
        <Checkbox
          className="dsh-fbcc-panel-deadbeef-toggle"
          checked={includeDeadbeef}
          onChange={setIncludeDeadbeef}
          label={t('sidebarIncludeDeadbeef')}
        />
      )}

      {notice !== null && (
        <div className="dsh-fbcc-panel-notice" data-tone={notice.tone} role={notice.tone === 'error' ? 'alert' : 'status'}>
          <div className="dsh-fbcc-panel-notice-head">
            <span>{notice.text}</span>
            <Button
              variant="ghost"
              size="sm"
              className="dsh-fbcc-panel-notice-close"
              aria-label={t('dialogClose')}
              onClick={() => { setNotice(null) }}
            >
              ×
            </Button>
          </div>
          {notice.refs && notice.refs.length > 0 && (
            <>
              <span>{t('sidebarExternalRefsWarning', { n: notice.refs.length })}</span>
              <div className="dsh-fbcc-panel-refs">
                {notice.refs.map(ref => (
                  <button
                    key={`${ref.file}:${ref.line}`}
                    type="button"
                    className="dsh-fbcc-panel-ref-btn"
                    data-dsh-fbcc-ref-link=""
                    disabled={!canOpenFile(ref.file)}
                    onClick={() => { openFile(ref.file) }}
                  >
                    {ref.file}:{ref.line}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {loadError !== null && (
        <div className="dsh-fbcc-panel-notice" data-tone="error" role="alert">
          <span>{loadError}</span>
        </div>
      )}

      <div className="dsh-fbcc-panel-list" data-dsh-fbcc-list="">
        {loading && !loaded ? (
          <p className="dsh-fbcc-panel-empty">{t('sidebarLoading')}</p>
        ) : shownRows.length === 0 ? (
          <p className="dsh-fbcc-panel-empty">
            {needle !== ''
              ? t('sidebarNoMatches')
              : scope === 'active'
                ? t('sidebarEmptyActive')
                : t('sidebarEmptyArchived')}
          </p>
        ) : shownRows.map((record) => {
          const isCurrent = record.state === 'active' && citedNames.has(record.name)
          const isBusy = busyRecord === record.name
          const confirm = pendingConfirm?.name === record.name ? pendingConfirm : null
          const readmeOpenable = record.readmePath !== undefined && canOpenFile(record.readmePath)
          const isDeadbeef = record.state === 'archived' && record.archiveBucket === 'deadbeef'
          return (
            <article
              key={`${record.state}:${record.taskDir}`}
              className="dsh-fbcc-record-card"
              data-dsh-fbcc-record={record.name}
              data-current={isCurrent ? 'true' : undefined}
            >
              <div className="dsh-fbcc-record-head">
                <button
                  type="button"
                  className="dsh-fbcc-record-title-btn"
                  data-dsh-fbcc-record-open=""
                  disabled={!readmeOpenable}
                  title={readmeOpenable ? t('sidebarOpenReadme', { file: record.readmePath! }) : undefined}
                  onClick={() => { if (record.readmePath !== undefined) openFile(record.readmePath) }}
                >
                  {record.title}
                </button>
                <div className="dsh-fbcc-record-meta">
                  <span className="dsh-fbcc-record-name">{record.name}</span>
                  {isCurrent && <Tag tone="info" className="dsh-fbcc-record-tag">{t('sidebarCurrentSessionTag')}</Tag>}
                  {isDeadbeef && <Tag tone="warning" className="dsh-fbcc-record-tag">{t('sidebarDeadbeefTag')}</Tag>}
                  {record.state === 'active' && record.hasPlaceholder && (
                    <Tag tone="neutral" className="dsh-fbcc-record-tag">{t('recordPlaceholderTag')}</Tag>
                  )}
                  {record.scratchEntries > 0 && (
                    <Tag tone="warning" className="dsh-fbcc-record-tag">{t('sidebarScratchTag', { n: record.scratchEntries })}</Tag>
                  )}
                  {record.status !== undefined && record.status !== '' && (
                    <Tag tone="quiet" className="dsh-fbcc-record-tag">{record.status}</Tag>
                  )}
                </div>
              </div>

              {confirm !== null ? (
                <div className="dsh-fbcc-record-confirm" data-dsh-fbcc-scratch-confirm="">
                  <span>{t('sidebarConfirmDropScratch', { n: record.scratchEntries })}</span>
                  <div className="dsh-fbcc-record-actions">
                    <Button
                      variant="primary"
                      size="sm"
                      className="dsh-fbcc-action-btn"
                      disabled={isBusy}
                      onClick={() => { void performArchive(record, confirm.mode, true) }}
                    >
                      {t('sidebarConfirmArchiveBtn')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="dsh-fbcc-action-btn"
                      disabled={isBusy}
                      onClick={() => { setPendingConfirm(null) }}
                    >
                      {t('dialogCancel')}
                    </Button>
                  </div>
                </div>
              ) : record.state === 'active' ? (
                <div className="dsh-fbcc-record-actions">
                  <Button
                    variant="outline"
                    size="sm"
                    className="dsh-fbcc-action-btn"
                    disabled={isBusy}
                    onClick={event => { void runHandoff(record.name, shouldArchiveOnClick(event, canArchive)) }}
                  >
                    {t('sidebarActionContinue')}
                  </Button>
                  {record.hasPlaceholder && record.placeholderEstablished ? (
                    <>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="dsh-fbcc-action-btn"
                        disabled={isBusy}
                        onClick={() => { requestArchive(record, 'establish') }}
                      >
                        {t('sidebarActionPromoteArchive')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="dsh-fbcc-action-btn"
                        disabled={isBusy}
                        onClick={() => { requestArchive(record, 'forcePlaceholder') }}
                      >
                        {t('sidebarActionDiscardPlaceholder')}
                      </Button>
                    </>
                  ) : record.hasPlaceholder ? (
                    <>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="dsh-fbcc-action-btn"
                        disabled={isBusy}
                        onClick={() => { requestArchive(record, 'default') }}
                      >
                        {t('sidebarActionArchive')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="dsh-fbcc-action-btn"
                        disabled={isBusy}
                        onClick={() => { requestArchive(record, 'establish') }}
                      >
                        {t('sidebarActionPromoteArchive')}
                      </Button>
                    </>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="dsh-fbcc-action-btn"
                      disabled={isBusy}
                      onClick={() => { requestArchive(record, 'default') }}
                    >
                      {t('sidebarActionArchive')}
                    </Button>
                  )}
                </div>
              ) : (
                <div className="dsh-fbcc-record-actions">
                  <Button
                    variant="primary"
                    size="sm"
                    className="dsh-fbcc-action-btn"
                    disabled={isBusy}
                    onClick={event => {
                      void performRestore(record, {
                        continueAfter: true,
                        archiveSource: shouldArchiveOnClick(event, canArchive),
                      })
                    }}
                  >
                    {t('sidebarActionRestoreContinue')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="dsh-fbcc-action-btn"
                    disabled={isBusy}
                    onClick={() => {
                      void performRestore(record, { continueAfter: false, archiveSource: false })
                    }}
                  >
                    {t('sidebarActionRestore')}
                  </Button>
                  {!isDeadbeef && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="dsh-fbcc-action-btn"
                      disabled={isBusy}
                      onClick={event => { void runHandoff(record.taskDir, shouldArchiveOnClick(event, canArchive)) }}
                    >
                      {t('sidebarActionReadonlyContinue')}
                    </Button>
                  )}
                </div>
              )}
            </article>
          )
        })}
      </div>
    </div>
  )
}

export interface RegisterRecordsSidebarDeps {
  readonly locale: Pick<LocaleRuntime, 'bind'> & ActiveLocaleReader
  readonly slots: Context['slots']
  readonly sidebarRightTabs: Pick<Context['sidebarRightTabs'], 'register' | 'candidates'>
  readonly effect: Context['effect']
  readonly continueFromContext: ReturnType<typeof createContinueFromContextAction>
  readonly getDefaultContextDir: (workspaceId: string | undefined, sessionId: SessionId) => string
  readonly onEffectiveConfig?: (update: EffectiveConfigUpdate) => void
  readonly fetchImpl?: TransportFetch
}

/** Register the right-sidebar tab type, guide card, body, and live localized title. */
export function registerRecordsSidebar(deps: RegisterRecordsSidebarDeps): void {
  const t = deps.locale.bind(namespace)
  const definition: SidebarRightTabDefinition = {
    id: SIDEBAR_TAB_ID,
    kind: SIDEBAR_TAB_KIND,
    title: () => t('sidebarTabTitle'),
    guide: [{
      id: SIDEBAR_GUIDE_ID,
      order: SIDEBAR_GUIDE_ORDER,
      commandId: SIDEBAR_SHORTCUT_ID as ShortcutCommandId,
      title: () => t('sidebarTabTitle'),
      description: () => t('sidebarGuideDesc'),
      icon: ContextContinueIcon,
    }],
  }

  deps.effect(() => deps.sidebarRightTabs.register(definition), `${ENTRY_ID}: sidebar tab type`)

  const injected: SidebarTabInjected = {
    locale: deps.locale,
    sidebarRightTabs: deps.sidebarRightTabs,
    continueFromContext: deps.continueFromContext,
    getDefaultContextDir: deps.getDefaultContextDir,
    onEffectiveConfig: deps.onEffectiveConfig,
    fetchImpl: deps.fetchImpl,
  }

  deps.effect(() => deps.slots.inject('sidebar.right.pane.tab', () => deps.slots.register({
    name: 'sidebar.right.pane.tab',
    key: SIDEBAR_TAB_ID,
    locale: namespace,
    inject: () => injected,
  }, RecordsSidebarTab as never)), `${ENTRY_ID}: sidebar tab body`)

  deps.effect(() => deps.slots.inject('sidebar.right.pane.tab.title', () => deps.slots.register({
    name: 'sidebar.right.pane.tab.title',
    key: SIDEBAR_TAB_ID,
    locale: namespace,
  }, RecordsSidebarTitle as never)), `${ENTRY_ID}: sidebar tab title`)
}

/** Register the default-unbound toggle shortcut for the right-sidebar context records view. */
export function registerRecordsSidebarShortcut(deps: {
  readonly locale: Pick<LocaleRuntime, 'bind'>
  readonly shortcuts: Pick<Shortcuts, 'register'>
  readonly sidebarRight: Pick<Context['sidebarRight'], 'mounted' | 'active' | 'isExpanded' | 'toggleExpanded' | 'openTab'>
  readonly sessions: Pick<ISessions, 'subagentAddress'>
  readonly effect: Context['effect']
}): void {
  const t = deps.locale.bind(namespace)
  deps.effect(() => deps.shortcuts.register({
    id: SIDEBAR_SHORTCUT_ID as ShortcutCommandId,
    label: () => t('sidebarToggleShortcut'),
    aliases: ['context records', 'tasks', 'archive'],
    defaults: {},
    regions: ['page', 'editable', 'terminal'],
    modals: [],
    resolve: () => {
      const mounted = deps.sidebarRight.mounted.getSnapshot()
      if (mounted === undefined || deps.sessions.subagentAddress(mounted) !== undefined) {
        return { status: 'blocked', reason: t('sidebarUnavailable') }
      }
      return {
        status: 'handled',
        run: () => {
          const active = deps.sidebarRight.active()
          if (deps.sidebarRight.isExpanded() && active?.kind === SIDEBAR_TAB_KIND) {
            deps.sidebarRight.toggleExpanded()
          } else {
            deps.sidebarRight.openTab(SIDEBAR_TAB_KIND)
          }
        },
      }
    },
  }), `${ENTRY_ID}: sidebar shortcut`)
}
