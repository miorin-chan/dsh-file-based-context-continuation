/**
 * Root-agent `context_records` tool reusing the shared parser, schema, and
 * executor from `@miorin/file-based-context-continuation/node`, bound to the
 * workspace's `.dsh/context-continuation.json` paths and DSH sandbox/approval policies.
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import type { JsonSchemaNode, ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ApprovalOutcome, ApprovalService } from '@deepseek-ai/dsh-user-approval'
import type { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'
import { isPlainObject } from '@miorin/file-based-context-continuation/core'
import {
  CONTEXT_RECORDS_ACTIONS,
  CONTEXT_RECORDS_PARAMETERS_SCHEMA,
  createContextContinuationService,
  formatContextResult,
  isPathWithinRoots,
  parseContextRecordsArgs,
  resolveContextPaths,
  resolveEffectiveContextConfig,
  toContextContinuationError,
  type ContextRecordsExecutionResult,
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

/** Structural dependencies injected into {@link createContextRecordsTool}. */
export interface ContextRecordsToolDeps {
  readonly getPlaceholderByDefault?: () => boolean
  readonly getWorkingDirectory: () => Pick<WorkingDirectoryService, 'ensure' | 'host'> | undefined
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

const OUTPUT_SCHEMA: JsonSchemaNode = {
  type: 'object',
  additionalProperties: true,
  required: ['ok'],
  properties: {
    ok: { type: 'boolean' },
    action: { type: 'string', enum: [...CONTEXT_RECORDS_ACTIONS] },
    contextDir: { type: 'string' },
    reason: { type: 'string' },
    message: { type: 'string' },
  },
}

/** Build the root-agent `context_records` tool definition. */
export function createContextRecordsTool(deps: ContextRecordsToolDeps): ToolDefinition {
  async function checkMutationPolicy(params: {
    readonly agent: Agent
    readonly action: 'create' | 'establish' | 'archive' | 'restore'
    readonly rootDir: string
    readonly contextDir: string
    readonly archiveRootDir?: string
    readonly exec: ToolRunContext
  }): Promise<ToolFailure | undefined> {
    const policyService = deps.getSandboxPolicy()
    if (policyService === undefined) return undefined

    const policy = policyService.resolve({
      session: params.agent.session,
      ...(params.exec.parent !== undefined ? { parent: params.exec.parent.token } : {}),
    })
    if (policy.mode === 'danger-full-access') return undefined

    const paths = resolveContextPaths({
      rootDir: params.rootDir,
      contextDir: params.contextDir,
      archiveRootDir: params.archiveRootDir,
    })
    const touched = params.action === 'archive' || params.action === 'restore'
      ? [paths.contextDirAbs, paths.archiveBaseAbs]
      : [paths.contextDirAbs]

    if (policy.mode === 'workspace-write') {
      const writableRoots = [policy.workspaceRoot, ...(policy.additionalWritableRoots ?? [])]
      if (touched.every(dir => isPathWithinRoots(dir, writableRoots))) return undefined
    }

    const approval = deps.getApproval()
    const targetList = touched.join(', ')
    if (approval === undefined) {
      return failure(
        'sandbox-denied',
        `Cannot ${params.action} context records under sandbox mode "${policy.mode}" for path(s): ${targetList}.`,
      )
    }
    const reason = `Allow context_records "${params.action}" under sandbox mode "${policy.mode}" touching: ${targetList}`
    const zhReason = `允许 context_records 在沙箱模式 "${policy.mode}" 下执行 "${params.action}"（涉及目录：${targetList}）`
    const outcome: ApprovalOutcome = await approval.request({
      agent: params.agent,
      toolName: TOOL_NAME,
      callId: params.exec.callId,
      reason,
      displayReason: { en: reason, zh: zhReason },
      signal: params.exec.signal,
    })
    params.exec.signal.throwIfAborted()
    if (outcome !== 'allowed-once') {
      return failure(
        'sandbox-denied',
        `Action "${params.action}" was not approved (${outcome}) for path(s): ${targetList}.`,
      )
    }
    return undefined
  }

  return {
    name: TOOL_NAME,
    description: 'Manage dated working-record directories in the configured context folder (list, create, establish, archive, restore, or audit).',
    parameters: CONTEXT_RECORDS_PARAMETERS_SCHEMA as unknown as Record<string, unknown>,
    output: {
      schema: OUTPUT_SCHEMA,
      render: renderResult,
    },
    isConcurrencySafe(raw: unknown): boolean {
      const parsed = parseContextRecordsArgs(raw)
      if (!parsed.ok) return true
      switch (parsed.value.action) {
        case 'list':
        case 'audit':
          return true
        case 'create':
        case 'establish':
        case 'archive':
        case 'restore':
          return parsed.value.dryRun === true
      }
    },
    presentCall(raw: unknown) {
      const parsed = parseContextRecordsArgs(raw)
      if (!parsed.ok) return undefined
      switch (parsed.value.action) {
        case 'list': return { card: 'generic', title: 'List context records', kind: 'read' }
        case 'audit': return { card: 'generic', title: 'Audit context records', kind: 'read' }
        case 'create': return { card: 'generic', title: `Create record: ${parsed.value.slug}`, kind: 'edit' }
        case 'establish': return { card: 'generic', title: `Establish record: ${parsed.value.task}`, kind: 'edit' }
        case 'archive': return { card: 'generic', title: `Archive record: ${parsed.value.task}`, kind: 'move' }
        case 'restore': return { card: 'generic', title: `Restore record: ${parsed.value.task}`, kind: 'move' }
      }
    },
    async execute(raw: unknown, exec: ToolRunContext): Promise<ToolValue> {
      const parsed = parseContextRecordsArgs(raw)
      if (!parsed.ok) return failure('invalid-arguments', parsed.message)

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

      let rootDir: string | undefined
      if (wd !== undefined) {
        rootDir = await wd.ensure(agent, exec.signal)
        exec.signal.throwIfAborted()
      } else {
        rootDir = agent.session.header.cwd
      }
      if (typeof rootDir !== 'string' || rootDir.trim() === '') {
        return failure('no-working-directory', 'No local working directory is available for this session.')
      }

      const globalConfig = {
        placeholderByDefault: deps.getPlaceholderByDefault?.() ?? false,
      }
      const effective = resolveEffectiveContextConfig({ rootDir, global: globalConfig })
      const args = parsed.value
      const isMutation = (
        args.action === 'create'
        || args.action === 'establish'
        || args.action === 'archive'
        || args.action === 'restore'
      ) && args.dryRun !== true

      if (isMutation) {
        const denied = await checkMutationPolicy({
          agent,
          action: args.action,
          rootDir,
          contextDir: effective.contextDir,
          archiveRootDir: effective.archiveRootDir,
          exec,
        })
        if (denied !== undefined) return denied
      }

      try {
        return await createContextContinuationService({
          rootDir,
          ...globalConfig,
          surface: 'tool',
        }).executeRecords(args, undefined, { signal: exec.signal })
      } catch (error) {
        if (exec.signal.aborted) throw error
        const domainError = toContextContinuationError(error)
        return failure(domainError.code, domainError.message)
      }
    },
  }
}
