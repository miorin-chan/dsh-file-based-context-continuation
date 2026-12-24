/**
 * Root-agent `context_records` tool exposing `@miorin/file-based-context-continuation/node`
 * lifecycle operations bound to the plugin's live `contextDir` setting and the
 * calling session's local working directory.
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { SandboxPolicyService } from '@deepseek-ai/dsh-sandbox-policy'
import type { JsonSchemaNode, ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ApprovalOutcome, ApprovalService } from '@deepseek-ai/dsh-user-approval'
import type { WorkingDirectoryService } from '@deepseek-ai/dsh-working-directory'
import {
  archiveTaskRecord,
  auditTaskRecords,
  createTaskRecord,
  establishTaskRecord,
  isPathWithinRoots,
  listTaskRecords,
  resolveContextPaths,
  type ArchiveTaskResult,
  type AuditReport,
  type CreateTaskResult,
  type EstablishTaskResult,
  type TaskRecordSummary,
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

type ToolSuccess =
  | { readonly ok: true; readonly action: 'list'; readonly contextDir: string; readonly records: readonly TaskRecordSummary[] }
  | ({ readonly ok: true; readonly action: 'create'; readonly contextDir: string } & CreateTaskResult)
  | ({ readonly ok: true; readonly action: 'establish'; readonly contextDir: string } & EstablishTaskResult)
  | ({ readonly ok: true; readonly action: 'archive'; readonly contextDir: string } & ArchiveTaskResult)
  | ({ readonly ok: true; readonly action: 'audit'; readonly contextDir: string } & AuditReport)

type ToolValue = ToolSuccess | ToolFailure

type ParsedArgs =
  | { readonly ok: true; readonly action: 'list' | 'audit' }
  | {
    readonly ok: true
    readonly action: 'create'
    readonly slug: string
    readonly title?: string
    readonly date?: string
    readonly placeholder?: boolean
    readonly dryRun?: boolean
  }
  | { readonly ok: true; readonly action: 'establish'; readonly task: string; readonly dryRun?: boolean }
  | {
    readonly ok: true
    readonly action: 'archive'
    readonly task: string
    readonly dropScratch?: boolean
    readonly forcePlaceholder?: boolean
    readonly dryRun?: boolean
  }
  | { readonly ok: false; readonly failure: ToolFailure }

function failure(reason: string, message: string): ToolFailure {
  return { ok: false, reason, message }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function optionalString(obj: Record<string, unknown>, key: string): string | undefined {
  const value = obj[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`"${key}" must be a string.`)
  return value
}

function optionalBoolean(obj: Record<string, unknown>, key: string): boolean | undefined {
  const value = obj[key]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw new Error(`"${key}" must be a boolean.`)
  return value
}

function parseArgs(raw: unknown): ParsedArgs {
  if (!isRecord(raw)) {
    return { ok: false, failure: failure('invalid-arguments', 'Arguments must be an object.') }
  }
  const action = raw.action
  try {
    switch (action) {
      case 'list':
      case 'audit':
        return { ok: true, action }
      case 'create': {
        const slug = optionalString(raw, 'slug')?.trim()
        if (!slug) {
          return { ok: false, failure: failure('invalid-arguments', 'create requires a non-empty "slug".') }
        }
        return {
          ok: true,
          action,
          slug,
          title: optionalString(raw, 'title'),
          date: optionalString(raw, 'date'),
          placeholder: optionalBoolean(raw, 'placeholder'),
          dryRun: optionalBoolean(raw, 'dryRun'),
        }
      }
      case 'establish': {
        const task = optionalString(raw, 'task')?.trim()
        if (!task) {
          return { ok: false, failure: failure('invalid-arguments', 'establish requires a non-empty "task".') }
        }
        return {
          ok: true,
          action,
          task,
          dryRun: optionalBoolean(raw, 'dryRun'),
        }
      }
      case 'archive': {
        const task = optionalString(raw, 'task')?.trim()
        if (!task) {
          return { ok: false, failure: failure('invalid-arguments', 'archive requires a non-empty "task".') }
        }
        return {
          ok: true,
          action,
          task,
          dropScratch: optionalBoolean(raw, 'dropScratch'),
          forcePlaceholder: optionalBoolean(raw, 'forcePlaceholder'),
          dryRun: optionalBoolean(raw, 'dryRun'),
        }
      }
      default:
        return {
          ok: false,
          failure: failure('invalid-arguments', 'action must be "list", "create", "establish", "archive", or "audit".'),
        }
    }
  } catch (error) {
    return { ok: false, failure: failure('invalid-arguments', error instanceof Error ? error.message : String(error)) }
  }
}

function renderResult(_args: unknown, value: unknown): ContentBlock[] {
  if (!isRecord(value) || value.ok !== true) {
    const msg = isRecord(value) && typeof value.message === 'string'
      ? value.message
      : 'Context records call failed.'
    return [{ type: 'text', text: msg }]
  }
  const result = value as ToolSuccess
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
      if (result.placeholderPath !== undefined) {
        lines.push(
          `Next: keep .deadbeef while exploring; call context_records {"action":"establish","task":${JSON.stringify(result.name)}} once active work is confirmed, or {"action":"archive","task":${JSON.stringify(result.name)}} to route an unestablished placeholder into deadbeef/.`,
        )
      }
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
    action: { type: 'string', enum: ['list', 'create', 'establish', 'archive', 'audit'] },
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
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'create', 'establish', 'archive', 'audit'],
          description: 'Lifecycle action: list active records, create a dated record, establish a confirmed .deadbeef placeholder, archive a completed or unestablished record, or audit duplicates/scratch/placeholders.',
        },
        slug: {
          type: 'string',
          description: 'ASCII kebab-case slug without a YYYY-MM-DD prefix. Required for create.',
        },
        title: {
          type: 'string',
          description: 'Optional display title for create.',
        },
        date: {
          type: 'string',
          description: 'Optional YYYY-MM-DD calendar date for create (defaults to local today).',
        },
        placeholder: {
          type: 'boolean',
          description: 'Write an empty .deadbeef placeholder marker on create. When omitted, follows the plugin placeholderByDefault setting.',
        },
        task: {
          type: 'string',
          description: 'Dated record name, active slug, or path under the context folder. Required for establish and archive.',
        },
        dropScratch: {
          type: 'boolean',
          description: 'Allow archive to remove non-empty scratch/ contents.',
        },
        forcePlaceholder: {
          type: 'boolean',
          description: 'Allow archive to route a heavy .deadbeef directory into deadbeef/.',
        },
        dryRun: {
          type: 'boolean',
          description: 'Preview create, establish, or archive without modifying disk.',
        },
      },
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: renderResult,
    },
    isConcurrencySafe(raw: unknown): boolean {
      const parsed = parseArgs(raw)
      if (!parsed.ok) return true
      switch (parsed.action) {
        case 'list':
        case 'audit':
          return true
        case 'create':
        case 'establish':
        case 'archive':
          return parsed.dryRun === true
      }
    },
    presentCall(raw: unknown) {
      const parsed = parseArgs(raw)
      if (!parsed.ok) return undefined
      switch (parsed.action) {
        case 'list': return { card: 'generic', title: 'List context records', kind: 'read' }
        case 'audit': return { card: 'generic', title: 'Audit context records', kind: 'read' }
        case 'create': return { card: 'generic', title: `Create record: ${parsed.slug}`, kind: 'edit' }
        case 'establish': return { card: 'generic', title: `Establish record: ${parsed.task}`, kind: 'edit' }
        case 'archive': return { card: 'generic', title: `Archive record: ${parsed.task}`, kind: 'move' }
      }
    },
    async execute(raw: unknown, exec: ToolRunContext): Promise<ToolValue> {
      const parsed = parseArgs(raw)
      if (!parsed.ok) return parsed.failure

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
      const isMutation = (parsed.action === 'create' || parsed.action === 'establish' || parsed.action === 'archive')
        && parsed.dryRun !== true

      if (isMutation) {
        const denied = await checkMutationPolicy({
          agent,
          action: parsed.action,
          rootDir,
          contextDir,
          exec,
        })
        if (denied !== undefined) return denied
      }

      try {
        switch (parsed.action) {
          case 'list':
            return {
              ok: true,
              action: 'list',
              contextDir,
              records: listTaskRecords({ rootDir, contextDir }),
            }
          case 'audit':
            return {
              ok: true,
              action: 'audit',
              contextDir,
              ...auditTaskRecords({ rootDir, contextDir }),
            }
          case 'create':
            return {
              ok: true,
              action: 'create',
              contextDir,
              ...createTaskRecord({
                rootDir,
                contextDir,
                slug: parsed.slug,
                title: parsed.title,
                date: parsed.date,
                placeholder: parsed.placeholder ?? deps.getPlaceholderByDefault?.() ?? false,
                dryRun: parsed.dryRun,
              }),
            }
          case 'establish':
            return {
              ok: true,
              action: 'establish',
              contextDir,
              ...establishTaskRecord({
                rootDir,
                contextDir,
                task: parsed.task,
                dryRun: parsed.dryRun,
              }),
            }
          case 'archive':
            return {
              ok: true,
              action: 'archive',
              contextDir,
              ...archiveTaskRecord({
                rootDir,
                contextDir,
                task: parsed.task,
                dropScratch: parsed.dropScratch,
                forcePlaceholder: parsed.forcePlaceholder,
                dryRun: parsed.dryRun,
              }),
            }
        }
      } catch (error) {
        if (exec.signal.aborted) throw error
        return failure('operation-failed', error instanceof Error ? error.message : String(error))
      }
    },
  }
}
