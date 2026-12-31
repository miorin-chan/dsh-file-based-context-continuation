/** Owner-only records route for the workspace page, Session sidebar and reply action. */
import { realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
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
  type WorkspaceContextPatch,
} from '@miorin/file-based-context-continuation/core'
import {
  ContextContinuationError,
  contextPathFrom,
  createContextContinuationService,
  httpStatusForContextErrorCode,
  isPathWithinRoots,
  parseContextRecordsArgs,
  parseHandoffArgs,
  readWorkspaceContextConfig,
  resolveContextPaths,
  resolveEffectiveContextConfig,
  resolveWorkspaceRoot,
  toContextContinuationError,
  workspaceContextConfigPath,
  writeWorkspaceContextConfig,
  type ParsedContextRecordsArgs,
  type ParsedHandoffArgs,
} from '@miorin/file-based-context-continuation/node'
import { jsonResponse as json, readJsonObjectBody, registerFetchRoute } from '@miorin/dsh-http-bridge/host'
import { ENTRY_ID, RECORDS_API_PATH } from '../lib/dsh.js'
import { previewRecord } from './preview.js'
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
  | { action: 'workspace-config-get' | 'session-config-get' }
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

function assertLocal(path: string, rootDir: string) {
  if (!isPathWithinRoots(path, [rootDir])) {
    throw new ContextContinuationError('outside-context', 'Record paths must stay inside the local working directory.')
  }
}

async function execute(
  directory: string, operation: Operation, options: ContextRecordsRouteOptions, signal: AbortSignal,
): Promise<Response> {
  if (!isAbsolute(directory) || !statSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
    return failure(409, 'no-working-directory', 'No local working directory is available.')
  }
  // Same lookup as the tool, so the pages show the records that a session in this directory writes.
  const rootDir = resolveWorkspaceRoot(directory)
  // Writes create a temporary sibling before renaming over the configuration file.
  const configPath = workspaceContextConfigPath(rootDir)
  assertLocal(dirname(configPath), rootDir)
  assertLocal(configPath, rootDir)
  const { action } = operation
  if (action === 'workspace-config-set') {
    const merged = operation.patch === null ? {} : applyWorkspaceContextPatch(readWorkspaceContextConfig(rootDir), operation.patch)
    writeWorkspaceContextConfig(rootDir, merged)
    options.onWorkspaceConfigChanged?.()
  }
  const { workspaceConfig, archiveRootDir = DEFAULT_ARCHIVE_DIR, ...settings } = resolveEffectiveContextConfig({
    rootDir, global: options.getGlobalConfig(),
  })
  const effective = { ...settings, archiveRootDir }
  const identity = {
    rootDir: realpathSync(rootDir),
    effective,
    contextPath: contextPathFrom(directory, rootDir, effective.contextDir),
  }
  switch (operation.action) {
    case 'workspace-config-get':
    case 'workspace-config-set': return json({ ok: true, action, ...identity, workspaceConfig })
    case 'session-config-get': return json({ ok: true, action, ...identity })
  }
  // The standalone service supports external directories. Owner UI operations stay inside this root.
  const paths = resolveContextPaths({ rootDir, contextDir: effective.contextDir, archiveRootDir })
  assertLocal(paths.contextDirAbs, rootDir)
  assertLocal(paths.archiveBaseAbs, rootDir)
  if (operation.action === 'preview') return json(await previewRecord(paths, operation.task, signal, operation.file))
  const service = createContextContinuationService({ rootDir, lockRoot: true, ...effective, ignoreWorkspaceConfig: true, surface: 'ui' })
  if (operation.action === 'handoff') return json(service.prepareHandoff(operation.args))
  const result = await service.executeRecords(operation, undefined, { signal })
  return json(result.action === 'list' ? { ...result, ...identity } : result)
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
