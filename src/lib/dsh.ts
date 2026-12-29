/**
 * DSH-specific entry identifiers and prompt-section constants for
 * `@miorin/dsh-file-based-context-continuation`.
 *
 * Shared configuration validation, template expansion, default openings, and
 * Markdown link extraction live in `@miorin/file-based-context-continuation/core`.
 */

import type { ContextContinuationConfig } from '@miorin/file-based-context-continuation/core'

export interface PluginConfig extends ContextContinuationConfig {
  readonly activeWarningThreshold?: number
}

export const DEFAULT_ACTIVE_WARNING_THRESHOLD = 40

export function exceedsActiveThreshold(active: number, threshold: number): boolean {
  return threshold > 0 && active > threshold
}

/** Bundle row id and locale namespace. */
export const ENTRY_ID = 'dsh-file-based-context-continuation'

/** npm package name and `plugins.bundle.config` slot key. */
export const PACKAGE_NAME = '@miorin/dsh-file-based-context-continuation'

/** System-prompt section name registered on `ctx.systemPrompt`. */
export const PROMPT_SECTION_NAME = 'plugin:dsh-file-based-context-continuation'

/** Retirement notice emitted when the plugin or its prompt section unloads. */
export const PROMPT_RETIREMENT = 'The instructions for plugin:dsh-file-based-context-continuation no longer apply.'

/** Root-agent tool name managing dated records under the configured context folder. */
export const TOOL_NAME = 'context_records'

/** Owner-authenticated Host fetch route for context record operations and handoff verification. */
export const RECORDS_API_PATH = '/api/plugins/dsh-file-based-context-continuation/records'

/** Right-sidebar tab type id for the context records manager. */
export const SIDEBAR_TAB_ID = 'dsh-file-based-context-continuation'

/** Right-sidebar tab kind discriminator for opening the context records manager. */
export const SIDEBAR_TAB_KIND = 'context-records'

/** Right-sidebar guide entry id for the context records manager. */
export const SIDEBAR_GUIDE_ID = 'context-records'

/** Right-sidebar guide entry order (after Files=10, VCS=15, Terminal=20). */
export const SIDEBAR_GUIDE_ORDER = 25

/** Shortcut command id toggling the context records right-sidebar view (Mod+Shift+E by default). */
export const SIDEBAR_SHORTCUT_ID = 'context-continuation.view.toggle'
