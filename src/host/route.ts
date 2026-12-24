/**
 * Owner-authenticated Host fetch route sharing `@miorin/file-based-context-continuation/node`
 * record listing and handoff resolution with the Client `/context-continue` command.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-working-directory'
import {
  listTaskRecords,
  resolveHandoffTarget,
} from '@miorin/file-based-context-continuation/node'
import { ENTRY_ID, RECORDS_API_PATH } from '../lib/dsh.js'
import { isSubagentSession } from './tool.js'

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' }

export interface RecordsRouteDeps {
  readonly getContextDir: () => string
  readonly resolveSession: (sessionId: SessionId) => Promise<Pick<Session, 'header'> | undefined>
  readonly getWorkingDirectory: (session: Pick<Session, 'header'>) => string | undefined
  readonly isRemoteHost: (session: Pick<Session, 'header'>) => boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function json(payload: unknown, status = 200): Response {
  return Response.json(payload, { status, headers: NO_STORE_HEADERS })
}

/** Handle one parsed request body against the session's live local directory. */
export async function handleRecordsRouteRequest(
  body: unknown,
  deps: RecordsRouteDeps,
): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  if (!isRecord(body)) {
    return { status: 400, body: { ok: false, reason: 'invalid', message: 'Request body must be a JSON object.' } }
  }
  const { action, sessionId } = body
  if (typeof sessionId !== 'string' || sessionId.trim() === '' || sessionId.includes('\0')) {
    return { status: 400, body: { ok: false, reason: 'invalid', message: 'Missing or invalid sessionId.' } }
  }
  if (action !== 'list' && action !== 'handoff') {
    return { status: 400, body: { ok: false, reason: 'invalid', message: 'action must be "list" or "handoff".' } }
  }
  if (action === 'handoff' && (typeof body.task !== 'string' || body.task.trim() === '')) {
    return { status: 400, body: { ok: false, reason: 'invalid', message: 'handoff requires a non-empty "task".' } }
  }

  const session = await deps.resolveSession(sessionId as SessionId)
  if (session === undefined) {
    return { status: 404, body: { ok: false, reason: 'unavailable', message: `Session "${sessionId}" is unavailable.` } }
  }
  if (isSubagentSession(session)) {
    return { status: 403, body: { ok: false, reason: 'subagent-excluded', message: 'Subagent sessions cannot list or continue from context records.' } }
  }
  if (deps.isRemoteHost(session)) {
    return { status: 409, body: { ok: false, reason: 'non-local-host', message: 'Context records only support local host sessions.' } }
  }

  const rootDir = deps.getWorkingDirectory(session)
  if (typeof rootDir !== 'string' || rootDir.trim() === '') {
    return { status: 409, body: { ok: false, reason: 'no-working-directory', message: 'No local working directory is available for this session.' } }
  }

  const contextDir = deps.getContextDir()
  try {
    if (action === 'list') {
      return {
        status: 200,
        body: {
          ok: true,
          action: 'list',
          contextDir,
          records: listTaskRecords({ rootDir, contextDir }),
        },
      }
    }
    const target = resolveHandoffTarget({
      rootDir,
      contextDir,
      task: (body.task as string).trim(),
    })
    return {
      status: 200,
      body: {
        ok: true,
        action: 'handoff',
        contextDir: target.contextDir,
        files: target.files,
      },
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const notFound = /not found/i.test(message)
    return {
      status: notFound ? 404 : 400,
      body: { ok: false, reason: notFound ? 'not-found' : 'operation-failed', message },
    }
  }
}

/** Register the owner-authenticated `RECORDS_API_PATH` fetch route on a `connection` scope. */
export function registerContextRecordsRoute(
  scope: Context,
  getContextDir: () => string,
): void {
  const deps: RecordsRouteDeps = {
    getContextDir,
    async resolveSession(sessionId: SessionId) {
      const controller = scope.get('sessionController')
      if (controller !== undefined) {
        const resolved = await controller.resolveAgent(sessionId)
        if ('agent' in resolved) return resolved.agent.session
      }
      const sessions = scope.get('sessions') as { get?: (id: SessionId) => Session | undefined } | undefined
      return sessions?.get?.(sessionId)
    },
    getWorkingDirectory(session) {
      const wd = scope.get('workingDirectory')
      if (wd !== undefined) return wd.get(session as Session)
      return session.header.cwd
    },
    isRemoteHost(session) {
      const wd = scope.get('workingDirectory')
      return wd?.host(session as Session) !== undefined
    },
  }

  scope.effect(() => scope.connection.fetch.register({
    path: RECORDS_API_PATH,
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch(request) {
      const contentType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
      if (contentType !== undefined && contentType !== '' && contentType !== 'application/json') {
        return json({ ok: false, reason: 'invalid', message: 'Expected application/json body.' }, 415)
      }
      let body: unknown
      try {
        body = await request.json()
      } catch {
        return json({ ok: false, reason: 'invalid', message: 'Request body must be valid JSON.' }, 400)
      }
      const outcome = await handleRecordsRouteRequest(body, deps)
      return json(outcome.body, outcome.status)
    },
  }), `${ENTRY_ID}: records route`)
}
