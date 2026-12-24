/**
 * Root-agent `context_records` tool exposing `@miorin/file-based-context-continuation/node`
 * lifecycle operations bound to the plugin's live `contextDir` setting and the
 * calling session's local working directory.
 */

import { existsSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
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
  listTaskRecords,
  resolveContextPaths,
  type ArchiveTaskResult,
  type AuditReport,
  type CreateTaskResult,
  type EstablishTaskResult,
  type TaskRecordSummary,
} from '@miorin/file-based-context-continuation/node'
import { TOOL_NAME } from '../lib/dsh.js'

/** Narrow structural session shape checked for subagent exclusion. */
export interface SessionHeaderLike {
  readonly id?: string
  readonly cwd?: string
  readonly origin?: string
}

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
  readonly getWorkingDirectory: () => Pick<WorkingDirectoryService, 'ensure' | 'host'> | undefined
  readonly getSandboxPolicy: () => Pick<SandboxPolicyService, 'resolve'> | undefined
  readonly getApproval: () => Pick<ApprovalService, 'request'> | undefined
}

type ToolAction = 'list' | 'create' | 'establish' | 'archive' | 'audit'

interface ToolFailure {
  readonly ok: false
  readonly reason: string
  readonly message: string
}

type ToolValue =
  | { readonly ok: true; readonly action: 'list'; readonly contextDir: string; readonly records: readonly TaskRecordSummary[] }
  | ({ readonly ok: true; readonly action: 'create'; readonly contextDir: string } & CreateTaskResult)
  | ({ readonly ok: true; readonly action: 'establish'; readonly contextDir: string } & EstablishTaskResult)
  | ({ readonly ok: true; readonly action: 'archive'; readonly contextDir: string } & ArchiveTaskResult)
  | ({ readonly ok: true; readonly action: 'audit'; readonly contextDir: string } & AuditReport)
  | ToolFailure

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

function isRecord(value: unknown): value is Record<string, unknown> {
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

function canonicalizeNearest(absPath: string): string {
  let cursor = resolve(absPath)
  const tail: string[] = []
  while (!existsSync(cursor)) {
    const parent = dirname(cursor)
    if (parent === cursor) return resolve(absPath)
    tail.push(basename(cursor))
    cursor = parent
  }
  const realBase = realpathSync(cursor)
  return tail.length === 0 ? realBase : join(realBase, ...tail.reverse())
}

function isInsideOrEqual(root: string, target: string): boolean {
  if (root === target) return true
  const rel = relative(root, target)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function renderResult(_args: unknown, value: unknown): ContentBlock[] {
  if (!isRecord(value) || value.ok !== true) {
    const msg = isRecord(value) && typeof value.message === 'string'
      ? value.message
      : 'Context records call failed.'
    return [{ type: 'text', text: msg }]
  }
  const action = value.action as ToolAction
  switch (action) {
    case 'list': {
      const records = Array.isArray(value.records) ? value.records as TaskRecordSummary[] : []
      if (records.length === 0) {
        return [{ type: 'text', text: `No active context records under ${String(value.contextDir)}/.` }]
      }
      const lines = records.map((record) => {
        const flags = [
          record.status,
          record.hasPlaceholder ? 'placeholder' : '',
          record.scratchEntries > 0 ? `scratch=${record.scratchEntries}` : '',
        ].filter(Boolean).join(', ')
        return `- ${record.name}${flags ? ` [${flags}]` : ''} — ${record.title} (${record.files.length} file(s))`
      })
      return [{ type: 'text', text: `Active records under ${String(value.contextDir)}/:\n${lines.join('\n')}` }]
    }
    case 'create': {
      const prefix = value.dryRun ? '[dry-run] ' : ''
      const marker = typeof value.placeholderPath === 'string' ? ` (placeholder: ${value.placeholderPath})` : ''
      return [{ type: 'text', text: `${prefix}Created ${String(value.readmePath)}${marker}` }]
    }
    case 'establish': {
      const prefix = value.dryRun ? '[dry-run] ' : ''
      const notes = [
        value.hadPlaceholder ? 'removed .deadbeef' : 'no .deadbeef marker',
        value.updatedStatus ? 'status promoted' : 'status unchanged',
      ].join(', ')
      return [{ type: 'text', text: `${prefix}Established ${String(value.taskDir)} (${notes})` }]
    }
    case 'archive': {
      const prefix = value.dryRun ? '[dry-run] ' : ''
      const lines = [`${prefix}Archived ${String(value.source)} -> ${String(value.destination)} (${String(value.bucket)})`]
      const dropped = Array.isArray(value.droppedScratchEntries) ? value.droppedScratchEntries : []
      if (dropped.length > 0) lines.push(`Dropped ${dropped.length} scratch entry(ies).`)
      const refs = Array.isArray(value.externalReferences) ? value.externalReferences as { file: string; line: number }[] : []
      for (const ref of refs) {
        lines.push(`External reference: ${ref.file}:${ref.line} (update to ${String(value.destination)})`)
      }
      return [{ type: 'text', text: lines.join('\n') }]
    }
    case 'audit': {
      const duplicates = Array.isArray(value.duplicates) ? value.duplicates : []
      const scratch = Array.isArray(value.nonEmptyScratch) ? value.nonEmptyScratch : []
      const placeholders = Array.isArray(value.placeholders) ? value.placeholders : []
      return [{
        type: 'text',
        text: `Audit (${String(value.contextDir)}/): ${duplicates.length} duplicate(s), ${scratch.length} non-empty scratch dir(s), ${placeholders.length} placeholder warning(s).`,
      }]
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
      const writableRoots = [policy.workspaceRoot, ...(policy.additionalWritableRoots ?? [])].map(canonicalizeNearest)
      const allInside = touched.every((dir) => {
        const canon = canonicalizeNearest(dir)
        return writableRoots.some(root => isInsideOrEqual(root, canon))
      })
      if (allInside) return undefined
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
          description: 'Lifecycle operation to run against the configured context folder.',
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
          description: 'Write an empty .deadbeef placeholder marker on create.',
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
                placeholder: parsed.placeholder,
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
