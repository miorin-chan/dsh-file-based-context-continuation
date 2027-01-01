/**
 * Host half of `@miorin/dsh-file-based-context-continuation`.
 *
 * Declares live volatile configuration fields, disables DSH's
 * auto-generated settings page in favor of the custom `KnobsPanel` in
 * `client.js`, registers one system-prompt section for root conversations
 * (skipped for subagents), exposes the root-agent `context_records` lifecycle
 * tool, and serves an owner-authenticated fetch route for reply path
 * verification, workspace path settings, and both Context records views.
 */

import type { Context, Volatile } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-settings'
import type { AssembleContext, PromptSectionOrderName } from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-working-directory'
// Bundled from @deepseek-ai/schemastery 3.20.2-alpha.3, src/index.ts (boolean, const, object, string, union).
import z from '@deepseek-ai/schemastery'
import { disableAutoSettingsForm, readVolatile } from '@miorin/dsh-plugin-knobs-ui/host'
import {
  DEFAULT_ACTIVE_WARNING_THRESHOLD,
  DEFAULT_CONFIG,
  type TemplateConfig,
} from '@miorin/file-based-context-continuation/core'
import { createContextContinuationService, toContextContinuationError } from '@miorin/file-based-context-continuation/node'
import {
  ENTRY_ID,
  PROMPT_RETIREMENT,
  PROMPT_SECTION_NAME,
  TOOL_NAME,
} from '../lib/dsh.js'
import { registerContextRecordsRoute } from './route.js'
import {
  createContextRecordsTool,
  hasFbccHome,
  isSubagentScope,
  isSubagentSession,
  resolveSessionStartDir,
  sessionFromScope,
} from './tool.js'

/** Loader entry name and bundle row id. */
export const name = ENTRY_ID

/** Services required by this Host half before `apply` runs. */
export const inject = ['systemPrompt'] satisfies (keyof Context)[]
type PluginContext = Pick<Context, (typeof inject)[number] | 'effect' | 'emit' | 'fiber' | 'get' | 'inject' | 'on'>

/** Live config fields exposed through DSH settings and `cordis.patch.yml`. */
export interface HostConfig {
  readonly activeWarningThreshold?: Volatile<number> | number
  readonly placeholderByDefault?: Volatile<boolean> | boolean
  readonly prompt?: Volatile<TemplateConfig> | TemplateConfig
  readonly opening?: Volatile<TemplateConfig> | TemplateConfig
}

const TemplateConfigSchema = z.union([
  z.object({ mode: z.const('builtin').required() }),
  z.object({ mode: z.const('disabled').required() }),
  z.object({ mode: z.const('custom').required(), template: z.string().pattern(/\S/).required() }),
])

export const Config = z.object({
  activeWarningThreshold: z.number().min(0).max(Number.MAX_SAFE_INTEGER).step(1).default(DEFAULT_ACTIVE_WARNING_THRESHOLD).volatile(),
  placeholderByDefault: z.boolean().default(DEFAULT_CONFIG.placeholderByDefault).volatile(),
  prompt: TemplateConfigSchema.default(DEFAULT_CONFIG.prompt).volatile(),
  opening: TemplateConfigSchema.default(DEFAULT_CONFIG.opening).volatile(),
})

/**
 * Register the configurable system-prompt section, `context_records` tool, and
 * authenticated records route, updating prompt text whenever volatile settings change.
 */
