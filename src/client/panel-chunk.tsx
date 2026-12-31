/** On-demand record management UI, shared by workspaces and local root Sessions. */

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react'
import {
  Button,
  Checkbox,
  IconArchiveOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconCloseOutlineRegular,
  IconCopyOutlineRegular,
  IconEllipsisOutlineRegular,
  IconRefreshOutlineRegular,
  IconRightUpOutlineRegular,
  IconUnarchiveOutlineRegular,
  IconWarningOutlineRegular,
  Input,
  MarkdownText,
  Menu,
  Modal,
  SegmentedControl,
  Tag,
  Tooltip,
  writeClipboard,
  type MarkdownLabels,
  type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { Context } from '@deepseek-ai/cordis'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ChatConversationViewNode, ChatNode, ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { AtelierBodyProps } from '@miorin/dsh-atelier'
import type { SnapshotCache } from '@miorin/dsh-atelier/cache'
import { BalancedText } from '@miorin/dsh-client-micro-ui/balanced-text'
import { scriptBalanceCss } from '@miorin/dsh-client-micro-ui/script-runs'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TransportFetch } from '@miorin/dsh-http-bridge/client'
import {
  DEFAULT_CONTEXT_DIR,
  exceedsActiveThreshold,
  extractAssistantMarkdown,
  extractContextTargets,
  matchContextTargets,
  parseRecordFilePath,
  parseRecordName,
} from '@miorin/file-based-context-continuation/core'
import type { RecordCounts, TaskRecordSummary as RecordRow } from '@miorin/file-based-context-continuation/node'
import { recordsKey, type WorkspaceConfigClient } from './workspace-menu.js'
import type { createRecordsReading, Reading } from './reading.js'
import {
  isMatchedTarget,
  postContextRecordsRoute,
  sessionWorkingDirectory,
  shouldArchiveOnClick,
  type InsertIntoSessionAction,
  type createContinueFromContextAction,
} from './continue.js'
import { ContextContinueIcon } from './icon.js'
import type { namespace } from './locales.js'
import { extractReadmeSummary } from './summary.js'
import type { FbccToastStore } from './toast.js'

