/**
 * Creates a fresh session in the same workspace (or cwd fallback), optionally
 * verifies linked targets against the local Host filesystem (upgrading directory
 * links that omitted a trailing `/` to `folder` chips), inserts native
 * `@file` / `@folder/` chips, appends the opening prompt, switches to the new
 * session, and optionally archives the source session on Alt/Option-click.
 */

import type { PluginContext } from './index.js'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ReferenceInsert } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createLazyTransportFetch, requestJsonResult, type TransportFetch } from '@miorin/dsh-http-bridge/client'
import type { MatchedContextTarget } from '@miorin/file-based-context-continuation/core'
import { RECORDS_API_PATH } from '../lib/dsh.js'

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    contextContinuation: unknown
  }
}

/** Minimal reader matching DSH `LocaleRuntime` and lightweight test doubles. */
export interface ActiveLocaleReader {
  readonly getLocale?: () => { readonly active: string }
  readonly getSnapshot?: () => { readonly active: string }
}

/** Return the active UI locale tag when available. */
export function readActiveLocale(locale: ActiveLocaleReader | undefined): string | undefined {
  const active = locale?.getLocale?.().active ?? locale?.getSnapshot?.().active
  return typeof active === 'string' && active.trim() !== '' ? active : undefined
}

export type ContinueRequest = {
  readonly targets: readonly MatchedContextTarget[]
  readonly openingText?: string
  readonly continueFailedText: string
} & (
  | {
      readonly sourceSessionId: SessionId
      readonly archiveSource: boolean
      readonly archiveFailedText: string
      readonly resolveViaHost?: boolean
    }
  | { readonly workspaceId: WorkspaceId }
)

/** Validate a serialized {@link MatchedContextTarget} returned by the Host route. */
export function isMatchedTarget(value: unknown): value is MatchedContextTarget {
  return typeof value === 'object'
    && value !== null
    && ((value as { kind?: unknown }).kind === 'file' || (value as { kind?: unknown }).kind === 'directory')
    && typeof (value as { path?: unknown }).path === 'string'
    && typeof (value as { subpath?: unknown }).subpath === 'string'
    && typeof (value as { label?: unknown }).label === 'string'
    && typeof (value as { mention?: unknown }).mention === 'string'
}

/** Send one JSON POST request to `RECORDS_API_PATH` and return the decoded object. */
export async function postContextRecordsRoute(
  fetchImpl: TransportFetch | undefined,
  body: Record<string, unknown>,
  signal: AbortSignal,
  loadFailedText: string,
): Promise<Record<string, unknown>> {
  let data: unknown
  try {
    const result = await requestJsonResult(RECORDS_API_PATH, {
      method: 'POST',
      json: body,
      signal,
      fetch: fetchImpl,
    })
    data = result.data
  } catch {
    signal.throwIfAborted()
    throw new Error(loadFailedText)
  }
  signal.throwIfAborted()
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error(loadFailedText)
  }
  return data as Record<string, unknown>
}

function isInvalidPresetCreateError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  if (!('name' in error) || (error as { readonly name?: unknown }).name !== 'SessionCreateError') return false
  if (!('rpcError' in error)) return false
  const rpcError = (error as { readonly rpcError?: unknown }).rpcError
  if (typeof rpcError !== 'object' || rpcError === null || !('code' in rpcError)) return false
  const code = (rpcError as { readonly code?: unknown }).code
  return code === 'agent-preset/not-found' || code === 'agent-preset/invalid'
}

export function sessionWorkingDirectory(
  sessions: Pick<SessionListState, 'byId'>,
  sessionId: SessionId,
  fallbackPath?: string,
): string | undefined {
  const row = Object.hasOwn(sessions.byId, sessionId) ? sessions.byId[sessionId] : undefined
  if (typeof row?.cwd === 'string' && row.cwd !== '') return row.cwd
  if (typeof fallbackPath === 'string' && fallbackPath !== '') return fallbackPath
  const projected = (row?.projectionValues as { readonly workingDirectory?: unknown } | undefined)?.workingDirectory
  return typeof projected === 'string' && projected !== '' ? projected : undefined
}

export function shouldArchiveOnClick(
  event: {
    readonly altKey: boolean
    readonly getModifierState?: (key: 'AltGraph') => boolean
  },
  canArchive: boolean,
): boolean {
  return canArchive && event.altKey && !event.getModifierState?.('AltGraph')
}

