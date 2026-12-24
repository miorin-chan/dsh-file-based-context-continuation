/**
 * Shared configuration constants, validation, and template expansion helpers for
 * `@miorin/dsh-file-based-context-switching`.
 *
 * Pure module with zero Node or `@deepseek-ai/*` runtime imports so both the
 * Host ESM bundle and the Client browser bundle share one contract.
 */

/** Bundle row id and locale namespace. */
export const ENTRY_ID = 'dsh-file-based-context-switching'

/** npm package name and `plugins.bundle.config` slot key. */
export const PACKAGE_NAME = '@miorin/dsh-file-based-context-switching'

/** System-prompt section name registered on `ctx.systemPrompt`. */
export const PROMPT_SECTION_NAME = 'plugin:dsh-file-based-context-switching'

/** Retirement notice emitted when the plugin or its prompt section unloads. */
export const PROMPT_RETIREMENT = 'The instructions for plugin:dsh-file-based-context-switching no longer apply.'

/** Default workspace-relative directory matching this workspace's `tasks/` workflow. */
export const DEFAULT_CONTEXT_DIR = 'tasks'

/**
 * Default system-prompt template injected for root conversations.
 * `{{dir}}` is expanded by {@link expandDirPlaceholder} so the section can stay
 * `interpolate: false` and never fail DSH's strict variable checker on custom text.
 */
export const DEFAULT_PROMPT_TEMPLATE = [
  'File-based context switching (`{{dir}}/`):',
  '- For substantive work (investigation, design, multi-step implementation, or staged debugging; skip trivial one-off Q&A), maintain concise, durable working records under `{{dir}}/` so a fresh session can continue from files alone without prior chat history.',
  '- Reuse an existing record under `{{dir}}/` when continuing that task (including files referenced with `@` at session start); otherwise create `{{dir}}/YYYY-MM-DD-<slug>/README.md`, following any workspace templates or helper scripts for `{{dir}}/` when present.',
  '- Keep only high-signal state in those files: goal and scope, confirmed decisions, current progress and verification status, and concrete remaining steps—update them in place instead of dumping raw logs.',
  '- Whenever active record files under `{{dir}}/` exist for the current task, cite them as Markdown file links (pointing to their path inside `{{dir}}/`) at the end of your final response so the user can branch a new session directly from those context files.',
].join('\n')

/** Live Host-persisted plugin configuration. */
export interface ContextSwitchConfig {
  readonly contextDir: string
  readonly promptTemplate: string
  readonly openingTemplate: string
}

/**
 * Default configuration values. `openingTemplate` stays empty in the schema so
 * an uncustomized install falls back to the active UI locale's built-in opening.
 */
export const DEFAULT_CONFIG: ContextSwitchConfig = {
  contextDir: DEFAULT_CONTEXT_DIR,
  promptTemplate: DEFAULT_PROMPT_TEMPLATE,
  openingTemplate: '',
}

/** Failure reasons returned when validating a configured context directory. */
export type ContextDirError = 'empty' | 'control-or-quote' | 'traversal' | 'root'

/** Parsed outcome for validating a user-supplied context directory path. */
export type ContextDirValidation =
  | { readonly ok: true; readonly normalized: string }
  | { readonly ok: false; readonly reason: ContextDirError }

const CONTROL_OR_QUOTE_RE = /[\u0000-\u001f\u007f-\u009f"]/u
const WINDOWS_DRIVE_RE = /^([a-zA-Z]):(?:\/(.*))?$/u

/**
 * Validate and normalize a context directory path (workspace-relative, POSIX
 * absolute, or Windows drive absolute) without a trailing separator.
 */
export function validateContextDir(raw: string): ContextDirValidation {
  const trimmed = raw.trim()
  if (trimmed === '') return { ok: false, reason: 'empty' }
  if (CONTROL_OR_QUOTE_RE.test(trimmed)) return { ok: false, reason: 'control-or-quote' }

  const slashed = trimmed.replaceAll('\\', '/')
  if (slashed.startsWith('//')) return { ok: false, reason: 'root' }

  let prefix = ''
  let rest = slashed
  let isRooted = false

  const driveMatch = WINDOWS_DRIVE_RE.exec(slashed)
  if (driveMatch !== null) {
    prefix = `${driveMatch[1]!}:`
    rest = driveMatch[2] ?? ''
    isRooted = true
  } else if (slashed.startsWith('/')) {
    rest = slashed.slice(1)
    isRooted = true
  }

  const rawSegments = rest.split('/')
  const segments: string[] = []
  for (const segment of rawSegments) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') return { ok: false, reason: 'traversal' }
    segments.push(segment)
  }

  if (segments.length === 0) return { ok: false, reason: 'root' }
  if (prefix !== '') return { ok: true, normalized: `${prefix}/${segments.join('/')}` }
  if (isRooted) return { ok: true, normalized: `/${segments.join('/')}` }
  return { ok: true, normalized: segments.join('/') }
}

/** Return a valid normalized context directory, falling back to `DEFAULT_CONTEXT_DIR`. */
export function normalizeContextDir(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_CONTEXT_DIR
  const checked = validateContextDir(raw)
  return checked.ok ? checked.normalized : DEFAULT_CONTEXT_DIR
}

/**
 * Check whether the user patch layer explicitly overrides `field`.
 * Presence distinguishes an intentionally empty override from an uncustomized default.
 */
export function hasUserOverride(userLayer: unknown, field: keyof ContextSwitchConfig): boolean {
  return typeof userLayer === 'object'
    && userLayer !== null
    && !Array.isArray(userLayer)
    && Object.hasOwn(userLayer, field)
}

/** Replace every literal `{{dir}}` token with the normalized context directory. */
export function expandDirPlaceholder(template: string, contextDir: string): string {
  return template.replaceAll('{{dir}}', contextDir)
}

/**
 * Resolve the effective system-prompt text for the current config.
 * An explicitly blank `promptTemplate` disables injection by returning `''`.
 */
export function resolvePromptText(config: {
  readonly contextDir?: unknown
  readonly promptTemplate?: unknown
}): string {
  const dir = normalizeContextDir(config.contextDir)
  const template = typeof config.promptTemplate === 'string' ? config.promptTemplate : DEFAULT_PROMPT_TEMPLATE
  if (template.trim() === '') return ''
  return expandDirPlaceholder(template, dir).trim()
}

/**
 * Resolve the opening text inserted after prefilled `@file` chips.
 * Uncustomized installs use the active locale's built-in opening prompt; an
 * explicit empty user override prefills chips only.
 */
export function resolveOpeningText(params: {
  readonly contextDir: string
  readonly configuredOpening: string
  readonly hasOpeningOverride: boolean
  readonly localizedDefaultOpening: string
}): string {
  const raw = params.hasOpeningOverride ? params.configuredOpening : params.localizedDefaultOpening
  if (raw.trim() === '') return ''
  return expandDirPlaceholder(raw, normalizeContextDir(params.contextDir)).trim()
}
