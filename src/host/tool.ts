/**
 * Root-agent `context_records` tool reusing the shared parser, schema, and
 * executor from `@miorin/file-based-context-continuation/node`, bound to the
 * plugin's live `contextDir` setting and DSH sandbox/approval policies.
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import type { JsonSchemaNode, ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ApprovalOutcome, ApprovalService } from '@deepseek-ai/dsh-user-approval'
import type { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'
import {
  CONTEXT_RECORDS_ACTIONS,
  CONTEXT_RECORDS_PARAMETERS_SCHEMA,
  executeContextRecords,
  isPathWithinRoots,
  parseContextRecordsArgs,
  resolveContextPaths,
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
  readonly getContextDir: () => string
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

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function renderResult(_args: unknown, value: unknown): ContentBlock[] {
  if (!isRecord(value) || value.ok !== true) {
    const msg = isRecord(value) && typeof value.message === 'string'
      ? value.message
      : 'Context records call failed.'
    return [{ type: 'text', text: msg }]
  }
  const result = value as ContextRecordsExecutionResult
  switch (result.action) {
    case 'list': {
      if (result.records.length === 0) {
        return [{ type: 'text', text: `No active context records under ${result.contextDir}/.` }]
      }
      const lines = result.records.map((record) => {
        const flags = [
          record.status,
          record.hasPlaceholder ? 'placeholder' : '',
          record.scratchEntries > 0 ? `scratch=${record.scratchEntries}` : '',
        ].filter(Boolean).join(', ')
        return `- ${record.name}${flags ? ` [${flags}]` : ''} — ${record.title} (${record.files.length} file(s))`
      })
      return [{ type: 'text', text: `Active records under ${result.contextDir}/:\n${lines.join('\n')}` }]
    }
    case 'create': {
      const prefix = result.dryRun ? '[dry-run] ' : ''
      const marker = result.placeholderPath !== undefined ? ` (placeholder: ${result.placeholderPath})` : ''
      const lines = [`${prefix}Created ${result.readmePath}${marker}`]
      if (result.nextStep !== undefined) lines.push(`Next: ${result.nextStep}`)
      return [{ type: 'text', text: lines.join('\n') }]
    }
    case 'establish': {
      const prefix = result.dryRun ? '[dry-run] ' : ''
      const notes = [
        result.hadPlaceholder ? 'removed .deadbeef' : 'no .deadbeef marker',
        result.updatedStatus ? 'status promoted' : 'status unchanged',
      ].join(', ')
      return [{ type: 'text', text: `${prefix}Established ${result.taskDir} (${notes})` }]
    }
    case 'archive': {
      const prefix = result.dryRun ? '[dry-run] ' : ''
      const lines = [`${prefix}Archived ${result.source} -> ${result.destination} (${result.bucket})`]
      if (result.droppedScratchEntries.length > 0) {
        lines.push(`Dropped ${result.droppedScratchEntries.length} scratch entry(ies).`)
      }
      for (const ref of result.externalReferences) {
        lines.push(`External reference: ${ref.file}:${ref.line} (update to ${result.destination})`)
      }
      return [{ type: 'text', text: lines.join('\n') }]
    }
    case 'audit': {
      const lines = [
        `Audit (${result.contextDir}/): ${result.duplicates.length} duplicate(s), ${result.nonEmptyScratch.length} non-empty scratch dir(s), ${result.placeholders.length} placeholder warning(s).`,
      ]
      for (const dup of result.duplicates) {
        lines.push(`- duplicate: ${dup.taskDir} also exists at ${dup.archiveDir}`)
      }
      for (const item of result.nonEmptyScratch) {
        lines.push(`- non-empty scratch: ${item.scratchDir} (${item.entries.length} entries: ${item.entries.slice(0, 5).join(', ')}${item.entries.length > 5 ? `, +${item.entries.length - 5} more` : ''})`)
      }
      for (const item of result.placeholders) {
        const state = item.assessment.looksLikePlaceholder
          ? `unestablished (${item.assessment.substantiveLines} line(s), ${item.assessment.substantiveChars} char(s) beyond template)`
          : `established: ${item.assessment.reasons.join('; ')}`
        lines.push(`- placeholder: ${item.taskDir} (${state})`)
      }
      return [{ type: 'text', text: lines.join('\n') }]
    }
  }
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
    readonly action: 'create' | 'establish' | 'archive'
    readonly rootDir: string
    readonly contextDir: string
    readonly exec: ToolRunContext
  }): Promise<ToolFailure | undefined> {
    const policyService = deps.getSandboxPolicy()
    if (policyService === undefined) return undefined

    const policy = policyService.resolve({
      session: params.agent.session,
      ...(params.exec.parent !== undefined ? { parent: params.exec.parent.token } : {}),
    })
    if (policy.mode === 'danger-full-access') return undefined

    const paths = resolveContextPaths({ rootDir: params.rootDir, contextDir: params.contextDir })
    const touched = params.action === 'archive'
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
    description: 'Manage dated working-record directories in the configured context folder (list, create, establish, archive, or audit).',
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

      const contextDir = deps.getContextDir()
      const args = parsed.value
      const isMutation = (args.action === 'create' || args.action === 'establish' || args.action === 'archive')
        && args.dryRun !== true

      if (isMutation) {
        const denied = await checkMutationPolicy({
          agent,
          action: args.action,
          rootDir,
          contextDir,
          exec,
        })
        if (denied !== undefined) return denied
      }

      try {
        return executeContextRecords(args, {
          rootDir,
          contextDir,
          placeholderByDefault: deps.getPlaceholderByDefault?.() ?? false,
        })
      } catch (error) {
        if (exec.signal.aborted) throw error
        return failure('operation-failed', error instanceof Error ? error.message : String(error))
      }
    },
  }
}