const MENTION_TOKEN_RE = /(?:^|[\s([{"'])@(?:"([^"\n]+)"|([^\s,.;:!?)\]}"']+))/g
const PAGE_SIZE = 80

type TabScope = Reading['scope']

interface ExternalRefItem {
  readonly file: string
  readonly line: number
}

interface ExternalRefWarning {
  readonly name: string
  readonly refs: readonly ExternalRefItem[]
  readonly expanded: boolean
}

export const recordsStyles = `
${scriptBalanceCss('.dsh-fbcc-panel')}
.dsh-fbcc-panel {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
}
.dsh-fbcc-split {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  height: 100%;
}
.dsh-fbcc-master {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  padding: 10px 10px 12px;
  gap: 8px;
  box-sizing: border-box;
  overflow: hidden;
}
.dsh-fbcc-panel[data-global] .dsh-fbcc-master {
  width: min(100%, 820px);
  margin-inline: auto;
  padding: 14px clamp(12px, 3vw, 24px) 16px;
}
.dsh-fbcc-panel[data-global][data-has-reader] .dsh-fbcc-split {
  display: grid;
  grid-template-columns: minmax(280px, 360px) minmax(0, 1fr);
}
.dsh-fbcc-panel[data-global][data-has-reader] .dsh-fbcc-master {
  width: auto;
  margin-inline: 0;
  padding: 12px 10px 14px;
  border-inline-end: 0.5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-primary));
}
.dsh-fbcc-panel-toolbar {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.dsh-fbcc-panel .dsh-fbcc-panel-segment {
  flex: 1 1 auto;
  min-width: 0;
}
.dsh-fbcc-panel .dsh-fbcc-toolbar-btn {
  flex: none;
}
.dsh-fbcc-jump-glyph[data-direction='up-left'] {
  display: inline-block;
  transform: scaleX(-1);
}
.dsh-fbcc-jump-glyph[data-direction='down-right'] {
  display: inline-block;
  transform: scaleY(-1);
}
.dsh-fbcc-panel .dsh-fbcc-panel-search {
  box-sizing: border-box;
  width: 100%;
}
.dsh-fbcc-panel .dsh-fbcc-panel-deadbeef-toggle {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-fbcc-notice {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 7px 9px;
  border-radius: var(--dsw-radius-sm, 8px);
  border: 0.5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-primary));
  background: var(--dsw-alias-bg-layer-2);
  font-size: 12px;
  line-height: 17px;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
.dsh-fbcc-notice[data-tone='warning'] {
  border-color: var(--dsw-alias-state-warning-primary);
}
.dsh-fbcc-notice[data-tone='error'] {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.dsh-fbcc-notice-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.dsh-fbcc-notice-icon {
  flex: none;
  color: var(--dsw-alias-state-warning-primary);
}
.dsh-fbcc-notice-text {
  flex: 1 1 auto;
  min-width: 0;
}
.dsh-fbcc-notice-controls {
  display: inline-flex;
  align-items: center;
  flex: none;
  gap: 2px;
}
.dsh-fbcc-panel-refs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.dsh-fbcc-panel-ref-btn {
  padding: 1px 6px;
  border-radius: var(--dsw-radius-xs, 4px);
  border: 0.5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-primary));
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
.dsh-fbcc-panel-ref-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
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
  gap: 1px;
  padding-inline-end: 2px;
}
.dsh-fbcc-panel-empty {
  margin: 20px 8px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  text-align: center;
}
.dsh-fbcc-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  min-width: 0;
  padding: 7px 8px 7px 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  transition: background-color 120ms ease;
}
.dsh-fbcc-row[data-current='true']::before {
  position: absolute;
  inset-inline-start: 0;
  top: 7px;
  bottom: 7px;
  width: 2px;
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsw-alias-state-business-primary);
  content: '';
  pointer-events: none;
}
.dsh-fbcc-row[data-selected] {
  background: var(--dsw-alias-interactive-bg-hover);
}
@media (hover: hover) {
  .dsh-fbcc-row:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
.dsh-fbcc-row-body {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  gap: 3px;
}
.dsh-fbcc-row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}
.dsh-fbcc-row-main {
  position: static;
  flex: 1 1 auto;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  text-align: start;
  cursor: pointer;
  overflow: hidden;
}
.dsh-fbcc-row-main::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
}
.dsh-fbcc-row-main:focus-visible {
  outline: none;
}
.dsh-fbcc-row-main:focus-visible::after {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}
.dsh-fbcc-row-dot {
  flex: none;
  width: 6px;
  height: 6px;
  margin-top: 7px;
  border-radius: 50%;
  corner-shape: round;
  background: var(--dsw-alias-state-business-primary);
}
.dsh-fbcc-row-dot[data-kind='active'] {
  background: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  opacity: 0.5;
}
.dsh-fbcc-row-dot[data-kind='placeholder'] {
  background: transparent;
  border: 1px solid var(--dsw-alias-label-secondary);
  box-sizing: border-box;
}
.dsh-fbcc-row-dot[data-kind='archived'] {
  background: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  opacity: 0.35;
}
.dsh-fbcc-row-dot[data-kind='deadbeef'] {
  background: transparent;
  border: 1px dashed var(--dsw-alias-state-warning-primary);
  box-sizing: border-box;
}
.dsh-fbcc-row-title {
  display: block;
  font-size: 13px;
  line-height: 18px;
  font-weight: 400;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-fbcc-row[data-current='true'] .dsh-fbcc-row-title,
.dsh-fbcc-row[data-selected] .dsh-fbcc-row-title {
  font-weight: 500;
}
.dsh-fbcc-row-tail {
  display: inline-flex;
  align-items: center;
  flex: none;
  gap: 4px;
}
.dsh-fbcc-row-date {
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.dsh-fbcc-jump-readme-btn {
  position: relative;
  z-index: 1;
}
.dsh-fbcc-row-under {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.dsh-fbcc-row-actions {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  flex: none;
  gap: 1px;
  margin-inline-start: -3px;
}
.dsh-fbcc-row-sub {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 11.5px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
@media (pointer: coarse) {
  .dsh-fbcc-panel .dsh-fbcc-panel-search input {
    font-size: 16px;
  }
}
.dsh-fbcc-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.dsh-fbcc-icon-btn:disabled {
  opacity: 0.4;
  cursor: default;
}
.dsh-fbcc-icon-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -1px;
}
@media (hover: hover) {
  .dsh-fbcc-icon-btn:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-active);
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-fbcc-summary-modal.dsh-fbcc-summary-modal {
  width: min(560px, 100%);
}
.dsh-fbcc-summary-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.dsh-fbcc-summary-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.dsh-fbcc-summary-date {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.dsh-fbcc-summary-excerpt {
  max-height: min(240px, 38vh);
  overflow-y: auto;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-sm, 8px);
  border: 0.5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-primary));
  background: var(--dsw-alias-bg-layer-2);
  font-size: 13px;
  line-height: 1.55;
  color: var(--dsw-alias-label-primary);
  user-select: text;
  overflow-wrap: anywhere;
}
.dsh-fbcc-summary-excerpt pre {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 12.5px;
  line-height: 1.5;
}
.dsh-fbcc-summary-empty {
  margin: 0;
  font-size: 12.5px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.dsh-fbcc-summary-files {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.dsh-fbcc-summary-section-label {
  font-size: 11.5px;
  line-height: 16px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.dsh-fbcc-summary-file-list {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  min-width: 0;
}
.dsh-fbcc-summary-file-static {
  padding: 2px 8px;
  border-radius: var(--dsw-radius-sm, 8px);
  border: 0.5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-primary));
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  line-height: 16px;
}
.dsh-fbcc-summary-more {
  font-size: 11.5px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.dsh-fbcc-summary-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  width: 100%;
}
.dsh-fbcc-summary-footer-group {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.dsh-fbcc-show-more {
  display: flex;
  justify-content: center;
  padding: 8px 0 4px;
}
.dsh-fbcc-detail {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--dsw-alias-bg-base);
  overflow: hidden;
}
.dsh-fbcc-reader-head {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px 10px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-primary));
  min-width: 0;
}
.dsh-fbcc-reader-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}
.dsh-fbcc-reader-heading {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}
.dsh-fbcc-reader-heading .dsh-fbcc-reader-back {
  display: none;
  flex: none;
}
.dsh-fbcc-reader-titles {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.dsh-fbcc-reader-title {
  margin: 0;
  font-size: 16px;
  line-height: 22px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.dsh-fbcc-reader-path {
  font-size: 11.5px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.dsh-fbcc-reader-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  flex: none;
}
.dsh-fbcc-reader-files {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}
.dsh-fbcc-file-chip {
  padding: 2px 8px;
  border-radius: var(--dsw-radius-sm, 8px);
  border: 0.5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-primary));
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  line-height: 16px;
  cursor: pointer;
}
.dsh-fbcc-file-chip[aria-pressed='true'] {
  border-color: var(--dsw-alias-state-business-primary);
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}
.dsh-fbcc-file-chip:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
@media (hover: hover) {
  .dsh-fbcc-file-chip:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}
.dsh-fbcc-reader-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 18px 24px;
  user-select: text;
}
.dsh-fbcc-reader-body pre {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 13px;
  line-height: 1.6;
  color: var(--dsw-alias-label-primary);
}
.dsh-fbcc-reader-error {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 13px;
  color: var(--dsw-alias-state-error-primary);
}
.dsh-fbcc-reader-status {
  margin: 0 0 10px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
@container (max-width: 720px) {
  .dsh-fbcc-panel[data-global][data-has-reader] .dsh-fbcc-split {
    display: flex;
    flex-direction: column;
  }
  .dsh-fbcc-panel[data-global][data-has-reader] .dsh-fbcc-master {
    display: none;
  }
  .dsh-fbcc-panel[data-global][data-has-reader] .dsh-fbcc-detail {
    flex: 1 1 auto;
    height: 100%;
  }
  .dsh-fbcc-panel[data-global][data-has-reader] .dsh-fbcc-reader-back {
    display: inline-flex;
  }
}
@media (prefers-reduced-motion: reduce) {
  .dsh-fbcc-row {
    transition: none;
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

function formatRecordMention(rootDir: string, taskDir: string): string {
  const base = rootDir.replace(/[/\\]+$/, '')
  const sep = isWindowsStylePath(rootDir) && rootDir.includes('\\') ? '\\' : '/'
  const rel = taskDir.replace(/^(?:\.?[/\\])+/, '').replace(/[/\\]+$/, '')
  const full = `${base}${sep}${rel}${sep}`
  return /[\s"'`]/u.test(full) ? `@"${full.replaceAll('"', '\\"')}"` : `@${full}`
}

function stripDatePrefix(name: string): string {
  return parseRecordName(name)?.slug ?? name
}

function fullDate(name: string): string {
  return parseRecordName(name)?.date ?? ''
}

function shortDate(name: string, currentYear: string): string {
  const date = fullDate(name)
  return date.startsWith(`${currentYear}-`) ? date.slice(5) : date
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

const nodeCitedCache = new WeakMap<object, Map<string, readonly string[]>>()

function extractNodeCitedNames(
  node: ChatConversationViewNode,
  contextDir: string,
  cwd: string | undefined,
): readonly string[] {
  const data = node.data
  const cacheKey = `${contextDir}\0${cwd ?? ''}`
  if (data !== null && typeof data === 'object') {
    const perNode = nodeCitedCache.get(data)
    const hit = perNode?.get(cacheKey)
    if (hit !== undefined) return hit
  }
  const names = new Set<string>()
  const addTargets = (targets: readonly { readonly subpath: string }[]) => {
    for (const target of targets) {
      const lead = target.subpath.split('/', 1)[0]
      if (lead !== undefined && parseRecordName(lead) !== undefined) names.add(lead)
    }
  }
  if (isAssistantStepNode(node)) {
    const markdown = extractAssistantMarkdown(node.data.blocks)
    if (markdown !== '') {
      addTargets(extractContextTargets({ markdown, contextDir, cwd, scope: 'all' }))
    }
  } else {
    const userText = extractUserTextFromNode(node)
    if (userText !== '') {
      const mentionPaths = extractMentionPaths(userText)
      if (mentionPaths.length > 0) {
        addTargets(matchContextTargets({ targetPaths: mentionPaths, contextDir, cwd }))
      }
      addTargets(extractContextTargets({ markdown: userText, contextDir, cwd, scope: 'all' }))
    }
  }
  const result = [...names]
  if (data !== null && typeof data === 'object') {
    let perNode = nodeCitedCache.get(data)
    if (perNode === undefined) {
      perNode = new Map()
      nodeCitedCache.set(data, perNode)
    }
    perNode.set(cacheKey, result)
  }
  return result
}

function extractSessionCitedKey(
  chat: ChatSnapshot | undefined,
  contextDir: string,
  cwd: string | undefined,
): string {
  if (chat === undefined) return ''
  const names = new Set<string>()
  for (const node of chat.nodes.values()) {
    for (const name of extractNodeCitedNames(node, contextDir, cwd)) names.add(name)
  }
  return names.size === 0 ? '' : [...names].sort().join('\n')
}

/** Collect active dated record names (`YYYY-MM-DD-<slug>`) cited in assistant links or user `@` mentions. */
export function extractSessionCitedRecordNames(
  chat: ChatSnapshot | undefined,
  contextDir: string,
  cwd: string | undefined,
): ReadonlySet<string> {
  const key = extractSessionCitedKey(chat, contextDir, cwd)
  return key === '' ? new Set() : new Set(key.split('\n'))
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

function isRecordCounts(value: unknown): value is RecordCounts {
  if (typeof value !== 'object' || value === null) return false
  const counts = value as Partial<RecordCounts>
  return typeof counts.active === 'number'
    && typeof counts.archivedFormal === 'number'
    && typeof counts.archivedDeadbeef === 'number'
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

function deriveCountsFromRecords(records: readonly RecordRow[]): RecordCounts {
  let active = 0
  let archivedFormal = 0
  let archivedDeadbeef = 0
  for (const row of records) {
    if (row.state === 'active') active += 1
    else if (row.archiveBucket === 'deadbeef') archivedDeadbeef += 1
    else archivedFormal += 1
  }
  return { active, archivedFormal, archivedDeadbeef }
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof writeClipboard === 'function') {
      return await writeClipboard(text)
    }
    if (typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    return false
  }
  return false
}

export interface Listing {
  rootDir: string
  contextDir: string
  archiveRootDir: string
  enabled: boolean
  inherited: boolean
  counts: RecordCounts
  active?: readonly RecordRow[]
  archived?: readonly RecordRow[]
}

interface RecordsProps {
  view: AtelierBodyProps
  cache: SnapshotCache<Listing>
  reading: ReturnType<typeof createRecordsReading>
  config: WorkspaceConfigClient
  toast: FbccToastStore
  rememberSessionConfig(sessionId: SessionId, cwd: string | undefined, contextPath: unknown): void
  getSessionContextDir?: (sessionId: SessionId) => string
  ensureSessionConfig?: (sessionId: SessionId) => void
  getActiveWarningThreshold: () => number
  subscribeConfig: (listener: () => void) => () => void
  signal: AbortSignal
  doFetch: TransportFetch
  continueFromContext: ReturnType<typeof createContinueFromContextAction>
  insertIntoSession: InsertIntoSessionAction
  t: PropsLocale<typeof namespace>['t']
  candidates: Context['sidebarRightTabs']['candidates']
}

type Target =
  | { kind: 'workspace'; workspaceId: WorkspaceId }
  | { kind: 'session'; sessionId: SessionId; canArchive: boolean; citedKey: string; cwd?: string }

type RecordAction =
  | { action: 'archive'; mode: 'default' | 'establish'; dropScratch: boolean }
  | { action: 'request-discard' }
  | { action: 'establish' }
  | { action: 'restore'; continueAfter: boolean; establish: boolean; archiveSource: boolean }
  | { action: 'handoff'; archiveSource: boolean }
  | { action: 'insert' }
  | { action: 'copy-ref' }

type RouteScope = { readonly workspaceId: WorkspaceId } | { readonly sessionId: SessionId }

function useMarkdownLabels(t: PropsLocale<typeof namespace>['t']): MarkdownLabels {
  return useMemo<MarkdownLabels>(() => ({
    code: {
      copyLabel: t('sidebarCodeCopy'),
      copiedLabel: t('sidebarCodeCopied'),
      toolbarLabels: {
        codeLabel: t('sidebarCodeBlock'),
        wrapLabel: t('sidebarCodeWrap'),
        unwrapLabel: t('sidebarCodeUnwrap'),
      },
    },
    footnotes: t('sidebarFootnotes'),
  }), [t])
}

function useRecordPreview(
  route: RouteScope,
  taskDir: string,
  file: string,
  doFetch: TransportFetch,
  signal: AbortSignal,
  t: PropsLocale<typeof namespace>['t'],
  enabled: boolean,
): { readonly result: { readonly text: string; readonly truncated: boolean } | 'error' | null; readonly retry: () => void } {
  const [result, setResult] = useState<{ text: string; truncated: boolean } | 'error' | null>(null)
  const [attempt, setAttempt] = useState(0)
  const workspaceId = 'workspaceId' in route ? route.workspaceId : undefined
  const sessionId = 'sessionId' in route ? route.sessionId : undefined

  useEffect(() => {
    if (!enabled) {
      setResult(null)
      return
    }
    const controller = new AbortController()
    const lifetime = AbortSignal.any([signal, controller.signal])
    setResult(null)
    const scope = sessionId !== undefined ? { sessionId } : { workspaceId }
    const body = file === 'README.md'
      ? { action: 'preview', ...scope, task: taskDir }
      : { action: 'preview', ...scope, task: taskDir, file }
    void postContextRecordsRoute(doFetch, body, lifetime, t('previewFailed'))
      .then(data => {
        if (!lifetime.aborted) {
          setResult(data.ok === true && typeof data.text === 'string'
            ? { text: data.text, truncated: data.truncated === true }
            : 'error')
        }
      })
      .catch(() => {
        if (!lifetime.aborted) setResult('error')
      })
    return () => controller.abort()
  }, [workspaceId, sessionId, taskDir, file, attempt, signal, doFetch, t, enabled])

  const retry = useCallback(() => setAttempt(n => n + 1), [])
  return { result, retry }
}

function RecordSummaryModal({
  route,
  record,
  isCurrent,
  isSession,
  canCreate,
  canArchive,
  isBusy,
  doFetch,
  signal,
  t,
  canOpenDocument,
  onOpenDocument,
  onClose,
  onAction,
}: {
  route: RouteScope
  record: RecordRow
  isCurrent: boolean
  isSession: boolean
  canCreate: boolean
  canArchive: boolean
  isBusy: boolean
  doFetch: TransportFetch
  signal: AbortSignal
  t: PropsLocale<typeof namespace>['t']
  canOpenDocument(record: RecordRow, file: string): boolean
  onOpenDocument(record: RecordRow, file: string): void
  onClose(): void
  onAction(command: RecordAction): void
}) {
  const [archiveMenuOpen, setArchiveMenuOpen] = useState(false)
  const mdLabels = useMarkdownLabels(t)
  const hasReadme = record.readmePath !== undefined
  const { result, retry } = useRecordPreview(route, record.taskDir, 'README.md', doFetch, signal, t, hasReadme)
  const summary = useMemo(
    () => (result !== null && result !== 'error' ? extractReadmeSummary(result.text) : null),
    [result],
  )
  const archiveMenuItems = useMemo<readonly MenuEntry[]>(() => (
    record.state === 'active' ? buildArchiveMenuItems(record, t) : []
  ), [record, t])

  const isDeadbeef = record.state === 'archived' && record.archiveBucket === 'deadbeef'
  const needsArchiveMenu = record.state === 'active' && (record.hasPlaceholder || record.scratchEntries > 0)
  const readmeOpenable = hasReadme && canOpenDocument(record, 'README.md')
  const continueEnabled = !isDeadbeef && !isBusy && canCreate
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform)
  const date = fullDate(record.name)

  const lifecycleBadge = isDeadbeef
    ? { tone: 'warning' as const, label: t('sidebarDeadbeefTag') }
    : record.state === 'archived'
      ? { tone: 'neutral' as const, label: t('recordStateArchived') }
      : record.hasPlaceholder
        ? { tone: 'warning' as const, label: t('recordPlaceholderTag') }
        : { tone: 'success' as const, label: t('recordStateActive') }
  const omittedFiles = record.omittedFiles ?? 0
  const showFiles = record.files.length > 0 || omittedFiles > 0

  return (
    <Modal
      open
      onClose={onClose}
      title={record.title}
      description={record.taskDir}
      closeLabel={t('dialogClose')}
      className="dsh-fbcc-summary-modal"
      footer={(
        <div className="dsh-fbcc-summary-footer">
          <div className="dsh-fbcc-summary-footer-group">
            <Button
              variant="ghost"
              size="sm"
              icon={<IconCopyOutlineRegular size={14} />}
              onClick={() => onAction({ action: 'copy-ref' })}
            >
              {t('sidebarActionCopyRef')}
            </Button>
            {isSession && !isDeadbeef && (
              <Button
                variant="ghost"
                size="sm"
                disabled={isBusy}
                onClick={() => {
                  onClose()
                  onAction({ action: 'insert' })
                }}
              >
                {t('sidebarActionInsert')}
              </Button>
            )}
          </div>
          <div className="dsh-fbcc-summary-footer-group">
            {record.state === 'active' ? (
              needsArchiveMenu && typeof Menu === 'function' ? (
                <Menu
                  open={archiveMenuOpen}
                  portal
                  align="end"
                  items={archiveMenuItems}
                  onClose={() => setArchiveMenuOpen(false)}
                  onSelect={(id) => {
                    setArchiveMenuOpen(false)
                    const cmd = parseArchiveMenuSelection(id, record)
                    if (cmd) onAction(cmd)
                  }}
                  anchor={(
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={isBusy}
                      aria-haspopup="menu"
                      aria-expanded={archiveMenuOpen}
                      icon={<IconArchiveOutlineRegular size={14} />}
                      onClick={() => setArchiveMenuOpen(open => !open)}
                    >
                      {t('sidebarActionArchive')}
                    </Button>
                  )}
                />
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isBusy}
                  icon={<IconArchiveOutlineRegular size={14} />}
                  onClick={() => onAction({ action: 'archive', mode: 'default', dropScratch: false })}
                >
                  {t('sidebarActionArchive')}
                </Button>
              )
            ) : (
              <Button
                variant="outline"
                size="sm"
                disabled={isBusy}
                icon={<IconUnarchiveOutlineRegular size={14} />}
                onClick={() => onAction({ action: 'restore', continueAfter: false, establish: false, archiveSource: false })}
              >
                {t('sidebarActionRestore')}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              data-dsh-fbcc-summary-open-readme=""
              data-modal-autofocus={!continueEnabled && readmeOpenable ? '' : undefined}
              disabled={!readmeOpenable}
              icon={<IconRightUpOutlineRegular size={14} />}
              onClick={() => {
                onClose()
                onOpenDocument(record, 'README.md')
              }}
            >
              {t('sidebarOpenReadme', { file: 'README.md' })}
            </Button>
            {!isDeadbeef && (
              <Button
                variant="primary"
                size="sm"
                data-modal-autofocus={continueEnabled ? '' : undefined}
                disabled={isBusy || !canCreate}
                title={canArchive ? t('archiveHint', { key: isMac ? '⌥' : 'Alt' }) : undefined}
                icon={<ContextContinueIcon size={14} />}
                onClick={event => onAction({ action: 'handoff', archiveSource: shouldArchiveOnClick(event, canArchive) })}
              >
                {record.state === 'active' ? t('sidebarActionContinue') : t('sidebarActionReadonlyContinue')}
              </Button>
            )}
          </div>
        </div>
      )}
    >
      <div className="dsh-fbcc-summary-body" data-dsh-fbcc-summary-modal="">
        <div className="dsh-fbcc-summary-meta">
          <Tag tone={lifecycleBadge.tone}>{lifecycleBadge.label}</Tag>
          {isCurrent && <Tag tone="info">{t('sidebarCurrentSessionTag')}</Tag>}
          {record.scratchEntries > 0 && <Tag tone="warning">{t('sidebarScratchTag', { n: record.scratchEntries })}</Tag>}
          {date !== '' && <span className="dsh-fbcc-summary-date">{date}</span>}
        </div>

        <div className="dsh-fbcc-summary-excerpt" data-dsh-fbcc-summary-excerpt="">
          {!hasReadme ? (
            <p className="dsh-fbcc-summary-empty">{t('summaryNoContent')}</p>
          ) : result === null ? (
            <p className="dsh-fbcc-summary-empty" role="status">{t('sidebarLoading')}</p>
          ) : result === 'error' ? (
            <div className="dsh-fbcc-reader-error" role="alert">
              <span>{t('previewFailed')}</span>
              <Button variant="outline" size="sm" onClick={retry}>{t('retry')}</Button>
            </div>
          ) : summary === null || summary.excerpt === '' ? (
            <p className="dsh-fbcc-summary-empty">{t('summaryNoContent')}</p>
          ) : typeof MarkdownText === 'function' ? (
            <MarkdownText text={summary.excerpt} labels={mdLabels} omitHtml />
          ) : (
            <pre tabIndex={0}>{summary.excerpt}</pre>
          )}
        </div>

        {showFiles && (
          <div className="dsh-fbcc-summary-files">
            <span className="dsh-fbcc-summary-section-label">{t('summarySectionFiles')}</span>
            <div className="dsh-fbcc-summary-file-list">
              {record.files.map(file => (
                canOpenDocument(record, file) ? (
                  <button
                    key={file}
                    type="button"
                    className="dsh-fbcc-file-chip"
                    data-dsh-fbcc-summary-file={file}
                    onClick={() => {
                      onClose()
                      onOpenDocument(record, file)
                    }}
                  >
                    {file}
                  </button>
                ) : (
                  <span key={file} className="dsh-fbcc-summary-file-static">{file}</span>
                )
              ))}
              {omittedFiles > 0 && (
                <span className="dsh-fbcc-summary-more">{t('summaryMoreFiles', { n: omittedFiles })}</span>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}

function ReaderPane({
  workspaceId,
  record,
  initialFile,
  canCreate,
  isBusy,
  doFetch,
  signal,
  t,
  onClose,
  onAction,
}: {
  workspaceId: WorkspaceId
  record: RecordRow
  initialFile?: string
  canCreate: boolean
  isBusy: boolean
  doFetch: TransportFetch
  signal: AbortSignal
  t: PropsLocale<typeof namespace>['t']
  onClose(): void
  onAction(command: RecordAction): void
}) {
  const files = useMemo(() => {
    const filtered = record.files.filter(file => parseRecordFilePath(file) !== undefined)
    if (record.readmePath !== undefined && !filtered.includes('README.md')) {
      return ['README.md', ...filtered]
    }
    return filtered.length > 0 ? filtered : ['README.md']
  }, [record.files, record.readmePath])

  const [selectedFile, setSelectedFile] = useState<string>(initialFile ?? files[0] ?? 'README.md')
  const [archiveMenuOpen, setArchiveMenuOpen] = useState(false)
  useEffect(() => {
    if (initialFile !== undefined) setSelectedFile(initialFile)
  }, [initialFile])
  const activeFile = files.includes(selectedFile) ? selectedFile : (files[0] ?? 'README.md')

  const route = useMemo<RouteScope>(() => ({ workspaceId }), [workspaceId])
  const { result, retry } = useRecordPreview(route, record.taskDir, activeFile, doFetch, signal, t, true)
  const mdLabels = useMarkdownLabels(t)

  const archiveMenuItems = useMemo<readonly MenuEntry[]>(() => {
    if (record.state !== 'active') return []
    return buildArchiveMenuItems(record, t)
  }, [record, t])

  const isDeadbeef = record.state === 'archived' && record.archiveBucket === 'deadbeef'
  const needsArchiveMenu = record.state === 'active' && (record.hasPlaceholder || record.scratchEntries > 0)

  return (
    <section
      className="dsh-fbcc-detail"
      data-dsh-fbcc-reader=""
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <header className="dsh-fbcc-reader-head">
        <div className="dsh-fbcc-reader-top">
          <div className="dsh-fbcc-reader-heading">
            <Button
              variant="ghost"
              size="sm"
              className="dsh-fbcc-reader-back"
              aria-label={t('sidebarBack')}
              icon={<IconChevronLeftOutlineRegular size={16} />}
              onClick={onClose}
            />
            <div className="dsh-fbcc-reader-titles">
              <h2 className="dsh-fbcc-reader-title"><BalancedText text={record.title} /></h2>
              <span className="dsh-fbcc-reader-path">{record.taskDir}</span>
            </div>
          </div>
          <div className="dsh-fbcc-reader-actions">
            {record.state === 'active' ? (
              <>
                <Tooltip label={t('sidebarActionContinue')} side="bottom">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={isBusy || !canCreate}
                    icon={<ContextContinueIcon size={14} />}
                    onClick={() => onAction({ action: 'handoff', archiveSource: false })}
                  >
                    {t('sidebarActionContinue')}
                  </Button>
                </Tooltip>
                {needsArchiveMenu && typeof Menu === 'function' ? (
                  <Menu
                    open={archiveMenuOpen}
                    portal
                    align="end"
                    items={archiveMenuItems}
                    onClose={() => setArchiveMenuOpen(false)}
                    onSelect={(id) => {
                      setArchiveMenuOpen(false)
                      const cmd = parseArchiveMenuSelection(id, record)
                      if (cmd) onAction(cmd)
                    }}
                    anchor={(
                      <Tooltip label={t('sidebarActionArchive')} side="bottom">
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={isBusy}
                          aria-label={t('sidebarActionArchive')}
                          aria-haspopup="menu"
                          aria-expanded={archiveMenuOpen}
                          icon={<IconArchiveOutlineRegular size={15} />}
                          onClick={() => setArchiveMenuOpen(open => !open)}
                        />
                      </Tooltip>
                    )}
                  />
                ) : (
                  <Tooltip label={t('sidebarActionArchive')} side="bottom">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={isBusy}
                      aria-label={t('sidebarActionArchive')}
                      icon={<IconArchiveOutlineRegular size={15} />}
                      onClick={() => onAction({ action: 'archive', mode: 'default', dropScratch: false })}
                    />
                  </Tooltip>
                )}
              </>
            ) : (
              <>
                {!isDeadbeef && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={isBusy || !canCreate}
                    icon={<ContextContinueIcon size={14} />}
                    onClick={() => onAction({ action: 'handoff', archiveSource: false })}
                  >
                    {t('sidebarActionReadonlyContinue')}
                  </Button>
                )}
                <Tooltip label={t('sidebarActionRestore')} side="bottom">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={isBusy}
                    aria-label={t('sidebarActionRestore')}
                    icon={<IconUnarchiveOutlineRegular size={15} />}
                    onClick={() => onAction({ action: 'restore', continueAfter: false, establish: false, archiveSource: false })}
                  />
                </Tooltip>
              </>
            )}
            <Tooltip label={t('sidebarActionCopyRef')} side="bottom">
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('sidebarActionCopyRef')}
                icon={<IconCopyOutlineRegular size={15} />}
                onClick={() => onAction({ action: 'copy-ref' })}
              />
            </Tooltip>
            <Tooltip label={t('dialogClose')} side="bottom">
              <Button
                variant="ghost"
                size="sm"
                aria-label={t('dialogClose')}
                icon={<IconCloseOutlineRegular size={15} />}
                onClick={onClose}
              />
            </Tooltip>
          </div>
        </div>
        {files.length > 1 && (
          <div className="dsh-fbcc-reader-files" role="group">
            {files.map(file => (
              <button
                key={file}
                type="button"
                className="dsh-fbcc-file-chip"
                data-dsh-fbcc-file-tab={file}
                aria-pressed={file === activeFile}
                onClick={() => setSelectedFile(file)}
              >
                {file}
              </button>
            ))}
          </div>
        )}
      </header>
      <div className="dsh-fbcc-reader-body">
        {result === null ? (
          <p className="dsh-fbcc-reader-status" role="status">{t('sidebarLoading')}</p>
        ) : result === 'error' ? (
          <div className="dsh-fbcc-reader-error" role="alert">
            <span>{t('previewFailed')}</span>
            <Button variant="outline" size="sm" onClick={retry}>{t('retry')}</Button>
          </div>
        ) : (
          <>
            {result.truncated && <p className="dsh-fbcc-reader-status" role="status">{t('previewTruncated')}</p>}
            <div data-dsh-fbcc-preview="">
              {typeof MarkdownText === 'function'
                ? <MarkdownText text={result.text} labels={mdLabels} omitHtml />
                : <pre tabIndex={0}>{result.text}</pre>}
            </div>
          </>
        )}
      </div>
    </section>
  )
}

function buildArchiveMenuItems(record: RecordRow, t: PropsLocale<typeof namespace>['t']): MenuEntry[] {
  const drop = record.scratchEntries > 0
  if (record.hasPlaceholder) {
    return [
      {
        id: 'archive-establish',
        label: drop
          ? t('sidebarPromoteArchiveDropScratch', { n: record.scratchEntries })
          : t('sidebarActionPromoteArchive'),
      },
      {
        id: 'archive-discard',
        danger: true,
        label: drop
          ? t('sidebarDiscardDropScratch', { n: record.scratchEntries })
          : t('sidebarActionDiscardPlaceholder'),
      },
    ]
  }
  return [
    {
      id: 'archive-default',
      label: drop
        ? t('sidebarArchiveDropScratch', { n: record.scratchEntries })
        : t('sidebarActionArchive'),
    },
  ]
}

function parseArchiveMenuSelection(id: string, record: RecordRow): RecordAction | undefined {
  const dropScratch = record.scratchEntries > 0
  switch (id) {
    case 'archive-default':
      return { action: 'archive', mode: 'default', dropScratch }
    case 'archive-establish':
      return { action: 'archive', mode: 'establish', dropScratch }
    case 'archive-discard':
      return { action: 'request-discard' }
    default:
      return undefined
  }
}

function RecordRowItem({
  record,
  isCurrent,
  isSelected,
  isSession,
  canCreate,
  canArchive,
  isBusy,
  readmeOpenable,
  currentYear,
  t,
  onOpenSummary,
  onOpenReadme,
  onAction,
  onRowKeyDown,
}: {
  record: RecordRow
  isCurrent: boolean
  isSelected: boolean
  isSession: boolean
  canCreate: boolean
  canArchive: boolean
  isBusy: boolean
  readmeOpenable: boolean
  currentYear: string
  t: PropsLocale<typeof namespace>['t']
  onOpenSummary(): void
  onOpenReadme(): void
  onAction(command: RecordAction): void
  onRowKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, openMore: () => void): void
}) {
  const [archiveMenuOpen, setArchiveMenuOpen] = useState(false)
  const [moreMenu, setMoreMenu] = useState<{ open: boolean; point?: { readonly x: number; readonly y: number } }>({ open: false })
  const isDeadbeef = record.state === 'archived' && record.archiveBucket === 'deadbeef'
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform)
  const archiveHint = canArchive ? ` · ${t('archiveHint', { key: isMac ? '⌥' : 'Alt' })}` : ''

  const dotKind = isCurrent
    ? 'current'
    : isDeadbeef
      ? 'deadbeef'
      : record.state === 'archived'
        ? 'archived'
        : record.hasPlaceholder
          ? 'placeholder'
          : 'active'

  const extraDocs = record.files.filter(file => file !== 'README.md').length + (record.omittedFiles ?? 0)
  const subParts = [
    stripDatePrefix(record.name),
    isCurrent ? t('sidebarCurrentSessionTag') : '',
    isDeadbeef ? t('sidebarDeadbeefTag') : '',
    record.state === 'active' && record.hasPlaceholder ? t('recordPlaceholderTag') : '',
    extraDocs > 0 ? t('sidebarDocsCount', { n: extraDocs }) : '',
    record.scratchEntries > 0 ? t('sidebarScratchTag', { n: record.scratchEntries }) : '',
  ].filter(Boolean)

  const needsArchiveMenu = record.state === 'active' && (record.hasPlaceholder || record.scratchEntries > 0)
  const archiveMenuItems = useMemo<readonly MenuEntry[]>(() => (
    record.state === 'active' ? buildArchiveMenuItems(record, t) : []
  ), [record, t])

  const moreMenuItems = useMemo<readonly MenuEntry[]>(() => {
    const items: MenuEntry[] = [
      { id: 'open-readme', label: t('sidebarOpenReadme', { file: 'README.md' }), disabled: !readmeOpenable },
    ]
    if (record.state === 'active') {
      if (isSession) {
        items.push({ id: 'insert', label: t('sidebarActionInsert'), disabled: isBusy })
      }
      items.push({ id: 'copy-ref', label: t('sidebarActionCopyRef') })
      if (record.hasPlaceholder) {
        items.push({ id: 'promote', label: t('sidebarActionPromote'), disabled: isBusy })
      }
      items.push({ type: 'separator', id: 'sep-archive' })
      items.push(...buildArchiveMenuItems(record, t).map(item => ({ ...item, disabled: isBusy })))
    } else {
      items.push({
        id: 'restore-continue',
        label: t('sidebarActionRestoreContinue'),
        disabled: isBusy || !canCreate,
      })
      items.push({ id: 'restore', label: t('sidebarActionRestore'), disabled: isBusy })
      if (isDeadbeef) {
        items.push({ id: 'restore-promote', label: t('sidebarActionRestorePromote'), disabled: isBusy })
      }
      items.push({ type: 'separator', id: 'sep-ref' })
      if (isSession && !isDeadbeef) {
        items.push({ id: 'insert', label: t('sidebarActionInsert'), disabled: isBusy })
      }
      items.push({ id: 'copy-ref', label: t('sidebarActionCopyRef') })
    }
    return items
  }, [record, isSession, isBusy, canCreate, isDeadbeef, readmeOpenable, t])

  const handleMoreSelect = (id: string) => {
    setMoreMenu({ open: false })
    switch (id) {
      case 'open-readme':
        onOpenReadme()
        return
      case 'insert':
        onAction({ action: 'insert' })
        return
      case 'copy-ref':
        onAction({ action: 'copy-ref' })
        return
      case 'promote':
        onAction({ action: 'establish' })
        return
      case 'restore':
        onAction({ action: 'restore', continueAfter: false, establish: false, archiveSource: false })
        return
      case 'restore-promote':
        onAction({ action: 'restore', continueAfter: false, establish: true, archiveSource: false })
        return
      case 'restore-continue':
        onAction({ action: 'restore', continueAfter: true, establish: false, archiveSource: false })
        return
      default: {
        const archiveCmd = parseArchiveMenuSelection(id, record)
        if (archiveCmd) onAction(archiveCmd)
      }
    }
  }

  const handleContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (typeof Menu !== 'function') return
    event.preventDefault()
    setArchiveMenuOpen(false)
    setMoreMenu({ open: true, point: { x: event.clientX, y: event.clientY } })
  }

  const anyMenuOpen = archiveMenuOpen || moreMenu.open
  const openReadmeLabel = t('sidebarOpenReadme', { file: 'README.md' })

  return (
    <div
      className="dsh-fbcc-row"
      role="listitem"
      data-dsh-fbcc-record={record.name}
      data-selected={isSelected || undefined}
      data-current={isCurrent ? 'true' : undefined}
      data-menu-open={anyMenuOpen || undefined}
      onContextMenu={handleContextMenu}
    >
      <span className="dsh-fbcc-row-dot" data-kind={dotKind} aria-hidden="true" />
      <div className="dsh-fbcc-row-body">
        <div className="dsh-fbcc-row-head">
          <button
            type="button"
            className="dsh-fbcc-row-main"
            data-dsh-fbcc-record-open=""
            onClick={onOpenSummary}
            onKeyDown={event => onRowKeyDown(event, () => {
              setArchiveMenuOpen(false)
              setMoreMenu({ open: true })
            })}
          >
            <span className="dsh-fbcc-row-title"><BalancedText text={record.title} /></span>
          </button>
          <div className="dsh-fbcc-row-tail">
            <span className="dsh-fbcc-row-date" aria-hidden="true">{shortDate(record.name, currentYear)}</span>
            <Tooltip label={openReadmeLabel} side="bottom">
              <button
                type="button"
                className="dsh-fbcc-icon-btn dsh-fbcc-jump-readme-btn"
                data-dsh-fbcc-action="open-readme"
                aria-label={openReadmeLabel}
                disabled={!readmeOpenable}
                onClick={onOpenReadme}
              >
                <IconRightUpOutlineRegular size={14} />
              </button>
            </Tooltip>
          </div>
        </div>

        <div className="dsh-fbcc-row-under">
          <div className="dsh-fbcc-row-actions">
            {record.state === 'active' ? (
              <>
                <Tooltip label={`${t('sidebarActionContinue')}${archiveHint}`} side="bottom">
                  <button
                    type="button"
                    className="dsh-fbcc-icon-btn"
                    data-dsh-fbcc-action="continue"
                    aria-label={t('sidebarActionContinue')}
                    disabled={isBusy || !canCreate}
                    onClick={event => onAction({ action: 'handoff', archiveSource: shouldArchiveOnClick(event, canArchive) })}
                  >
                    <ContextContinueIcon size={13} />
                  </button>
                </Tooltip>
                {needsArchiveMenu && typeof Menu === 'function' ? (
                  <Menu
                    open={archiveMenuOpen}
                    portal
                    align="start"
                    items={archiveMenuItems}
                    onClose={() => setArchiveMenuOpen(false)}
                    onSelect={(id) => {
                      setArchiveMenuOpen(false)
                      const cmd = parseArchiveMenuSelection(id, record)
                      if (cmd) onAction(cmd)
                    }}
                    anchor={(
                      <Tooltip label={t('sidebarActionArchive')} side="bottom">
                        <button
                          type="button"
                          className="dsh-fbcc-icon-btn"
                          data-dsh-fbcc-action="archive"
                          aria-label={t('sidebarActionArchive')}
                          aria-haspopup="menu"
                          aria-expanded={archiveMenuOpen}
                          disabled={isBusy}
                          onClick={() => {
                            setMoreMenu({ open: false })
                            setArchiveMenuOpen(open => !open)
                          }}
                        >
                          <IconArchiveOutlineRegular size={13.5} />
                        </button>
                      </Tooltip>
                    )}
                  />
                ) : (
                  <Tooltip label={t('sidebarActionArchive')} side="bottom">
                    <button
                      type="button"
                      className="dsh-fbcc-icon-btn"
                      data-dsh-fbcc-action="archive"
                      aria-label={t('sidebarActionArchive')}
                      disabled={isBusy}
                      onClick={() => onAction({ action: 'archive', mode: 'default', dropScratch: false })}
                    >
                      <IconArchiveOutlineRegular size={13.5} />
                    </button>
                  </Tooltip>
                )}
              </>
            ) : (
              <>
                {!isDeadbeef && (
                  <Tooltip label={`${t('sidebarActionReadonlyContinue')}${archiveHint}`} side="bottom">
                    <button
                      type="button"
                      className="dsh-fbcc-icon-btn"
                      data-dsh-fbcc-action="continue"
                      aria-label={t('sidebarActionReadonlyContinue')}
                      disabled={isBusy || !canCreate}
                      onClick={event => onAction({ action: 'handoff', archiveSource: shouldArchiveOnClick(event, canArchive) })}
                    >
                      <ContextContinueIcon size={13} />
                    </button>
                  </Tooltip>
                )}
                <Tooltip label={t('sidebarActionRestore')} side="bottom">
                  <button
                    type="button"
                    className="dsh-fbcc-icon-btn"
                    data-dsh-fbcc-action="restore"
                    aria-label={t('sidebarActionRestore')}
                    disabled={isBusy}
                    onClick={() => onAction({ action: 'restore', continueAfter: false, establish: false, archiveSource: false })}
                  >
                    <IconUnarchiveOutlineRegular size={13.5} />
                  </button>
                </Tooltip>
              </>
            )}
            {typeof Menu === 'function' && (
              <Menu
                open={moreMenu.open}
                portal
                contextual={moreMenu.point !== undefined}
                anchorPoint={moreMenu.point}
                align="start"
                items={moreMenuItems}
                onClose={() => setMoreMenu({ open: false })}
                onSelect={handleMoreSelect}
                anchor={(
                  <Tooltip label={t('sidebarActionMore')} side="bottom">
                    <button
                      type="button"
                      className="dsh-fbcc-icon-btn"
                      data-dsh-fbcc-action="more"
                      aria-label={t('sidebarActionMore')}
                      aria-haspopup="menu"
                      aria-expanded={moreMenu.open}
                      onClick={() => {
                        setArchiveMenuOpen(false)
                        setMoreMenu(prev => ({ open: !prev.open }))
                      }}
                    >
                      <IconEllipsisOutlineRegular size={13.5} />
                    </button>
                  </Tooltip>
                )}
              />
            )}
          </div>
          <span className="dsh-fbcc-row-sub">{subParts.join(' · ')}</span>
        </div>
      </div>
    </div>
  )
}

/** Only this branch has Session hooks. A global workspace must work with an empty Session catalog. */
function SessionRecords(props: RecordsProps) {
  const { sessionId, useSession, useProjection, useSessions, useWorkspaces, useAccess, useChat } =
    props.view.slot as PropsRuntime<'sidebar.right.pane.tab'>
  const subagent = useSession(state => state.subagent)
  const host = useProjection('workingDirectoryHost')
  const archived = useWorkspaces(state => state.archivedSessionIds.includes(sessionId))
  const canArchive = useAccess('workspace/archiveSession') && !archived
  const workspace = props.view.workspace
  const cwd = useSessions(list => sessionWorkingDirectory(list, sessionId, workspace?.path))
  const sharesWorkspaceRoot = workspace != null && cwd === workspace.path
  const { ensureSessionConfig } = props
  useEffect(() => {
    if (subagent === null && host == null && !sharesWorkspaceRoot) {
      ensureSessionConfig?.(sessionId)
    }
  }, [subagent, host, sharesWorkspaceRoot, ensureSessionConfig, sessionId, cwd])
  const sessionContextDir = useSyncExternalStore(
    props.subscribeConfig,
    () => (sharesWorkspaceRoot && workspace != null)
      ? (props.config.contextPath(workspace.workspaceId) ?? DEFAULT_CONTEXT_DIR)
      : (props.getSessionContextDir?.(sessionId) ?? DEFAULT_CONTEXT_DIR),
  )
  const citedKey = useChat(snapshot => extractSessionCitedKey(snapshot, sessionContextDir, cwd))
  if (subagent !== null || host != null) {
    return (
      <div className="dsh-fbcc-panel" data-dsh-fbcc-panel="">
        <p className="dsh-fbcc-panel-empty">{props.t('sidebarUnavailable')}</p>
      </div>
    )
  }
  const target: Target = { kind: 'session', sessionId, canArchive, citedKey, cwd }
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
  return (
    <>
      <style>{recordsStyles}</style>
      {view.kind === 'session'
        ? <SessionRecords key={view.scopeId} {...props} />
        : (
          <WorkspaceRecords
            key={view.scopeId}
            {...props}
            workspaceId={view.workspace.workspaceId as WorkspaceId}
            target={{ kind: 'workspace', workspaceId: view.workspace.workspaceId as WorkspaceId }}
          />
        )}
    </>
  )
}

function RecordsList({
  target,
  view,
  cache,
  config,
  toast,
  reading,
  t,
  doFetch,
  signal,
  continueFromContext,
  insertIntoSession,
  candidates,
  canCreate,
  getActiveWarningThreshold,
  subscribeConfig,
  rememberSessionConfig,
}: RecordsProps & { target: Target; canCreate: boolean }) {
  const { scopeId, viewJump, activityAt, refresh: request, requestRefresh: refresh } = view
  const sessionId = target.kind === 'session' ? target.sessionId : undefined
  const cwd = target.kind === 'session' ? target.cwd : undefined
  const citedKey = target.kind === 'session' ? target.citedKey : ''
  const citedNames = useMemo(() => (citedKey === '' ? new Set<string>() : new Set(citedKey.split('\n'))), [citedKey])
  const canArchive = target.kind === 'session' && target.canArchive
  const workspaceId = view.workspace?.workspaceId
  const workspaceTargetId = target.kind === 'workspace' ? target.workspaceId : undefined
  const route = useMemo<RouteScope>(
    () => (workspaceTargetId !== undefined ? { workspaceId: workspaceTargetId } : { sessionId: sessionId! }),
    [workspaceTargetId, sessionId],
  )
  // A Session may have changed its working directory since joining the Workspace.
  const sharesRoot = target.kind === 'workspace' || (cwd !== undefined && cwd === view.workspace?.path)
  const key = useSyncExternalStore(
    config.subscribe,
    () => (sharesRoot && workspaceId ? config.recordsKey(workspaceId) : JSON.stringify([scopeId, cwd])),
  )
  const snapshot = useSyncExternalStore(cache.subscribe, () => cache.get(scopeId, key))
  const { loading, data: listing, error, invalidated } = snapshot
  const loadError = error === null ? null : error instanceof Error ? error.message : t('recordsLoadFailed')

  const listRef = useRef<HTMLDivElement>(null)
  const segmentId = useId()
  const [state, setState] = useState<Reading>(() => reading.get(scopeId) ?? {
    scope: 'active',
    search: '',
    includeDeadbeef: false,
    selected: null,
    scroll: 0,
  })
  const { scope, search, selected, includeDeadbeef } = state
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const [summaryTarget, setSummaryTarget] = useState<RecordRow | null>(null)
  const [discardPath, setDiscardPath] = useState<string | null>(null)
  const [reader, setReader] = useState<{ record: RecordRow; file: string } | null>(null)
  const [isBusy, setBusy] = useState(false)
  const [extWarning, setExtWarning] = useState<ExternalRefWarning | null>(null)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const lastRequest = useRef<number | undefined>(undefined)
  const readScope = useCallback((targetScope: TabScope, force: boolean, clearOther: boolean) => (
    cache.read(scopeId, key, async (abort) => {
      const params = targetScope === 'archived'
        ? { action: 'list', ...route, scope: 'archived', includeDeadbeef: true }
        : { action: 'list', ...route, scope: 'active' }
      const data = await postContextRecordsRoute(doFetch, params, abort, t('recordsLoadFailed'))
      const { rootDir, effective } = data
      if (data.ok !== true || !Array.isArray(data.records) || !data.records.every(isRecordRow)
        || typeof rootDir !== 'string' || !effective || typeof effective !== 'object'
        || !('contextDir' in effective) || typeof effective.contextDir !== 'string'
        || !('archiveRootDir' in effective) || typeof effective.archiveRootDir !== 'string') {
        throw new Error(typeof data.message === 'string' ? data.message : t('recordsLoadFailed'))
      }
      const { contextDir, archiveRootDir } = effective
      const actualKey = recordsKey(rootDir, { contextDir, archiveRootDir })
      if (sessionId && !sharesRoot) rememberSessionConfig(sessionId, cwd, data.contextPath)
      if (workspaceId && sharesRoot && actualKey !== config.recordsKey(workspaceId)) {
        void config.load(workspaceId, { fresh: true }).catch(() => undefined)
      }
      const prev = cache.get(scopeId, key).data
      const sameKey = prev !== undefined
        && recordsKey(prev.rootDir, { contextDir: prev.contextDir, archiveRootDir: prev.archiveRootDir }) === actualKey
      const loadedRows = data.records
      const counts = isRecordCounts(data.counts)
        ? data.counts
        : (sameKey ? prev.counts : deriveCountsFromRecords(loadedRows))
      return {
        key: actualKey,
        data: {
          rootDir,
          contextDir,
          archiveRootDir,
          enabled: data.enabled === true,
          inherited: data.inherited === true,
          counts,
          active: targetScope === 'active' ? loadedRows : (clearOther || !sameKey ? undefined : prev.active),
          archived: targetScope === 'archived' ? loadedRows : (clearOther || !sameKey ? undefined : prev.archived),
        },
      }
    }, { force, activityAt })
  ), [cache, scopeId, key, doFetch, route, t, workspaceId, sharesRoot, config, activityAt, sessionId, cwd, rememberSessionConfig])

  useEffect(() => {
    const requested = request && lastRequest.current !== request.revision
    lastRequest.current = request?.revision
    const force = Boolean(requested && request.reason !== 'activity' && request.reason !== 'visible')
    void readScope(scope, force, force)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-run on readScope/request changes; tab switch handled below
  }, [readScope, request?.revision, request?.reason])

  useEffect(() => {
    if (invalidated) void readScope(scope, false, true)
  }, [invalidated, readScope, scope])

  useEffect(() => {
    if (listing === undefined || loading || error !== null || invalidated) return
    const loadedForCurrent = scope === 'active' ? listing.active : listing.archived
    if (loadedForCurrent === undefined) {
      void readScope(scope, true, false)
    }
  }, [listing, scope, loading, error, invalidated, readScope])

  const save = (patch: Partial<Reading>) => {
    const next = { ...state, scroll: listRef.current?.scrollTop ?? state.scroll, ...patch }
    reading.set(scopeId, next)
    setState(next)
  }
  const update = (patch: Partial<Reading>) => {
    if (patch.scope !== undefined && patch.scope !== scope) {
      setExtWarning(null)
      setVisibleCount(PAGE_SIZE)
    } else if (patch.search !== undefined && patch.search !== search) {
      setExtWarning(null)
      setVisibleCount(PAGE_SIZE)
    }
    save({ ...patch, scroll: 0, selected: null })
  }

  const scopeRows = scope === 'active' ? listing?.active : listing?.archived
  const loaded = scopeRows !== undefined

  useLayoutEffect(() => {
    if (loaded && listRef.current) listRef.current.scrollTop = state.scroll
  }, [loaded, state.scroll, scope, search, includeDeadbeef])

  const address = (path: string) => (sessionId && listing ? fileAddressFor(sessionId, listing.rootDir, path) : '')
  const canOpenFile = (path: string) => Boolean(address(path)) && candidates(address(path)).length > 0
  const openFile = (path: string) => {
    if (view.kind === 'session' && canOpenFile(path)) {
      view.info.tab.actions.openResource(address(path), { preferNewPane: true })
    }
  }
  const docPathFor = (record: RecordRow, file: string) => (
    file === 'README.md' && record.readmePath !== undefined ? record.readmePath : `${record.taskDir}/${file}`
  )
  const canOpenDocument = (record: RecordRow, file: string): boolean => {
    if (parseRecordFilePath(file) === undefined) return false
    const hasFile = file === 'README.md' ? record.readmePath !== undefined : record.files.includes(file)
    if (!hasFile) return false
    return target.kind === 'workspace' ? true : canOpenFile(docPathFor(record, file))
  }
  const openDocument = (record: RecordRow, file: string): void => {
    if (!canOpenDocument(record, file)) return
    save({ selected: record.taskDir })
    if (target.kind === 'workspace') setReader({ record, file })
    else openFile(docPathFor(record, file))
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
      toast.show({
        text: data.reason === 'not-found'
          ? t('recordNotFound', { task })
          : (typeof data.message === 'string' ? data.message : t('recordsLoadFailed')),
        tone: 'error',
      })
      return
    }
    const targets = Array.isArray(data.targets) ? data.targets.filter(isMatchedTarget) : []
    if (targets.length === 0) {
      toast.show({ text: t('recordEmptyTargets'), tone: 'error' })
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
    if (!ok) toast.show({ text: t('continueFailed'), tone: 'error' })
  }

  async function runUndoRestore(destination: string, name: string) {
    try {
      const data = await postContextRecordsRoute(
        doFetch,
        { ...route, action: 'restore', task: destination },
        signal,
        t('sidebarMutationFailed'),
      )
      if (data.ok !== true) {
        throw new Error(typeof data.message === 'string' ? data.message : t('sidebarMutationFailed'))
      }
      cache.invalidate(scopeId, key)
      const refs = parseExternalRefs(data.externalReferences)
      const restoredName = typeof data.name === 'string' ? data.name : name
      if (refs.length > 0 && mountedRef.current) {
        setExtWarning({ name: restoredName, refs, expanded: refs.length <= 5 })
      }
      toast.show({
        text: refs.length > 0
          ? `${t('sidebarRestoredNotice', { name: restoredName })} · ${t('sidebarExternalRefsWarning', { n: refs.length })}`
          : t('sidebarRestoredNotice', { name: restoredName }),
        tone: refs.length > 0 ? 'info' : 'success',
      })
    } catch (err) {
      if (signal.aborted) return
      toast.show({
        text: err instanceof Error ? err.message : t('sidebarMutationFailed'),
        tone: 'error',
      })
    }
  }

  async function runEnableWorkspace() {
    if (isBusy || workspaceId === undefined) return
    setBusy(true)
    try {
      await config.enable(workspaceId)
      cache.invalidate(scopeId, key)
      toast.show({ text: t('workspaceMenuEnabled'), tone: 'success' })
    } catch (err) {
      if (signal.aborted) return
      toast.show({
        text: err instanceof Error && err.message.trim() !== '' ? err.message : t('workspaceMenuFailed'),
        tone: 'error',
      })
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  async function run(record: RecordRow, command: RecordAction | { action: 'archive'; mode: 'forcePlaceholder'; dropScratch: boolean }) {
    if (command.action === 'request-discard' || (command.action === 'archive' && command.mode === 'default' && record.hasPlaceholder)) {
      setSummaryTarget(null)
      setDiscardPath(record.taskDir)
      return
    }
    if (command.action === 'copy-ref') {
      const mention = listing ? formatRecordMention(listing.rootDir, record.taskDir) : `@${record.taskDir}/`
      const ok = await copyToClipboard(mention)
      toast.show({
        text: ok ? t('sidebarCopiedRef') : t('sidebarCopyFailed'),
        tone: ok ? 'success' : 'error',
      })
      return
    }
    if (isBusy) return
    setBusy(true)
    try {
      if (command.action === 'handoff') {
        await runHandoff(record.taskDir, command.archiveSource)
        return
      }
      if (command.action === 'insert') {
        if (target.kind !== 'session') return
        const data = await postContextRecordsRoute(
          doFetch,
          { action: 'handoff', ...route, task: record.taskDir, locale: view.locale },
          signal,
          t('sidebarInsertFailed'),
        )
        const targets = data.ok === true && Array.isArray(data.targets) ? data.targets.filter(isMatchedTarget) : []
        const ok = targets.length > 0 && insertIntoSession.insert(target.sessionId, targets)
        toast.show({
          text: ok ? t('sidebarInsertedRef') : t('sidebarInsertFailed'),
          tone: ok ? 'success' : 'error',
        })
        return
      }
      const body = command.action === 'establish'
        ? { action: 'establish', task: record.taskDir }
        : command.action === 'restore'
          ? { action: 'restore', task: record.taskDir, ...(command.establish ? { establish: true } : {}) }
          : {
              action: 'archive',
              task: record.taskDir,
              ...(command.dropScratch ? { dropScratch: true } : {}),
              ...(command.mode === 'establish' ? { establish: true } : {}),
              ...(command.mode === 'forcePlaceholder' ? { forcePlaceholder: true } : {}),
            }
      const data = await postContextRecordsRoute(doFetch, { ...route, ...body }, signal, t('sidebarMutationFailed'))
      if (data.ok !== true) throw new Error(typeof data.message === 'string' ? data.message : t('sidebarMutationFailed'))
      // A write can finish after switching views. Invalidate the shared entry even if this row is gone.
      cache.invalidate(scopeId, key)
      const name = typeof data.name === 'string' ? data.name : record.name
      if (command.action === 'establish') {
        toast.show({ text: t('sidebarPromotedNotice', { name }), tone: 'success' })
        return
      }
      const refs = parseExternalRefs(data.externalReferences)
      if (mountedRef.current) {
        if (reader?.record.taskDir === record.taskDir) setReader(null)
        if (summaryTarget?.taskDir === record.taskDir) setSummaryTarget(null)
        setExtWarning(refs.length > 0 ? { name, refs, expanded: refs.length <= 5 } : null)
      }
      if (command.action === 'archive') {
        const destination = typeof data.destination === 'string' ? data.destination : undefined
        toast.show({
          text: refs.length > 0
            ? `${t('sidebarArchivedNotice', { name })} · ${t('sidebarExternalRefsWarning', { n: refs.length })}`
            : t('sidebarArchivedNotice', { name }),
          tone: refs.length > 0 ? 'info' : 'success',
          ...(destination !== undefined
            ? {
                actions: [{
                  label: t('sidebarUndo'),
                  onClick: () => { void runUndoRestore(destination, name) },
                }],
              }
            : {}),
        })
      } else {
        toast.show({
          text: refs.length > 0
            ? `${t('sidebarRestoredNotice', { name })} · ${t('sidebarExternalRefsWarning', { n: refs.length })}`
            : t('sidebarRestoredNotice', { name }),
          tone: refs.length > 0 ? 'info' : 'success',
        })
        if (command.continueAfter) {
          await runHandoff(typeof data.destination === 'string' ? data.destination : name, command.archiveSource)
        }
      }
    } catch (err) {
      if (signal.aborted) return
      toast.show({
        text: err instanceof Error ? err.message : t('sidebarMutationFailed'),
        tone: 'error',
      })
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const activeCount = listing?.counts.active ?? listing?.active?.length ?? 0
  const threshold = useSyncExternalStore(subscribeConfig, getActiveWarningThreshold)
  const archivedCount = listing
    ? listing.counts.archivedFormal + (includeDeadbeef ? listing.counts.archivedDeadbeef : 0)
    : 0

  const needle = search.trim().toLowerCase()
  const filteredRows = useMemo(() => {
    const base = (scopeRows ?? []).filter(row => (
      scope === 'active' || includeDeadbeef || row.archiveBucket !== 'deadbeef'
    ))
    const sorted = scope === 'active'
      ? [...base].sort((a, b) => {
          const aCited = citedNames.has(a.name) ? 1 : 0
          const bCited = citedNames.has(b.name) ? 1 : 0
          if (aCited !== bCited) return bCited - aCited
          return b.name.localeCompare(a.name)
        })
      : [...base].sort((a, b) => b.name.localeCompare(a.name))
    if (needle === '') return sorted
    return sorted.filter(row => (
      row.title.toLowerCase().includes(needle)
      || row.name.toLowerCase().includes(needle)
      || (row.hasPlaceholder ? 'draft' : 'established').includes(needle)
      || (row.hasPlaceholder && t('recordPlaceholderTag').toLowerCase().includes(needle))
      || row.files.some(file => file.toLowerCase().includes(needle))
    ))
  }, [scopeRows, scope, includeDeadbeef, citedNames, needle, t])

  const shownRows = filteredRows.slice(0, visibleCount)
  const remainingCount = filteredRows.length - shownRows.length
  const currentYear = String(new Date().getFullYear())
  const activeSummaryRecord = summaryTarget === null
    ? null
    : (scopeRows?.find(row => row.taskDir === summaryTarget.taskDir) ?? summaryTarget)
  const discardTarget = discardPath === null ? undefined : listing?.active?.find(row => row.hasPlaceholder && row.taskDir === discardPath)
  const hasReader = target.kind === 'workspace' && reader !== null

  const handleRowKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, openMore: () => void) => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault()
      event.stopPropagation()
      openMore()
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('.dsh-fbcc-row-main') ?? [])]
    const index = buttons.indexOf(event.currentTarget)
    if (index === -1 || buttons.length === 0) return
    event.preventDefault()
    event.stopPropagation()
    const nextIndex = event.key === 'ArrowDown'
      ? Math.min(buttons.length - 1, index + 1)
      : event.key === 'ArrowUp'
        ? Math.max(0, index - 1)
        : event.key === 'Home'
          ? 0
          : buttons.length - 1
    buttons[nextIndex]?.focus()
  }

  return (
    <div
      className="dsh-fbcc-panel"
      data-dsh-fbcc-panel=""
      data-global={target.kind === 'workspace' || undefined}
      data-has-reader={hasReader || undefined}
    >
      <div className="dsh-fbcc-split">
        <div className="dsh-fbcc-master">
          <div className="dsh-fbcc-panel-toolbar">
            <SegmentedControl<TabScope>
              id={segmentId}
              className="dsh-fbcc-panel-segment"
              label={t('sidebarSegmentLabel')}
              value={scope}
              onChange={next => update({ scope: next })}
              options={[
                { value: 'active', label: t('sidebarTabActive', { n: activeCount }) },
                { value: 'archived', label: t('sidebarTabArchived', { n: archivedCount }) },
              ]}
            />
            <Tooltip label={t('sidebarRefresh')} shortcutKeys={view.refreshShortcut?.keys} side="bottom">
              <Button
                variant="ghost"
                size="sm"
                className="dsh-fbcc-toolbar-btn dsh-fbcc-panel-refresh"
                aria-label={t('sidebarRefresh')}
                aria-keyshortcuts={view.refreshShortcut?.aria}
                disabled={loading}
                icon={<IconRefreshOutlineRegular size={16} />}
                onClick={() => { void refresh() }}
              />
            </Tooltip>
            {viewJump && (
              <Tooltip label={viewJump.title} side="bottom">
                <Button
                  data-dsh-fbcc-jump=""
                  variant="ghost"
                  size="sm"
                  className="dsh-fbcc-toolbar-btn"
                  aria-label={viewJump.label}
                  icon={(
                    <span className="dsh-fbcc-jump-glyph" data-direction={viewJump.direction}>
                      <IconRightUpOutlineRegular size={15} />
                    </span>
                  )}
                  onClick={viewJump.onJump}
                />
              </Tooltip>
            )}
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

          {loaded && listing !== undefined && !listing.enabled && workspaceId !== undefined && sharesRoot && (
            <div className="dsh-fbcc-notice" data-dsh-fbcc-disabled-notice="" role="status">
              <div className="dsh-fbcc-notice-head">
                <span className="dsh-fbcc-notice-text">{t('panelNotEnabledNotice')}</span>
                <span className="dsh-fbcc-notice-controls">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={isBusy}
                    onClick={() => { void runEnableWorkspace() }}
                  >
                    {t('workspaceMenuEnable')}
                  </Button>
                </span>
              </div>
            </div>
          )}

          {exceedsActiveThreshold(activeCount, threshold) && (
            <div className="dsh-fbcc-notice" data-tone="warning" data-dsh-fbcc-active-warning="" role="status">
              <div className="dsh-fbcc-notice-head">
                <span className="dsh-fbcc-notice-icon" aria-hidden="true">
                  <IconWarningOutlineRegular size={14} />
                </span>
                <span className="dsh-fbcc-notice-text">{t('activeWarning', { n: activeCount, threshold })}</span>
              </div>
            </div>
          )}

          {extWarning !== null && (
            <div className="dsh-fbcc-notice" data-tone="warning" data-dsh-fbcc-ext-warning="" role="status">
              <div className="dsh-fbcc-notice-head">
                <span className="dsh-fbcc-notice-icon" aria-hidden="true">
                  <IconWarningOutlineRegular size={14} />
                </span>
                <span className="dsh-fbcc-notice-text">
                  {t('sidebarExternalRefsWarning', { n: extWarning.refs.length })}
                </span>
                <span className="dsh-fbcc-notice-controls">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      const text = extWarning.refs.map(ref => `${ref.file}:${ref.line}`).join('\n')
                      void copyToClipboard(text).then((ok) => {
                        toast.show({
                          text: ok ? t('sidebarCopiedRefs', { n: extWarning.refs.length }) : t('sidebarCopyFailed'),
                          tone: ok ? 'success' : 'error',
                        })
                      })
                    }}
                  >
                    {t('sidebarCopyAll')}
                  </Button>
                  {extWarning.refs.length > 1 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setExtWarning(prev => (prev ? { ...prev, expanded: !prev.expanded } : null))}
                    >
                      {extWarning.expanded ? t('sidebarHideRefs') : t('sidebarShowRefs')}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t('dialogClose')}
                    icon={<IconCloseOutlineRegular size={14} />}
                    onClick={() => setExtWarning(null)}
                  />
                </span>
              </div>
              {extWarning.expanded && (
                <div className="dsh-fbcc-panel-refs">
                  {extWarning.refs.map((ref) => {
                    const label = `${ref.file}:${ref.line}`
                    const openable = canOpenFile(ref.file)
                    return (
                      <button
                        key={label}
                        type="button"
                        className="dsh-fbcc-panel-ref-btn"
                        data-dsh-fbcc-ref-link=""
                        onClick={() => {
                          if (openable) {
                            openFile(ref.file)
                          } else {
                            void copyToClipboard(label).then((ok) => {
                              toast.show({
                                text: ok ? t('sidebarCopiedRefs', { n: 1 }) : t('sidebarCopyFailed'),
                                tone: ok ? 'success' : 'error',
                              })
                            })
                          }
                        }}
                      >
                        {label}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          {loadError !== null && (
            <div className="dsh-fbcc-notice" data-tone="error" role="alert">
              <div className="dsh-fbcc-notice-head">
                <span className="dsh-fbcc-notice-text">{loadError}</span>
                <Button size="sm" variant="outline" onClick={() => { void readScope(scope, true, true) }}>
                  {t('retry')}
                </Button>
              </div>
            </div>
          )}

          <div
            className="dsh-fbcc-panel-list"
            role="list"
            data-dsh-fbcc-list=""
            ref={listRef}
            onScroll={(event) => {
              const el = event.currentTarget
              reading.set(scopeId, { ...state, scroll: el.scrollTop })
              if (remainingCount > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 160) {
                setVisibleCount(count => Math.min(filteredRows.length, count + PAGE_SIZE))
              }
            }}
          >
            {!loaded && loadError !== null ? null : !loaded ? (
              <p className="dsh-fbcc-panel-empty">{t('sidebarLoading')}</p>
            ) : filteredRows.length === 0 ? (
              <p className="dsh-fbcc-panel-empty">
                {needle !== ''
                  ? t('sidebarNoMatches')
                  : scope === 'active'
                    ? t('sidebarEmptyActive')
                    : t('sidebarEmptyArchived')}
              </p>
            ) : (
              <>
                {shownRows.map((record) => {
                  const isCurrent = record.state === 'active' && citedNames.has(record.name)
                  const readmeOpenable = canOpenDocument(record, 'README.md')
                  const rowSelected = selected === record.taskDir
                    || reader?.record.taskDir === record.taskDir
                    || activeSummaryRecord?.taskDir === record.taskDir
                  return (
                    <RecordRowItem
                      key={`${record.state}:${record.taskDir}`}
                      record={record}
                      isCurrent={isCurrent}
                      isSelected={rowSelected}
                      isSession={target.kind === 'session'}
                      canCreate={canCreate}
                      canArchive={canArchive}
                      isBusy={isBusy}
                      readmeOpenable={readmeOpenable}
                      currentYear={currentYear}
                      t={t}
                      onOpenSummary={() => {
                        save({ selected: record.taskDir })
                        setSummaryTarget(record)
                      }}
                      onOpenReadme={() => openDocument(record, 'README.md')}
                      onAction={(command) => { void run(record, command) }}
                      onRowKeyDown={handleRowKeyDown}
                    />
                  )
                })}
                {remainingCount > 0 && (
                  <div className="dsh-fbcc-show-more">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setVisibleCount(count => Math.min(filteredRows.length, count + PAGE_SIZE))}
                    >
                      {t('sidebarShowMore', { n: remainingCount })}
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {hasReader && reader !== null && (
          <ReaderPane
            key={reader.record.taskDir}
            workspaceId={target.workspaceId}
            record={reader.record}
            initialFile={reader.file}
            canCreate={canCreate}
            isBusy={isBusy}
            doFetch={doFetch}
            signal={signal}
            t={t}
            onClose={() => {
              const prevTask = reader.record.taskDir
              setReader(null)
              const el = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-dsh-fbcc-record]') ?? [])]
                .find(node => node.getAttribute('data-selected') === 'true' || node.getAttribute('data-dsh-fbcc-record') === prevTask.split('/').at(-1))
              el?.querySelector<HTMLButtonElement>('.dsh-fbcc-row-main')?.focus()
            }}
            onAction={(command) => { void run(reader.record, command) }}
          />
        )}
      </div>

      {discardTarget && (
        <Modal
          open
          tone="warning"
          title={t('sidebarActionDiscardPlaceholder')}
          description={t('discardConfirm', { name: discardTarget.title })}
          closeLabel={t('dialogClose')}
          onClose={() => setDiscardPath(null)}
          footer={(
            <div className="dsh-fbcc-summary-footer-group">
              <Button variant="outline" size="sm" data-modal-autofocus="" onClick={() => setDiscardPath(null)}>
                {t('dialogCancel')}
              </Button>
              <Button variant="primary" size="sm" disabled={isBusy} onClick={() => {
                setDiscardPath(null)
                void run(discardTarget, { action: 'archive', mode: 'forcePlaceholder', dropScratch: discardTarget.scratchEntries > 0 })
              }}>
                {t('sidebarActionDiscardPlaceholder')}
              </Button>
            </div>
          )}
        >
          {discardTarget.scratchEntries > 0 && t('discardScratchWarning', { n: discardTarget.scratchEntries })}
        </Modal>
      )}
      {activeSummaryRecord !== null && (
        <RecordSummaryModal
          key={activeSummaryRecord.taskDir}
          route={route}
          record={activeSummaryRecord}
          isCurrent={activeSummaryRecord.state === 'active' && citedNames.has(activeSummaryRecord.name)}
          isSession={target.kind === 'session'}
          canCreate={canCreate}
          canArchive={canArchive}
          isBusy={isBusy}
          doFetch={doFetch}
          signal={signal}
          t={t}
          canOpenDocument={canOpenDocument}
          onOpenDocument={openDocument}
          onClose={() => setSummaryTarget(null)}
          onAction={(command) => { void run(activeSummaryRecord, command) }}
        />
      )}
    </div>
  )
}