export function createContinueFromContextAction(
  ctx: PluginContext,
  signal: AbortSignal,
  fetchImpl?: TransportFetch,
) {
  const doFetch = createLazyTransportFetch(fetchImpl)
  const notifyError = (sessionId: SessionId | undefined, message: string): void => {
    if (signal.aborted || sessionId === undefined) return
    const binding = ctx.sessions.binding(sessionId)
    if (binding !== undefined) {
      ctx.conversation.input.for(binding.ctx).notify('error', message)
    }
  }

  return async (request: ContinueRequest): Promise<boolean> => {
    if (signal.aborted || request.targets.length === 0) return false

    let resolvedTargets = request.targets
    let openingText = request.openingText ?? ''
    if ('sourceSessionId' in request && request.resolveViaHost) {
      try {
        const locale = readActiveLocale(ctx.locale)
        const data = await postContextRecordsRoute(
          doFetch,
          {
            action: 'handoff',
            sessionId: request.sourceSessionId,
            paths: request.targets.map(target => target.path),
            ...(locale !== undefined ? { locale } : {}),
          },
          signal,
          request.continueFailedText,
        )
        if (data.ok !== true) {
          const message = typeof data.message === 'string' && data.message.trim() !== ''
            ? data.message
            : request.continueFailedText
          notifyError(request.sourceSessionId, message)
          return false
        }
        const verified = Array.isArray(data.targets)
          ? data.targets.filter(isMatchedTarget)
          : []
        if (verified.length === 0) {
          notifyError(request.sourceSessionId, request.continueFailedText)
          return false
        }
        resolvedTargets = verified
        openingText = typeof data.openingText === 'string' ? data.openingText : openingText
      } catch {
        notifyError(request.sourceSessionId, request.continueFailedText)
        return false
      }
    }

    // Browsing the global page never supplies an implicit source Session.
    const source = 'sourceSessionId' in request ? request.sourceSessionId : undefined
    const baseOpts = 'workspaceId' in request ? { workspaceId: request.workspaceId } : sessionLocation(ctx, request.sourceSessionId)
    const summaries = ctx.sessions.list.getSnapshot().byId
    const projections = source !== undefined && Object.hasOwn(summaries, source)
      ? summaries[source]?.projectionValues : undefined
    const rawPreset = projections && 'agentPreset' in projections ? projections.agentPreset : undefined
    const agentPreset = typeof rawPreset === 'string' && rawPreset !== '' ? rawPreset : undefined

    let targetId: SessionId
    try {
      if (agentPreset === undefined) {
        targetId = await ctx.sessions.create(baseOpts)
      } else {
        try {
          targetId = await ctx.sessions.create({ ...baseOpts, agentPreset })
        } catch (error: unknown) {
          if (!isInvalidPresetCreateError(error)) throw error
          targetId = await ctx.sessions.create(baseOpts)
        }
      }
    } catch {
      notifyError(source, request.continueFailedText)
      return false
    }

    try {
      await ctx.sessions.using(targetId, { source: 'contextContinuation', connection: false, signal }, async (reference) => {
        signal.throwIfAborted()
        const references: ReferenceInsert[] = resolvedTargets.map(target => ({
          source: 'reference',
          ref: target.mention,
          label: target.label,
          appearance: target.kind === 'directory' ? 'folder' : 'file',
          clipboardText: target.mention,
        }))
        const input = ctx.conversation.input.for(reference.binding.ctx)
        if (!input.addReferences(references)) {
          throw new Error('Could not insert context references into the new draft')
        }
        if (openingText !== '') {
          const result = ctx.conversation.input.requestDraftInitialization(reference.binding, {
            prompt: openingText,
            whenDraftExists: 'append',
          })
          if (result === 'blocked') {
            throw new Error('Could not append the opening prompt to the new draft')
          }
        }
        ctx.uiWorkspace.openSession(targetId)
        try {
          input.focus()
        } catch {
          // Focus is best-effort when the editor mounts asynchronously after navigation.
        }
      })
    } catch {
      notifyError(source, request.continueFailedText)
      return false
    }

    if ('sourceSessionId' in request && request.archiveSource && !signal.aborted) {
      try {
        await ctx.uiWorkspace.archiveSession(request.sourceSessionId)
      } catch {
        notifyError(targetId, request.archiveFailedText)
      }
    }
    return true
  }
}

export interface InsertIntoSessionAction {
  readonly canInsert: (sessionId: SessionId) => boolean
  readonly insert: (sessionId: SessionId, targets: readonly MatchedContextTarget[]) => boolean
}

/** Insert validated context references directly into an active session's draft without creating a new session. */
export function createInsertIntoSessionAction(ctx: PluginContext, signal: AbortSignal): InsertIntoSessionAction {
  return {
    canInsert(sessionId) {
      if (signal.aborted) return false
      const binding = ctx.sessions.binding(sessionId)
      if (binding === undefined) return false
      const input = ctx.conversation.input.for(binding.ctx)
      return typeof input.canInsertReferences === 'function' ? input.canInsertReferences() : true
    },
    insert(sessionId, targets) {
      if (signal.aborted || targets.length === 0) return false
      const binding = ctx.sessions.binding(sessionId)
      if (binding === undefined) return false
      const input = ctx.conversation.input.for(binding.ctx)
      if (typeof input.canInsertReferences === 'function' && !input.canInsertReferences()) return false
      const references: ReferenceInsert[] = targets.map(target => ({
        source: 'reference',
        ref: target.mention,
        label: target.label,
        appearance: target.kind === 'directory' ? 'folder' : 'file',
        clipboardText: target.mention,
      }))
      if (!input.addReferences(references)) return false
      try {
        input.focus()
      } catch {
        // Focus is best-effort when the editor is mounting asynchronously.
      }
      return true
    },
  }
}

function sessionLocation(ctx: PluginContext, sessionId: SessionId): { workspaceId: WorkspaceId } | { cwd?: string } {
  const workspace = ctx.workspaces.list.getSnapshot().items.find(item => item.sessionIds.includes(sessionId))
  if (workspace !== undefined) return { workspaceId: workspace.workspaceId }
  return { cwd: sessionWorkingDirectory(ctx.sessions.list.getSnapshot(), sessionId) }
}
