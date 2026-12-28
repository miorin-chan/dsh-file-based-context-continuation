/**
 * Owner-authenticated Host fetch route sharing `@miorin/file-based-context-continuation/node`
 * record listing, lifecycle mutations, and disk-verified path handoff
 * resolution with the Client reply continuation button and right-sidebar
 * Context records view.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-working-directory'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import {
  DEFAULT_ARCHIVE_DIR,
  applyWorkspaceContextPatch,
  parseWorkspaceContextPatch,
  type TemplateConfig,
} from '@miorin/file-based-context-continuation/core'
import {
  createContextContinuationService,
  httpStatusForContextErrorCode,
  parseContextRecordsArgs,
  parseHandoffArgs,
  readWorkspaceContextConfig,
  resolveEffectiveContextConfig,
  toContextContinuationError,
  writeWorkspaceContextConfig,
  type ParsedContextRecordsArgs,
  type ParsedHandoffArgs,
} from '@miorin/file-based-context-continuation/node'
import { jsonResponse, readJsonObjectBody, registerFetchRoute } from '@miorin/dsh-http-bridge/host'
import { ENTRY_ID, RECORDS_API_PATH } from '../lib/dsh.js'
import { isSubagentSession } from './tool.js'

const json = jsonResponse

export interface ContextRecordsRouteGlobalConfig {
  readonly placeholderByDefault: boolean
  readonly prompt: TemplateConfig
  readonly opening: TemplateConfig
}

export interface ContextRecordsRouteOptions {
  readonly getGlobalConfig: () => ContextRecordsRouteGlobalConfig
  readonly onWorkspaceConfigChanged?: () => void
}

function resolveWorkspaceRoot(scope: Context, workspaceId: unknown): { readonly ok: true; readonly rootDir: string } | { readonly ok: false; readonly response: Response } {
  if (typeof workspaceId !== 'string' || workspaceId.trim() === '' || workspaceId.includes('\0')) {
    return { ok: false, response: json({ ok: false, reason: 'invalid', message: 'Missing or invalid workspaceId.' }, 400) }
  }
  const registry = scope.get('workspaceRegistry')
  if (registry === undefined) {
    return { ok: false, response: json({ ok: false, reason: 'unavailable', message: 'Workspace registry is unavailable.' }, 409) }
  }
  const workspace = registry.get(workspaceId as WorkspaceId)
  if (workspace === undefined) {
    return { ok: false, response: json({ ok: false, reason: 'not-found', message: `Workspace "${workspaceId}" was not found.` }, 404) }
  }
  try {
    return { ok: true, rootDir: registry.environments.mainDirectory(workspace.defaultEnvironmentId) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, response: json({ ok: false, reason: 'unavailable', message }, 409) }
  }
}

function workspaceConfigResponse(
  action: 'workspace-config-get' | 'workspace-config-set',
  rootDir: string,
  globalConfig: ContextRecordsRouteGlobalConfig,
): Response {
  const effective = resolveEffectiveContextConfig({ rootDir, global: globalConfig })
  return json({
    ok: true,
    action,
    workspaceConfig: effective.workspaceConfig,
    effective: {
      contextDir: effective.contextDir,
      archiveRootDir: effective.archiveRootDir ?? DEFAULT_ARCHIVE_DIR,
      placeholderByDefault: effective.placeholderByDefault,
      requireTemplate: effective.requireTemplate,
      opening: effective.opening,
    },
  })
}

/** Register the owner-authenticated `RECORDS_API_PATH` fetch route on a `connection` scope. */
export function registerContextRecordsRoute(
  scope: Context,
  options: ContextRecordsRouteOptions,
): void {
  registerFetchRoute(scope, {
    path: RECORDS_API_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    description: `${ENTRY_ID}: records route`,
    async handle(request, { signal }) {
      const parsedBody = await readJsonObjectBody(request, {
        allowMissingContentType: true,
        formatError: ({ status, reason }) => json(
          {
            ok: false,
            reason: 'invalid',
            message: reason === 'unsupported-media-type'
              ? 'Expected application/json body.'
              : reason === 'not-an-object'
                ? 'Request body must be a JSON object.'
                : 'Request body must be valid JSON.',
          },
          status,
        ),
      })
      if (!parsedBody.ok) return parsedBody.response
      const body = parsedBody.value

      const { action } = body
      if (action === 'workspace-config-get' || action === 'workspace-config-set') {
        const ws = resolveWorkspaceRoot(scope, body.workspaceId)
        if (!ws.ok) return ws.response
        const globalConfig = options.getGlobalConfig()
        if (action === 'workspace-config-get') {
          return workspaceConfigResponse(action, ws.rootDir, globalConfig)
        }
        try {
          if (body.reset === true) {
            writeWorkspaceContextConfig(ws.rootDir, {})
          } else {
            const parsedPatch = parseWorkspaceContextPatch(body.patch)
            if (!parsedPatch.ok) {
              return json({ ok: false, reason: 'invalid', message: parsedPatch.message }, 400)
            }
            const merged = applyWorkspaceContextPatch(readWorkspaceContextConfig(ws.rootDir), parsedPatch.value)
            writeWorkspaceContextConfig(ws.rootDir, merged)
          }
          options.onWorkspaceConfigChanged?.()
          return workspaceConfigResponse(action, ws.rootDir, globalConfig)
        } catch (error) {
          const domainError = toContextContinuationError(error)
          return json(
            { ok: false, reason: domainError.code, message: domainError.message },
            httpStatusForContextErrorCode(domainError.code),
          )
        }
      }

      const { sessionId } = body
      if (typeof sessionId !== 'string' || sessionId.trim() === '' || sessionId.includes('\0')) {
        return json({ ok: false, reason: 'invalid', message: 'Missing or invalid sessionId.' }, 400)
      }
      if (
        action !== 'list'
        && action !== 'handoff'
        && action !== 'archive'
        && action !== 'restore'
        && action !== 'session-config-get'
      ) {
        return json({
          ok: false,
          reason: 'invalid',
          message: 'action must be "list", "handoff", "archive", "restore", "session-config-get", "workspace-config-get", or "workspace-config-set".',
        }, 400)
      }

      if (action === 'session-config-get') {
        for (const key of Object.keys(body)) {
          if (key !== 'action' && key !== 'sessionId') {
            return json({ ok: false, reason: 'invalid', message: `Unsupported argument "${key}" for action "session-config-get".` }, 400)
          }
        }
      }

      let parsedRecordsArgs: ParsedContextRecordsArgs | undefined
      if (action === 'list' || action === 'archive' || action === 'restore') {
        const recordBody: Record<string, unknown> = {}
        for (const [key, value] of Object.entries(body)) {
          if (key !== 'sessionId') recordBody[key] = value
        }
        const parsed = parseContextRecordsArgs(
          recordBody,
          action === 'list' ? { allowIncludeDeadbeef: true } : undefined,
        )
        if (!parsed.ok) {
          return json({ ok: false, reason: 'invalid', message: parsed.message }, 400)
        }
        parsedRecordsArgs = parsed.value
      }

      let parsedHandoff: ParsedHandoffArgs | undefined
      if (action === 'handoff') {
        const parsed = parseHandoffArgs(body, { allowedSources: ['task', 'paths'] })
        if (!parsed.ok) {
          return json({ ok: false, reason: 'invalid', message: parsed.message }, 400)
        }
        parsedHandoff = parsed.value
      }

      const id = sessionId as SessionId
      const controller = scope.get('sessionController')
      let agent: Agent | undefined
      let session: Session | undefined
      if (controller !== undefined) {
        const resolved = await controller.resolveAgent(id)
        if ('agent' in resolved) {
          agent = resolved.agent
          session = resolved.agent.session
        }
      } else {
        const sessions = scope.get('sessions') as { get?: (sid: SessionId) => Session | undefined } | undefined
        session = sessions?.get?.(id)
      }
      if (session === undefined) {
        return json({ ok: false, reason: 'unavailable', message: `Session "${sessionId}" is unavailable.` }, 404)
      }
      if (isSubagentSession(session)) {
        return json({ ok: false, reason: 'subagent-excluded', message: 'Subagent sessions cannot list or continue from context records.' }, 403)
      }

      const wd = scope.get('workingDirectory')
      if (wd?.host(session) !== undefined) {
        return json({ ok: false, reason: 'non-local-host', message: 'Context records only support local host sessions.' }, 409)
      }
      let rootDir: string | undefined
      if (agent !== undefined && wd !== undefined && typeof wd.ensure === 'function') {
        rootDir = await wd.ensure(agent, signal)
        signal.throwIfAborted()
      } else {
        rootDir = wd !== undefined ? wd.get(session) : session.header.cwd
      }
      if (typeof rootDir !== 'string' || rootDir.trim() === '') {
        return json({ ok: false, reason: 'no-working-directory', message: 'No local working directory is available for this session.' }, 409)
      }

      const globalConfig = options.getGlobalConfig()
      const effective = resolveEffectiveContextConfig({ rootDir, global: globalConfig })
      if (action === 'session-config-get') {
        return json({
          ok: true,
          action: 'session-config-get',
          rootDir,
          effective: {
            contextDir: effective.contextDir,
            archiveRootDir: effective.archiveRootDir ?? DEFAULT_ARCHIVE_DIR,
            placeholderByDefault: effective.placeholderByDefault,
            requireTemplate: effective.requireTemplate,
            opening: effective.opening,
          },
        })
      }
      const service = createContextContinuationService({
        rootDir,
        ...globalConfig,
        surface: 'tool',
      })
      try {
        if (action === 'list') {
          const result = await service.executeRecords(parsedRecordsArgs!, undefined, { signal })
          return json({
            ...result,
            rootDir,
            effective: {
              contextDir: effective.contextDir,
              archiveRootDir: effective.archiveRootDir ?? DEFAULT_ARCHIVE_DIR,
              placeholderByDefault: effective.placeholderByDefault,
            },
          })
        }
        if (action === 'archive' || action === 'restore') {
          return json(await service.executeRecords(parsedRecordsArgs!, undefined, { signal }))
        }
        return json(service.prepareHandoff(parsedHandoff!))
      } catch (error) {
        const domainError = toContextContinuationError(error)
        return json(
          { ok: false, reason: domainError.code, message: domainError.message },
          httpStatusForContextErrorCode(domainError.code),
        )
      }
    },
  })
}
