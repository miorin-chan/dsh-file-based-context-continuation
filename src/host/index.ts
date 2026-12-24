/**
 * Host half of `@miorin/dsh-file-based-context-switching`.
 *
 * Declares three live volatile configuration fields (`contextDir`,
 * `promptTemplate`, `openingTemplate`), disables DSH's auto-generated settings
 * page in favor of the custom `KnobsPanel` in `client.js`, and registers one
 * system-prompt section for root conversations (skipped for subagents).
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import type { AssembleContext, PromptSectionOrderName } from '@deepseek-ai/dsh-system-prompt'
// Bundled from @deepseek-ai/schemastery 3.20.2-alpha.3, src/index.ts (object, string).
import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_CONFIG,
  resolvePromptText,
} from '@miorin/file-based-context-switching/core'
import {
  ENTRY_ID,
  PROMPT_RETIREMENT,
  PROMPT_SECTION_NAME,
} from '../lib/dsh.js'

/** Loader entry name and bundle row id. */
export const name = ENTRY_ID

/** Services required by this Host half before `apply` runs. */
export const inject = ['systemPrompt']

/** Live config fields exposed through DSH settings and `cordis.patch.yml`. */
export interface HostConfig {
  readonly contextDir?: Volatile<string> | string
  readonly promptTemplate?: Volatile<string> | string
  readonly openingTemplate?: Volatile<string> | string
}

export const Config = z.object({
  contextDir: z.string().default(DEFAULT_CONFIG.contextDir).volatile(),
  promptTemplate: z.string().default(DEFAULT_CONFIG.promptTemplate).volatile(),
  openingTemplate: z.string().default(DEFAULT_CONFIG.openingTemplate).volatile(),
})

function readVolatile(field: Volatile<string> | string | undefined, fallback: string): string {
  if (typeof field === 'string') return field
  if (field !== undefined && typeof field.get === 'function') return field.get()
  return fallback
}

/**
 * Skip delegated subagents so they neither pay extra prompt tokens nor mutate
 * the parent task's durable records. Fail open on missing/unreadable headers.
 */
function isSubagentSession(session: unknown): boolean {
  if (session === null || typeof session !== 'object' || !('header' in session)) return false
  const header = session.header
  if (header === null || typeof header !== 'object' || !('origin' in header)) return false
  return header.origin === 'subagent'
}

/**
 * Register the configurable system-prompt section and emit `system-prompt/change`
 * whenever volatile config updates change the rendered instruction text.
 */
export function apply(ctx: Context, config?: HostConfig): void {
  ctx.inject(['settings'], (scope) => {
    scope.effect(() => scope.settings.configure({ auto: false }, ctx.fiber))
  })

  const currentPromptText = (): string => resolvePromptText({
    contextDir: readVolatile(config?.contextDir, DEFAULT_CONFIG.contextDir),
    promptTemplate: readVolatile(config?.promptTemplate, DEFAULT_CONFIG.promptTemplate),
  })

  const baseOrder = ctx.systemPrompt.getSectionOrder?.('DELIVERABLE_FILE_REFERENCES' as PromptSectionOrderName)
  const order = (typeof baseOrder === 'number' ? baseOrder : 9000) + 50
  let lastRendered = currentPromptText()

  ctx.effect(() => ctx.systemPrompt.section({
    name: PROMPT_SECTION_NAME,
    order,
    interpolate: false,
    retirement: PROMPT_RETIREMENT,
    text: (context: AssembleContext) => (isSubagentSession(context?.session) ? '' : currentPromptText()),
  }), `${ENTRY_ID}: system-prompt`)

  ctx.effect(() => ctx.on('loader/volatile-update' as never, () => {
    const nextRendered = currentPromptText()
    if (nextRendered === lastRendered) return
    lastRendered = nextRendered
    ctx.emit('system-prompt/change')
  }), `${ENTRY_ID}: volatile-update`)
}
