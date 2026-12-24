/**
 * DSH-specific entry identifiers and prompt-section constants for
 * `@miorin/dsh-file-based-context-continuation`.
 *
 * Shared configuration validation, template expansion, default openings, and
 * Markdown link extraction live in `@miorin/file-based-context-continuation/core`.
 */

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

/** Owner-authenticated Host fetch route shared by the `/context-continue` command. */
export const RECORDS_API_PATH = '/api/plugins/dsh-file-based-context-continuation/records'

/** Client slash command name opening a fresh session from an active context record. */
export const CONTINUE_COMMAND_NAME = 'context-continue'
