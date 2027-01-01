/**
 * Root-agent `context_records` tool. The shared service runs the whole call; this
 * module supplies the session directory, DSH sandbox/approval, and tool cards.
 */

import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import type { JsonSchemaNode, ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ApprovalOutcome, ApprovalService } from '@deepseek-ai/dsh-user-approval'
import type { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'
import { WORKSPACE_HOME_DIR, isPlainObject } from '@miorin/file-based-context-continuation/core'
import {
  CONTEXT_RECORDS_PARAMETERS_SCHEMA,
  CONTEXT_RECORDS_RESULT_SCHEMAS,
  CONTEXT_RECORDS_TOOL_DESCRIPTION,
  ContextContinuationError,
  createContextContinuationService,
  formatContextResult,
  isPathWithinRoots,
  parseContextRecordsArgs,
  toContextContinuationError,
  writeActionOf,
  type ContextRecordsExecutionResult,
  type RecordWriteRequest,
} from '@miorin/file-based-context-continuation/node'
import { TOOL_NAME } from '../lib/dsh.js'

/** Return true when `session` belongs to a delegated subagent. */
export function isSubagentSession(session: unknown): boolean {
  if (session === null || typeof session !== 'object' || !('header' in session)) return false
  const header = session.header
  if (header === null || typeof header !== 'object' || !('origin' in header)) return false
  return header.origin === 'subagent'
}

/** Return true when a Cordis/tool scope belongs to a delegated subagent. */
export function isSubagentScope(scope: unknown): boolean {
  if (isSubagentSession(scope)) return true
  if (scope !== null && typeof scope === 'object' && 'session' in scope) {
    return isSubagentSession(scope.session)
  }
  return false
}

/** Extract the session object from either a session or a Cordis/tool scope. */
export function sessionFromScope(scope: unknown): unknown {
  if (scope === null || typeof scope !== 'object') return undefined
  if ('header' in scope) return scope
  if ('session' in scope) return scope.session
  return undefined
}

/** Return the immutable session start directory (`header.cwd`), falling back to `workingDirectory.get` only when absent. */
export function resolveSessionStartDir(
  session: unknown,
  wd: Pick<WorkingDirectoryService, 'get'> | undefined,
): string | undefined {
  if (session !== null && typeof session === 'object' && 'header' in session) {
    const header = session.header
    if (header !== null && typeof header === 'object' && 'cwd' in header) {
      const cwd = header.cwd
      if (typeof cwd === 'string' && cwd.trim() !== '') return cwd
    }
  }
  return wd?.get(session as never)
}

/** Return true when `dir` itself contains a `.fbcc` entry (missing or broken `config.json` still stays visible so calls report the error). */
export function hasFbccHome(dir: string): boolean {
  return lstatSync(join(dir, WORKSPACE_HOME_DIR), { throwIfNoEntry: false }) !== undefined
}

/** Structural dependencies injected into {@link createContextRecordsTool}. */
export interface ContextRecordsToolDeps {
  readonly getActiveWarningThreshold: () => number
  readonly getPlaceholderByDefault?: () => boolean
  readonly getWorkingDirectory: () => Pick<WorkingDirectoryService, 'ensure' | 'get' | 'host'> | undefined
  readonly getSandboxPolicy: () => Pick<SandboxPolicyService, 'resolve'> | undefined
  readonly getApproval: () => Pick<ApprovalService, 'request'> | undefined
}

type ToolFailure = {
  readonly ok: false
  readonly reason: string
  readonly message: string
}

type ToolValue = ContextRecordsExecutionResult | ToolFailure

function failure(reason: string, message: string): ToolFailure {
  return { ok: false, reason, message }
}

function renderResult(_args: unknown, value: unknown): ContentBlock[] {
  if (!isPlainObject(value) || value.ok !== true) {
    const msg = isPlainObject(value) && typeof value.message === 'string'
      ? value.message
      : 'Context records call failed.'
    return [{ type: 'text', text: msg }]
  }
  return [{ type: 'text', text: formatContextResult(value as ContextRecordsExecutionResult).text }]
}

/** The shared result schemas plus this plugin's failure shape. */
const OUTPUT_SCHEMA = {
  oneOf: [
    ...CONTEXT_RECORDS_RESULT_SCHEMAS,
    {
      type: 'object',
      additionalProperties: false,
      required: ['ok', 'reason', 'message'],
      properties: {
        ok: { type: 'boolean', const: false },
        reason: { type: 'string' },
        message: { type: 'string' },
      },
    },
  ],
} as unknown as JsonSchemaNode

/** Build the root-agent `context_records` tool definition. */
export function createContextRecordsTool(deps: ContextRecordsToolDeps): ToolDefinition {
  /** Allow the write when the sandbox covers its directories, otherwise ask the user. Throws when refused. */
  async function authorizeWrite(agent: Agent, exec: ToolRunContext, request: RecordWriteRequest): Promise<void> {
    const policy = deps.getSandboxPolicy()?.resolve({
      session: agent.session,
      ...(exec.parent !== undefined ? { parent: exec.parent.token } : {}),
    })
    if (policy === undefined || policy.mode === 'danger-full-access') return
    if (policy.mode === 'workspace-write') {
      const writableRoots = [policy.workspaceRoot, ...(policy.additionalWritableRoots ?? [])]
      if (request.directories.every(directory => isPathWithinRoots(directory, writableRoots))) return
    }

    const { action } = request
    const targets = request.directories.join(', ')
    const approval = deps.getApproval()
    if (approval === undefined) {
      throw new ContextContinuationError(
        'write-denied',
        `Cannot ${action} context records under sandbox mode "${policy.mode}" for path(s): ${targets}.`,
      )
    }
    const reason = `Allow context_records "${action}" under sandbox mode "${policy.mode}" touching: ${targets}`
    const zhReason = `允许 context_records 在沙箱模式 "${policy.mode}" 下执行 "${action}"（涉及目录：${targets}）`
    const outcome: ApprovalOutcome = await approval.request({
      agent,
      toolName: TOOL_NAME,
      callId: exec.callId,
      reason,
      displayReason: { en: reason, zh: zhReason },
      signal: exec.signal,
    })
    exec.signal.throwIfAborted()
    if (outcome !== 'allowed-once') {
      throw new ContextContinuationError('write-denied', `Action "${action}" was not approved (${outcome}) for path(s): ${targets}.`)
    }
  }

  return {
    name: TOOL_NAME,
    description: CONTEXT_RECORDS_TOOL_DESCRIPTION,
    parameters: CONTEXT_RECORDS_PARAMETERS_SCHEMA as unknown as Record<string, unknown>,
    output: {
      schema: OUTPUT_SCHEMA,
      render: renderResult,
    },
    isConcurrencySafe(raw: unknown): boolean {
      const parsed = parseContextRecordsArgs(raw)
      if (!parsed.ok) return true
      return writeActionOf(parsed.value) === undefined
    },
    presentCall(raw: unknown) {
      const parsed = parseContextRecordsArgs(raw)
      if (!parsed.ok) return undefined
      switch (parsed.value.action) {
        case 'list': return { card: 'generic', title: 'List context records', kind: 'read' }
        case 'search': return { card: 'generic', title: `Search context records: ${parsed.value.query}`, kind: 'read' }
        case 'audit': return { card: 'generic', title: 'Audit context records', kind: 'read' }
        case 'create': return { card: 'generic', title: `Create record: ${parsed.value.slug}`, kind: 'edit' }
        case 'establish': return { card: 'generic', title: `Establish record: ${parsed.value.task}`, kind: 'edit' }
        case 'archive': return { card: 'generic', title: `Archive record: ${parsed.value.task}`, kind: 'move' }
        case 'restore': return { card: 'generic', title: `Restore record: ${parsed.value.task}`, kind: 'move' }
      }
    },
    async execute(raw: unknown, exec: ToolRunContext): Promise<ToolValue> {
      const parsed = parseContextRecordsArgs(raw)
      if (!parsed.ok) return failure(parsed.code, parsed.message)

      const agent = exec.agent
      if (agent === undefined) {
        return failure('no-session', 'context_records requires an active session.')
      }
      if (isSubagentSession(agent.session)) {
        return failure('subagent-excluded', 'context_records is unavailable inside delegated subagent sessions.')
      }

      const wd = deps.getWorkingDirectory()
      if (wd?.host(agent.session) !== undefined) {
        return failure('non-local-host', 'context_records only supports sessions running on the local host.')
      }

      const headerCwd = agent.session.header.cwd
      let sessionDir: string | undefined
      if (typeof headerCwd === 'string' && headerCwd.trim() !== '') {
        sessionDir = headerCwd
      } else if (wd !== undefined) {
        sessionDir = await wd.ensure(agent, exec.signal)
        exec.signal.throwIfAborted()
      }
      if (typeof sessionDir !== 'string' || sessionDir.trim() === '') {
        return failure('no-working-directory', 'No local working directory is available for this session.')
      }

      try {
        return await createContextContinuationService({
          rootDir: sessionDir,
          lockRoot: true,
          placeholderByDefault: deps.getPlaceholderByDefault?.() ?? false,
          activeWarningThreshold: deps.getActiveWarningThreshold(),
          surface: 'tool',
        }).executeRecords(parsed.value, undefined, {
          signal: exec.signal,
          authorizeWrite: request => authorizeWrite(agent, exec, request),
        })
      } catch (error) {
        if (exec.signal.aborted) throw error
        const domainError = toContextContinuationError(error)
        return failure(domainError.code, domainError.message)
      }
    },
  }
}
