/** On-demand record management UI, shared by workspaces and local root Sessions. */

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  Button,
  Checkbox,
  IconRefreshOutlineRegular,
  Input,
  Modal,
  SegmentedControl,
  Tag,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { Context } from '@deepseek-ai/cordis'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ChatConversationViewNode, ChatNode, ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { AtelierBodyProps } from '@miorin/dsh-atelier'
import type { SnapshotCache } from '@miorin/dsh-atelier/cache'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TransportFetch } from '@miorin/dsh-http-bridge/client'
import {
  extractAssistantMarkdown,
  extractContextTargets,
  matchContextTargets,
} from '@miorin/file-based-context-continuation/core'
import { recordsKey, type WorkspaceConfigClient } from './workspace-menu.js'
import type { createRecordsReading, Reading } from './reading.js'
import {
  isMatchedTarget,
  postContextRecordsRoute,
  sessionWorkingDirectory,
  shouldArchiveOnClick,
  type createContinueFromContextAction,
} from './continue.js'
import type { namespace } from './locales.js'

const RECORD_NAME_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*$/
const MENTION_TOKEN_RE = /(?:^|[\s([{"'])@(?:"([^"\n]+)"|([^\s,.;:!?)\]}"']+))/g

type TabScope = Reading['scope']
type ArchiveMode = 'default' | 'establish' | 'forcePlaceholder'

interface RecordRow {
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

export const recordsStyles = `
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
.dsh-fbcc-panel-refs > span,
.dsh-fbcc-preview pre {
  user-select: text;
  cursor: text;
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
.dsh-fbcc-panel[data-global] {
  width: min(100%, 880px);
  margin-inline: auto;
  padding: 16px clamp(12px, 3vw, 28px);
}
.dsh-fbcc-panel-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  font-size: 14px;
  font-weight: 500;
}
.dsh-fbcc-panel-heading button {
  color: inherit;
}
.dsh-fbcc-panel .dsh-fbcc-record-card[data-selected] {
  background: var(--dsw-alias-interactive-bg-hover);
}
.dsh-fbcc-preview.dsh-fbcc-preview {
  width: min(800px, 100%);
}
.dsh-fbcc-preview pre {
  max-height: 60vh;
  margin: 0;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 13px;
  line-height: 1.6;
  color: var(--dsw-alias-label-primary);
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

function isRecordRow(value: unknown): value is RecordRow {
  if (typeof value !== 'object' || value === null) return false
  const row = value as Partial<RecordRow>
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

export interface Listing {
  rootDir: string
  contextDir: string
  archiveRootDir: string
  records: readonly RecordRow[]
}

interface RecordsProps {
  view: AtelierBodyProps
  cache: SnapshotCache<Listing>
  reading: ReturnType<typeof createRecordsReading>
  config: WorkspaceConfigClient
  rememberSessionConfig(sessionId: SessionId, cwd: string | undefined, effective: unknown): void
  signal: AbortSignal
  doFetch: TransportFetch
  continueFromContext: ReturnType<typeof createContinueFromContextAction>
  t: PropsLocale<typeof namespace>['t']
  candidates: Context['sidebarRightTabs']['candidates']
}

type Target =
  | { kind: 'workspace'; workspaceId: WorkspaceId }
  | { kind: 'session'; sessionId: SessionId; canArchive: boolean; chat: ChatSnapshot; cwd?: string }

function Preview({ workspaceId, record, doFetch, signal, t, onClose }: Pick<RecordsProps, 'doFetch' | 'signal' | 't'> & {
  workspaceId: WorkspaceId
  record: RecordRow
  onClose(): void
}) {
  const [result, setResult] = useState<{ text: string; truncated: boolean } | 'error' | null>(null)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const lifetime = AbortSignal.any([signal, controller.signal])
    setResult(null)
    void postContextRecordsRoute(doFetch, { action: 'preview', workspaceId, task: record.taskDir }, lifetime, t('previewFailed'))
      .then(data => {
        if (!lifetime.aborted) setResult(data.ok === true && typeof data.text === 'string'
          ? { text: data.text, truncated: data.truncated === true } : 'error')
      }).catch(() => { if (!lifetime.aborted) setResult('error') })
    return () => controller.abort()
  }, [workspaceId, record.taskDir, retry, signal, doFetch, t])
  return (
    <Modal open onClose={onClose} title={record.title} closeLabel={t('dialogClose')} className="dsh-fbcc-preview">
      {result === null ? <p role="status">{t('sidebarLoading')}</p>
        : result === 'error' ? <div role="alert">{t('previewFailed')}
          <Button variant="ghost" size="sm" onClick={() => setRetry(n => n + 1)}>{t('retry')}</Button>
        </div> : <>
          {result.truncated && <p role="status">{t('previewTruncated')}</p>}
          <pre data-dsh-fbcc-preview="" tabIndex={0}>{result.text}</pre>
        </>}
    </Modal>
  )
}

/** Only this branch has Session hooks. A global workspace must work with an empty Session catalog. */
function SessionRecords(props: RecordsProps) {
  const { sessionId, useSession, useProjection, useSessions, useWorkspaces, useAccess, useChat } =
    props.view.slot as PropsRuntime<'sidebar.right.pane.tab'>
  const subagent = useSession(state => state.subagent)
  const host = useProjection('workingDirectoryHost')
  const chat = useChat(snapshot => snapshot)
  const archived = useWorkspaces(state => state.archivedSessionIds.includes(sessionId))
  const canArchive = useAccess('workspace/archiveSession') && !archived
  const cwd = useSessions(list => sessionWorkingDirectory(list, sessionId))
  if (subagent !== null || host != null) {
    return <div className="dsh-fbcc-panel" data-dsh-fbcc-panel="">
      <p className="dsh-fbcc-panel-empty">{props.t('sidebarUnavailable')}</p>
    </div>
  }
  const target: Target = { kind: 'session', sessionId, canArchive, chat, cwd }
  return props.view.workspace
    ? <WorkspaceRecords {...props} key={cwd} workspaceId={props.view.workspace.workspaceId as WorkspaceId} target={target} />
    : <StandaloneRecords {...props} key={cwd} target={target} />
}

function StandaloneRecords(props: RecordsProps & { target: Target }) {
  const { useAccess } = props.view.slot as PropsRuntime<'sidebar.right.pane.tab'>
  return <RecordsList {...props} canCreate={useAccess('session/create')} />
}

function WorkspaceRecords(props: RecordsProps & { workspaceId: WorkspaceId; target: Target }) {
  const { useWorkspaceAccess } = props.view.slot as PropsRuntime<'main'>
  const canCreate = useWorkspaceAccess(props.workspaceId, 'session/create')
  return <RecordsList {...props} canCreate={canCreate} />
}

export function Records(props: RecordsProps) {
  const { view } = props
  if (!view.visible) return null
  if (view.kind === 'session') return <SessionRecords key={view.scopeId} {...props} />
  const workspaceId = view.workspace.workspaceId as WorkspaceId
  return <WorkspaceRecords key={view.scopeId} {...props} workspaceId={workspaceId} target={{ kind: 'workspace', workspaceId }} />
}

function RecordsList({
  target, view, cache, config, reading, t, doFetch, signal, continueFromContext, candidates, canCreate, rememberSessionConfig,
}: RecordsProps & { target: Target; canCreate: boolean }) {
  const { scopeId, viewJump, activityAt, refresh: request, requestRefresh: refresh } = view
  const sessionId = target.kind === 'session' ? target.sessionId : undefined
  const cwd = target.kind === 'session' ? target.cwd : undefined
  const chat = target.kind === 'session' ? target.chat : undefined
  const canArchive = target.kind === 'session' && target.canArchive
  const workspaceId = view.workspace?.workspaceId
  const route = useMemo(() => sessionId === undefined ? { workspaceId } : { sessionId }, [sessionId, workspaceId])
  // A Session may have changed its working directory since joining the Workspace.
  const sharesRoot = target.kind === 'workspace' || (cwd !== undefined && cwd === view.workspace?.path)
  const key = useSyncExternalStore(config.subscribe,
    () => sharesRoot && workspaceId ? config.recordsKey(workspaceId) : JSON.stringify([scopeId, cwd]))
  const snapshot = useSyncExternalStore(cache.subscribe, () => cache.get(scopeId, key))
  const { loading, data: listing, error, invalidated } = snapshot
  const loadError = error === null ? null : error instanceof Error ? error.message : t('recordsLoadFailed')
  const loaded = listing !== undefined
  const records = listing?.records ?? []
  const lastRequest = useRef<number | undefined>(undefined)
  const read = useCallback((force: boolean) => cache.read(scopeId, key, async abort => {
    const data = await postContextRecordsRoute(doFetch, { action: 'list', ...route, scope: 'all', includeDeadbeef: true },
      abort, t('recordsLoadFailed'))
    const { rootDir, effective } = data
    if (data.ok !== true || !Array.isArray(data.records) || !data.records.every(isRecordRow)
      || typeof rootDir !== 'string' || !effective || typeof effective !== 'object'
      || !('contextDir' in effective) || typeof effective.contextDir !== 'string'
      || !('archiveRootDir' in effective) || typeof effective.archiveRootDir !== 'string') {
      throw new Error(typeof data.message === 'string' ? data.message : t('recordsLoadFailed'))
    }
    const { contextDir, archiveRootDir } = effective
    const actualKey = recordsKey(rootDir, { contextDir, archiveRootDir })
    if (sessionId && !sharesRoot) rememberSessionConfig(sessionId, cwd, effective)
    if (workspaceId && sharesRoot && actualKey !== config.recordsKey(workspaceId)) {
      void config.load(workspaceId, { fresh: true }).catch(() => undefined)
    }
    return { key: actualKey, data: { records: data.records, rootDir, contextDir, archiveRootDir } }
  }, { force, activityAt }), [cache, scopeId, key, doFetch, route, t, workspaceId, sharesRoot, config, activityAt,
    sessionId, cwd, rememberSessionConfig])

  useEffect(() => {
    const requested = request && lastRequest.current !== request.revision
    lastRequest.current = request?.revision
    void read(Boolean(requested && request.reason !== 'activity' && request.reason !== 'visible'))
  }, [read, request?.revision, request?.reason])
  useEffect(() => { if (invalidated) void read(false) }, [invalidated, read])

  const list = useRef<HTMLDivElement>(null)
  const segmentId = useId()
  const [state, setState] = useState<Reading>(() => reading.get(scopeId) ?? {
    scope: 'active', search: '', includeDeadbeef: false, selected: null, scroll: 0,
  })
  const { scope, search, selected, includeDeadbeef } = state
  const save = (patch: Partial<Reading>) => {
    const next = { ...state, scroll: list.current?.scrollTop ?? state.scroll, ...patch }
    reading.set(scopeId, next)
    setState(next)
  }
  const update = (patch: Partial<Reading>) => save({ ...patch, scroll: 0, selected: null })
  useLayoutEffect(() => {
    if (loaded && list.current) list.current.scrollTop = state.scroll
  }, [loaded, state.scroll, scope, search, includeDeadbeef])
  const [preview, setPreview] = useState<RecordRow | null>(null)
  const [isBusy, setBusy] = useState(false)
  const [pendingConfirm, setPendingConfirm] = useState<{ taskDir: string; mode: ArchiveMode } | null>(null)
  const [notice, setNotice] = useState<PanelNotice | null>(null)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const citedNames = useMemo(() => extractSessionCitedRecordNames(chat, listing?.contextDir ?? '', cwd ?? listing?.rootDir),
    [chat, listing?.contextDir, cwd, listing?.rootDir])
  const address = (path: string) => sessionId && listing ? fileAddressFor(sessionId, listing.rootDir, path) : ''
  const canOpenFile = (path: string) => Boolean(address(path)) && candidates(address(path)).length > 0
  const openFile = (path: string) => {
    if (view.kind === 'session' && canOpenFile(path)) view.info.tab.actions.openResource(address(path), { preferNewPane: true })
  }
  async function runHandoff(task: string, archiveSource: boolean) {
    const data = await postContextRecordsRoute(
      doFetch,
      { action: 'handoff', ...route, task, locale: view.locale },
      signal,
      t('recordsLoadFailed'),
    )
    if (!mountedRef.current) return
    if (data.ok !== true) {
      setNotice({
        tone: 'error',
        text: data.reason === 'not-found'
          ? t('recordNotFound', { task })
          : (typeof data.message === 'string' ? data.message : t('recordsLoadFailed')),
      })
      return
    }
    const targets = Array.isArray(data.targets) ? data.targets.filter(isMatchedTarget) : []
    if (targets.length === 0) {
      setNotice({ tone: 'error', text: t('recordEmptyTargets') })
      return
    }
    const ok = await continueFromContext({
      ...(target.kind === 'workspace'
        ? { workspaceId: target.workspaceId }
        : { sourceSessionId: target.sessionId, archiveSource, archiveFailedText: t('archiveFailed') }),
      targets,
      openingText: typeof data.openingText === 'string' ? data.openingText : '',
      continueFailedText: t('continueFailed'),
    })
    if (!ok) setNotice({ tone: 'error', text: t('continueFailed') })
  }

  type RecordAction =
    | { action: 'archive'; mode: ArchiveMode; dropScratch: boolean }
    | { action: 'restore'; continueAfter: boolean; archiveSource: boolean }
    | { action: 'handoff'; archiveSource: boolean }

  async function run(record: RecordRow, command: RecordAction) {
    if (isBusy) return
    setBusy(true)
    setPendingConfirm(null)
    try {
      if (command.action === 'handoff') {
        await runHandoff(record.taskDir, command.archiveSource)
        return
      }
      const body = command.action === 'restore'
        ? { action: 'restore', task: record.taskDir }
        : {
            action: 'archive', task: record.taskDir,
            ...(command.dropScratch ? { dropScratch: true } : {}),
            ...(command.mode === 'establish' ? { establish: true } : {}),
            ...(command.mode === 'forcePlaceholder' ? { forcePlaceholder: true } : {}),
          }
      const data = await postContextRecordsRoute(doFetch, { ...route, ...body }, signal, t('sidebarMutationFailed'))
      if (data.ok !== true) throw new Error(typeof data.message === 'string' ? data.message : t('sidebarMutationFailed'))
      // A write can finish after switching views. Invalidate the shared entry even if this card is gone.
      cache.invalidate(scopeId, key)
      if (!mountedRef.current) return
      const refs = parseExternalRefs(data.externalReferences)
      const name = typeof data.name === 'string' ? data.name : record.name
      setNotice({
        tone: refs.length > 0 ? 'warning' : 'info',
        text: t(command.action === 'archive' ? 'sidebarArchivedNotice' : 'sidebarRestoredNotice', { name }),
        refs,
      })
      if (command.action === 'restore' && command.continueAfter) {
        await runHandoff(typeof data.destination === 'string' ? data.destination : name, command.archiveSource)
      }
    } catch (error) {
      if (!mountedRef.current || signal.aborted) return
      setNotice({ tone: 'error', text: error instanceof Error ? error.message : t('sidebarMutationFailed') })
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  function requestArchive(record: RecordRow, mode: ArchiveMode) {
    if (record.scratchEntries > 0) setPendingConfirm({ taskDir: record.taskDir, mode })
    else void run(record, { action: 'archive', mode, dropScratch: false })
  }

  const activeRows = records.filter(row => row.state === 'active')
  const archivedRows = records.filter(row => (
    row.state === 'archived' && (includeDeadbeef || row.archiveBucket !== 'deadbeef')
  ))
  const needle = search.trim().toLowerCase()
  const matchesSearch = (row: RecordRow): boolean => {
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

  return (
    <div className="dsh-fbcc-panel" data-dsh-fbcc-panel="" data-global={target.kind === 'workspace' || undefined}>
      <div className="dsh-fbcc-panel-heading">
        {viewJump ? <Tooltip label={viewJump.title} side="bottom">
          <Button data-dsh-fbcc-jump="" variant="ghost" size="sm" onClick={viewJump.onJump} aria-label={viewJump.label}>
            {viewJump.direction === 'up-left' && '↖ '}{t('sidebarTabTitle')}{viewJump.direction === 'down-right' && ' ↘'}
          </Button>
        </Tooltip> : <span>{t('sidebarTabTitle')}</span>}
      </div>
      <div className="dsh-fbcc-panel-toolbar">
        <SegmentedControl<TabScope>
          id={segmentId}
          className="dsh-fbcc-panel-segment"
          label={t('sidebarSegmentLabel')}
          value={scope}
          onChange={next => { update({ scope: next }); setPendingConfirm(null) }}
          options={[
            { value: 'active', label: t('sidebarTabActive', { n: activeRows.length }) },
            { value: 'archived', label: t('sidebarTabArchived', { n: archivedRows.length }) },
          ]}
        />
        <Tooltip label={t('sidebarRefresh')} shortcutKeys={view.refreshShortcut?.keys} side="bottom">
          <Button
            variant="ghost"
            size="sm"
            className="dsh-fbcc-panel-refresh"
            aria-label={t('sidebarRefresh')}
            aria-keyshortcuts={view.refreshShortcut?.aria}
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
        onChange={event => update({ search: event.target.value })}
      />

      {scope === 'archived' && (
        <Checkbox
          className="dsh-fbcc-panel-deadbeef-toggle"
          checked={includeDeadbeef}
          onChange={value => update({ includeDeadbeef: value })}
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
                {notice.refs.map(ref => !canOpenFile(ref.file)
                  ? <span key={`${ref.file}:${ref.line}`}>{ref.file}:{ref.line}</span> : (
                  <button
                    key={`${ref.file}:${ref.line}`}
                    type="button"
                    className="dsh-fbcc-panel-ref-btn"
                    data-dsh-fbcc-ref-link=""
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
          <Button size="sm" variant="outline" onClick={refresh}>{t('retry')}</Button>
        </div>
      )}

      <div className="dsh-fbcc-panel-list" data-dsh-fbcc-list="" ref={list}
        onScroll={event => reading.set(scopeId, { ...state, scroll: event.currentTarget.scrollTop })}>
        {!loaded && loadError !== null ? null : !loaded ? (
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
          const confirm = pendingConfirm?.taskDir === record.taskDir ? pendingConfirm : null
          const readmeOpenable = record.readmePath !== undefined && (target.kind === 'workspace' || canOpenFile(record.readmePath))
          const isDeadbeef = record.state === 'archived' && record.archiveBucket === 'deadbeef'
          return (
            <article
              key={`${record.state}:${record.taskDir}`}
              className="dsh-fbcc-record-card"
              data-dsh-fbcc-record={record.name}
              data-selected={selected === record.taskDir || undefined}
              data-current={isCurrent ? 'true' : undefined}
            >
              <div className="dsh-fbcc-record-head">
                <button
                  type="button"
                  className="dsh-fbcc-record-title-btn"
                  data-dsh-fbcc-record-open=""
                  disabled={!readmeOpenable}
                  title={readmeOpenable ? t('sidebarOpenReadme', { file: record.readmePath! }) : undefined}
                  onClick={() => {
                    save({ selected: record.taskDir })
                    if (target.kind === 'workspace') setPreview(record)
                    else if (record.readmePath !== undefined) openFile(record.readmePath)
                  }}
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
                      onClick={() => { void run(record, { action: 'archive', mode: confirm.mode, dropScratch: true }) }}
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
                    disabled={isBusy || !canCreate}
                    onClick={event => { void run(record, { action: 'handoff', archiveSource: shouldArchiveOnClick(event, canArchive) }) }}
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
                    disabled={isBusy || !canCreate}
                    onClick={event => {
                      void run(record, {
                        action: 'restore', continueAfter: true,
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
                      void run(record, { action: 'restore', continueAfter: false, archiveSource: false })
                    }}
                  >
                    {t('sidebarActionRestore')}
                  </Button>
                  {!isDeadbeef && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="dsh-fbcc-action-btn"
                      disabled={isBusy || !canCreate}
                      onClick={event => { void run(record, { action: 'handoff', archiveSource: shouldArchiveOnClick(event, canArchive) }) }}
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
      {preview !== null && target.kind === 'workspace' && (
        <Preview key={preview.taskDir} workspaceId={target.workspaceId} record={preview}
          doFetch={doFetch} signal={signal} t={t} onClose={() => setPreview(null)} />
      )}
    </div>
  )
}
