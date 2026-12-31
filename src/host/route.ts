/** Owner-only records route for the workspace page, Session sidebar and reply action. */
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-working-directory'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import {
  parseWorkspaceContextPatch,
  type TemplateConfig,
  type WorkspaceContextPatch,
} from '@miorin/file-based-context-continuation/core'
import {
  createContextContinuationService,
  httpStatusForContextErrorCode,
  parseContextRecordsArgs,
  parseHandoffArgs,
  toContextContinuationError,
  type ParsedContextRecordsArgs,
  type ParsedHandoffArgs,
} from '@miorin/file-based-context-continuation/node'
import { jsonResponse as json, readJsonObjectBody, registerFetchRoute } from '@miorin/dsh-http-bridge/host'
import { ENTRY_ID, RECORDS_API_PATH } from '../lib/dsh.js'
import { isSubagentSession } from './tool.js'

export interface ContextRecordsRouteGlobalConfig {
  readonly placeholderByDefault: boolean
  readonly prompt: TemplateConfig
  readonly opening: TemplateConfig
}

export interface ContextRecordsRouteOptions {
  readonly getGlobalConfig: () => ContextRecordsRouteGlobalConfig
  readonly onWorkspaceConfigChanged?: () => void
}

type Target = { workspaceId: WorkspaceId } | { sessionId: SessionId }
type Operation =
  | Extract<ParsedContextRecordsArgs, { action: 'list' | 'establish' | 'archive' | 'restore' }>
  | { action: 'handoff'; args: ParsedHandoffArgs }
  | { action: 'preview'; task: string; file?: string }
  | { action: 'workspace-config-get' | 'session-config-get' | 'workspace-disable' }
  | { action: 'workspace-enable'; contained: boolean }
  | { action: 'workspace-config-set'; patch: WorkspaceContextPatch | null }

function failure(status: number, reason: string, message: string): Response {
  return json({ ok: false, reason, message }, status)
}

function invalid(message: string): Response {
  return failure(400, 'invalid', message)
}

/** Validate before touching a Session. The global page must never borrow the selected Session. */
function parseOperation(target: Target, args: Record<string, unknown>): Operation | Response {
  const { action, ...rest } = args
  const keys = Object.keys(rest)
  switch (action) {
    case 'session-config-get':
      if ('sessionId' in target && keys.length === 0) return { action }
      break
    case 'workspace-config-get':
      if ('workspaceId' in target && keys.length === 0) return { action }
      break
    case 'workspace-enable':
      if (
        'workspaceId' in target
        && keys.every(key => key === 'contained')
        && (rest.contained === undefined || typeof rest.contained === 'boolean')
      ) {
        return { action, contained: rest.contained === true }
      }
      break
    case 'workspace-disable':
      if ('workspaceId' in target && keys.length === 0) return { action }
      break
    case 'workspace-config-set': {
      if (!('workspaceId' in target) || keys.length !== 1) break
      if (rest.reset === true) return { action, patch: null }
      const parsed = parseWorkspaceContextPatch(rest.patch)
      return parsed.ok ? { action, patch: parsed.value } : invalid(parsed.message)
    }
    case 'preview':
      if (
        keys.every(key => key === 'task' || key === 'file')
        && typeof rest.task === 'string'
        && (rest.file === undefined || typeof rest.file === 'string')
      ) {
        return { action, task: rest.task, ...(rest.file === undefined ? {} : { file: rest.file }) }
      }
      break
    case 'handoff': {
      if (keys.some(key => !['task', 'paths', 'locale'].includes(key))) break
      const parsed = parseHandoffArgs(rest, { allowedSources: ['task', 'paths'] })
      return parsed.ok ? { action, args: parsed.value } : invalid(parsed.message)
    }
    case 'establish':
    case 'archive':
    case 'restore':
    case 'list': {
      const parsed = parseContextRecordsArgs(args, { allowIncludeDeadbeef: true, allowWindow: false })
      if (!parsed.ok) return invalid(parsed.message)
      if (parsed.value.action === action) return parsed.value
    }
  }
  return invalid('Unsupported action, arguments or target for context records.')
}

function resolveRegisteredRoot(scope: Pick<Context, 'get'>, id: WorkspaceId): string | Response {
  const registry = scope.get('workspaceRegistry')
  if (!registry) return failure(409, 'unavailable', 'Workspace registry is unavailable.')
  const workspace = registry.get(id)
  if (!workspace) return failure(404, 'not-found', `Workspace "${id}" was not found.`)
  // The registry stores local directory resources. No Session resolution or activation is needed.
  try {
    return registry.environments.mainDirectory(workspace.defaultEnvironmentId)
  } catch {
    return failure(409, 'unavailable', 'Workspace environment is unavailable.')
  }
}