export function apply(ctx: PluginContext, config?: HostConfig): void {
  disableAutoSettingsForm(ctx)

  const currentPlaceholderByDefault = (): boolean =>
    Boolean(readVolatile(config?.placeholderByDefault, DEFAULT_CONFIG.placeholderByDefault))

  const currentGlobalConfig = () => ({
    placeholderByDefault: currentPlaceholderByDefault(),
    prompt: readVolatile(config?.prompt, DEFAULT_CONFIG.prompt),
    opening: readVolatile(config?.opening, DEFAULT_CONFIG.opening),
  })

  const promptFingerprint = (): string => {
    const g = currentGlobalConfig()
    return JSON.stringify([g.placeholderByDefault, g.prompt])
  }

  const baseOrder = ctx.systemPrompt.getSectionOrder?.('DELIVERABLE_FILE_REFERENCES' as PromptSectionOrderName)
  const order = (typeof baseOrder === 'number' ? baseOrder : 9000) + 50
  let lastFingerprint = promptFingerprint()

  ctx.effect(() => ctx.systemPrompt.section({
    name: PROMPT_SECTION_NAME,
    order,
    interpolate: false,
    retirement: PROMPT_RETIREMENT,
    text: (context: AssembleContext) => {
      const session = context?.session
      if (isSubagentSession(session)) return ''
      const wd = ctx.get('workingDirectory')
      if (session !== undefined && wd?.host(session) !== undefined) return ''
      const rootDir = session !== undefined ? resolveSessionStartDir(session, wd) : undefined
      const hasRoot = typeof rootDir === 'string' && rootDir.trim() !== ''
      const g = currentGlobalConfig()
      const service = createContextContinuationService({
        ...(hasRoot ? { rootDir } : {}),
        placeholderByDefault: g.placeholderByDefault,
        prompt: g.prompt,
        opening: g.opening,
        surface: 'tool',
      })
      try {
        const result = service.getPrompt()
        return result.enabled ? result.prompt : ''
      } catch (error) {
        // A broken workspace stops only its records. The session keeps running and can tell the user why.
        return g.prompt.mode === 'disabled'
          ? ''
          : `Context records are unavailable; tell the user: ${toContextContinuationError(error).message}`
      }
    },
  }), `${ENTRY_ID}: system-prompt`)

  ctx.effect(() => ctx.on('loader/volatile-update' as never, () => {
    const nextFingerprint = promptFingerprint()
    if (nextFingerprint === lastFingerprint) return
    lastFingerprint = nextFingerprint
    ctx.emit('system-prompt/change')
  }), `${ENTRY_ID}: volatile-update`)

  ctx.inject(['tools'], (scope: Pick<Context, 'effect' | 'get' | 'tools'>) => {
    const tool = createContextRecordsTool({
      getActiveWarningThreshold: () => readVolatile(config?.activeWarningThreshold, DEFAULT_ACTIVE_WARNING_THRESHOLD),
      getPlaceholderByDefault: currentPlaceholderByDefault,
      getWorkingDirectory: () => scope.get('workingDirectory'),
      getSandboxPolicy: () => scope.get('sandboxPolicy'),
      getApproval: () => scope.get('approval'),
    })
    const isToolVisible = (targetScope?: unknown): boolean => {
      if (targetScope === undefined) return true
      if (isSubagentScope(targetScope)) return false
      const session = sessionFromScope(targetScope)
      const wd = scope.get('workingDirectory')
      if (session !== undefined && wd?.host(session as never) !== undefined) return false
      const dir = session !== undefined ? resolveSessionStartDir(session, wd) : undefined
      return typeof dir === 'string' && dir.trim() !== '' && hasFbccHome(dir)
    }
    const registry = {
      get(toolName: string, targetScope?: unknown) {
        if (toolName !== TOOL_NAME) return undefined
        return isToolVisible(targetScope) ? tool : undefined
      },
      getAll(targetScope?: unknown) {
        return isToolVisible(targetScope) ? [tool] : []
      },
    }
    scope.effect(() => scope.tools.include(registry), `${ENTRY_ID}: tools`)
  })

  ctx.inject(['connection'], (scope: Pick<Context, 'connection' | 'effect' | 'get'>) => {
    registerContextRecordsRoute(scope, {
      getGlobalConfig: currentGlobalConfig,
      onWorkspaceConfigChanged: () => { ctx.emit('system-prompt/change') },
    })
  })
}
