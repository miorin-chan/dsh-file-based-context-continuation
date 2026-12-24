/**
 * DSH-specific entry identifiers and prompt-section constants for
 * `@miorin/dsh-file-based-context-switching`.
 *
 * Shared configuration validation, template expansion, default openings, and
 * Markdown link extraction live in `@miorin/file-based-context-switching/core`.
 */

/** Bundle row id and locale namespace. */
export const ENTRY_ID = 'dsh-file-based-context-switching'

/** npm package name and `plugins.bundle.config` slot key. */
export const PACKAGE_NAME = '@miorin/dsh-file-based-context-switching'

/** System-prompt section name registered on `ctx.systemPrompt`. */
export const PROMPT_SECTION_NAME = 'plugin:dsh-file-based-context-switching'

/** Retirement notice emitted when the plugin or its prompt section unloads. */
export const PROMPT_RETIREMENT = 'The instructions for plugin:dsh-file-based-context-switching no longer apply.'