async function resolveSessionRoot(
  scope: Pick<Context, 'get'>,
  id: SessionId,
  signal: AbortSignal,
  requireEnsure: boolean,
): Promise<string | Response> {
  const wd = scope.get('workingDirectory')
  const sessions = scope.get('sessions') as { get?: (id: SessionId) => Session | undefined } | undefined
  if (!requireEnsure) {
    const existing = sessions?.get?.(id)
    if (existing !== undefined) {
      if (isSubagentSession(existing)) return failure(403, 'subagent-excluded', 'Subagent sessions cannot access context records.')
      if (wd?.host(existing) !== undefined) return failure(409, 'non-local-host', 'Context records only support local host sessions.')
      const candidate = wd ? wd.get(existing) : existing.header.cwd
      if (typeof candidate === 'string' && isAbsolute(candidate) && statSync(candidate, { throwIfNoEntry: false })?.isDirectory()) {
        return candidate
      }
    }
  }
  const controller = scope.get('sessionController')
  const resolved = await controller?.resolveAgent(id)
  signal.throwIfAborted()
  const agent = resolved && 'agent' in resolved ? resolved.agent : undefined
  const session = agent?.session ?? (controller ? undefined : sessions?.get?.(id))
  if (!session) return failure(404, 'unavailable', `Session "${id}" is unavailable.`)
  if (isSubagentSession(session)) return failure(403, 'subagent-excluded', 'Subagent sessions cannot access context records.')
  if (wd?.host(session) !== undefined) return failure(409, 'non-local-host', 'Context records only support local host sessions.')
  const root = agent && wd ? await wd.ensure(agent, signal) : wd ? wd.get(session) : session.header.cwd
  signal.throwIfAborted()
  return root ?? failure(409, 'no-working-directory', 'No local working directory is available for this session.')
}

async function execute(
  directory: string, operation: Operation, options: ContextRecordsRouteOptions, signal: AbortSignal,
): Promise<Response> {
  if (!isAbsolute(directory) || !statSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
    return failure(409, 'no-working-directory', 'No local working directory is available.')
  }
  // Page operations run without asking for approval, so they may not leave the workspace.
  const service = createContextContinuationService({
    ...options.getGlobalConfig(), rootDir: directory, confineToWorkspace: true, surface: 'ui',
  })
  const { action } = operation
  switch (action) {
    case 'session-config-get': {
      const { enabled, inherited, rootDir, localRootDir, contextPath, effective } = service.describeWorkspace()
      return json({ ok: true, action, enabled, inherited, rootDir, localRootDir, contextPath, effective })
    }
    case 'workspace-config-get':
      return json({ ok: true, action, ...service.describeWorkspace() })
    case 'workspace-enable': {
      const description = await service.enableWorkspace({ contained: operation.contained })
      options.onWorkspaceConfigChanged?.()
      return json({ ok: true, action, ...description })
    }
    case 'workspace-disable': {
      const description = await service.disableWorkspace()
      options.onWorkspaceConfigChanged?.()
      return json({ ok: true, action, ...description })
    }
    case 'workspace-config-set': {
      const description = await service.configureWorkspace(operation.patch)
      options.onWorkspaceConfigChanged?.()
      return json({ ok: true, action, ...description })
    }
    case 'preview':
      return json(await service.previewRecord(operation, { signal }))
    case 'handoff':
      return json(service.prepareHandoff(operation.args))
    case 'list': {
      const { enabled, inherited, rootDir, localRootDir, contextPath, effective } = service.describeWorkspace()
      return json({
        ...await service.executeRecords(operation, undefined, { signal }),
        enabled,
        inherited,
        rootDir,
        localRootDir,
        contextPath,
        effective,
      })
    }
    case 'establish':
    case 'archive':
    case 'restore':
      return json(await service.executeRecords(operation, undefined, { signal }))
  }
}

/** Register the owner-authenticated `RECORDS_API_PATH` fetch route on a `connection` scope. */
export function registerContextRecordsRoute(scope: Pick<Context, 'connection' | 'effect' | 'get'>, options: ContextRecordsRouteOptions): void {
  registerFetchRoute(scope, {
    path: RECORDS_API_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    description: `${ENTRY_ID}: records route`,
    async handle(request, { signal }) {
      const parsedBody = await readJsonObjectBody(request, {
        allowMissingContentType: true,
        formatError: ({ status, reason }) => failure(status, 'invalid', reason === 'unsupported-media-type'
          ? 'Expected application/json body.'
          : reason === 'not-an-object' ? 'Request body must be a JSON object.' : 'Request body must be valid JSON.'),
      })
      if (!parsedBody.ok) return parsedBody.response
      const { sessionId, workspaceId, ...args } = parsedBody.value
      const id = sessionId === undefined ? workspaceId : sessionId
      if ((sessionId !== undefined && workspaceId !== undefined) || typeof id !== 'string' || !id.trim() || id.includes('\0')) {
        return invalid('Provide exactly one valid sessionId or workspaceId.')
      }
      const target: Target = sessionId === undefined ? { workspaceId: id as WorkspaceId } : { sessionId: id as SessionId }
      const operation = parseOperation(target, args)
      if (operation instanceof Response) return operation
      try {
        const root = 'workspaceId' in target
          ? resolveRegisteredRoot(scope, target.workspaceId)
          : await resolveSessionRoot(scope, target.sessionId, signal, operation.action === 'handoff')
        signal.throwIfAborted()
        return typeof root === 'string' ? await execute(root, operation, options, signal) : root
      } catch (error) {
        signal.throwIfAborted()
        const domainError = toContextContinuationError(error)
        return failure(httpStatusForContextErrorCode(domainError.code), domainError.code, domainError.message)
      }
    },
  })
}
