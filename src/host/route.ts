/**
 * Owner-authenticated Host fetch route sharing `@miorin/file-based-context-continuation/node`
 * record listing and disk-verified path handoff resolution with the Client
 * reply continuation button and `/context-continue` command.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-working-directory'
import {
  listTaskRecords,
  resolveHandoffTarget,
} from '@miorin/file-based-context-continuation/node'
import { ENTRY_ID, RECORDS_API_PATH } from '../lib/dsh.js'
import { isRecord, isSubagentSession } from './tool.js'

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' }

function json(payload: unknown, status = 200): Response {
  return Response.json(payload, { status, headers: NO_STORE_HEADERS })
}

function isNonEmptyStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value)
    && value.length > 0
    && value.every(item => typeof item === 'string' && item.trim() !== '')
}

/** Register the owner-authenticated `RECORDS_API_PATH` fetch route on a `connection` scope. */
export function registerContextRecordsRoute(
  scope: Context,
  getContextDir: () => string,
): void {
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
      if (!isRecord(body)) {
        return json({ ok: false, reason: 'invalid', message: 'Request body must be a JSON object.' }, 400)
      }

      const { action, sessionId } = body
      if (typeof sessionId !== 'string' || sessionId.trim() === '' || sessionId.includes('\0')) {
        return json({ ok: false, reason: 'invalid', message: 'Missing or invalid sessionId.' }, 400)
      }
      if (action !== 'list' && action !== 'handoff') {
        return json({ ok: false, reason: 'invalid', message: 'action must be "list" or "handoff".' }, 400)
      }

      let handoffSource: { readonly task: string } | { readonly paths: readonly string[] } | undefined
      if (action === 'handoff') {
        const hasTask = body.task !== undefined
        const hasPaths = body.paths !== undefined
        if (hasTask === hasPaths) {
          return json({ ok: false, reason: 'invalid', message: 'handoff requires exactly one of "task" or "paths".' }, 400)
        }
        if (hasTask) {
          if (typeof body.task !== 'string' || body.task.trim() === '') {
            return json({ ok: false, reason: 'invalid', message: 'handoff "task" must be a non-empty string.' }, 400)
          }
          handoffSource = { task: body.task.trim() }
        } else {
          if (!isNonEmptyStringArray(body.paths)) {
            return json({ ok: false, reason: 'invalid', message: 'handoff "paths" must be a non-empty string array.' }, 400)
          }
          handoffSource = { paths: body.paths }
        }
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
        rootDir = await wd.ensure(agent, request.signal)
        request.signal.throwIfAborted()
      } else {
        rootDir = wd !== undefined ? wd.get(session) : session.header.cwd
      }
      if (typeof rootDir !== 'string' || rootDir.trim() === '') {
        return json({ ok: false, reason: 'no-working-directory', message: 'No local working directory is available for this session.' }, 409)
      }

      const contextDir = getContextDir()
      try {
        if (action === 'list') {
          return json({
            ok: true,
            action: 'list',
            contextDir,
            records: listTaskRecords({ rootDir, contextDir }),
          })
        }
        const target = resolveHandoffTarget({
          rootDir,
          contextDir,
          ...handoffSource!,
        })
        return json({
          ok: true,
          action: 'handoff',
          contextDir: target.contextDir,
          targets: target.targets,
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        const notFound = /not found/i.test(message)
        return json({ ok: false, reason: notFound ? 'not-found' : 'operation-failed', message }, notFound ? 404 : 400)
      }
    },
  }), `${ENTRY_ID}: records route`)
}
