/**
 * Creates a fresh session in the same workspace (or cwd fallback), inserts
 * matched context targets as native `@file` or `@folder/` reference chips,
 * appends the opening prompt, switches to the new session, and optionally
 * archives the source session on Alt/Option-click.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ReferenceInsert } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MatchedContextTarget } from '@miorin/file-based-context-continuation/core'

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    contextContinuation: unknown
  }
}

export interface ContinueRequest {
  readonly sourceSessionId: SessionId
  readonly targets: readonly MatchedContextTarget[]
  readonly openingText: string
  readonly archiveSource: boolean
  readonly continueFailedText: string
  readonly archiveFailedText: string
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
  const projected = (row?.projectionValues as { readonly workingDirectory?: unknown } | undefined)?.workingDirectory
  if (typeof projected === 'string' && projected !== '') return projected
  return row?.cwd ?? fallbackPath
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

export function createContinueFromContextAction(ctx: Context, signal: AbortSignal) {
  const notifyError = (sessionId: SessionId, message: string): void => {
    if (signal.aborted) return
    const binding = ctx.sessions.binding(sessionId)
    if (binding !== undefined) {
      ctx.conversation.input.for(binding.ctx).notify('error', message)
    }
  }

  return async (request: ContinueRequest): Promise<boolean> => {
    if (signal.aborted || request.targets.length === 0) return false
    const workspaces = ctx.workspaces.list.getSnapshot()
    const sessions = ctx.sessions.list.getSnapshot()
    const workspace = workspaces.items.find(item => item.sessionIds.includes(request.sourceSessionId))
    const summary = Object.hasOwn(sessions.byId, request.sourceSessionId) ? sessions.byId[request.sourceSessionId] : undefined
    const projections = summary?.projectionValues as { readonly agentPreset?: unknown } | undefined
    const rawPreset = projections?.agentPreset
    const agentPreset = typeof rawPreset === 'string' && rawPreset !== '' ? rawPreset : undefined
    const cwd = sessionWorkingDirectory(sessions, request.sourceSessionId)

    const baseOpts: { workspaceId?: WorkspaceId; cwd?: string } = {}
    if (workspace !== undefined) baseOpts.workspaceId = workspace.workspaceId
    else if (cwd !== undefined) baseOpts.cwd = cwd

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
      notifyError(request.sourceSessionId, request.continueFailedText)
      return false
    }

    try {
      await ctx.sessions.using(targetId, { source: 'contextContinuation', connection: false, signal }, async (reference) => {
        signal.throwIfAborted()
        const references: ReferenceInsert[] = request.targets.map(target => ({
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
        if (request.openingText !== '') {
          const result = ctx.conversation.input.requestDraftInitialization(reference.binding, {
            prompt: request.openingText,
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
      notifyError(request.sourceSessionId, request.continueFailedText)
      return false
    }

    if (request.archiveSource && !signal.aborted) {
      try {
        await ctx.uiWorkspace.archiveSession(request.sourceSessionId)
      } catch {
        notifyError(targetId, request.archiveFailedText)
      }
    }
    return true
  }
}
