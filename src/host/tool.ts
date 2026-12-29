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
  CONTEXT_RECORDS_PARAMETERS_SCHEMA,
  CONTEXT_RECORDS_TOOL_DESCRIPTION,
  LIST_RECORDS_SCOPES,
  countRecords,
  createContextContinuationService,
  formatContextResult,
  isPathWithinRoots,
  parseContextRecordsArgs,
  resolveContextPaths,
  resolveEffectiveContextConfig,
  toContextContinuationError,
  type ContextRecordsExecutionResult,
} from '@miorin/file-based-context-continuation/node'
import { TOOL_NAME, exceedsActiveThreshold } from '../lib/dsh.js'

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
  readonly getActiveWarningThreshold: () => number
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

type ToolValue = (ContextRecordsExecutionResult & { readonly activeWarning?: string }) | ToolFailure

async function withActiveWarning(
  result: ContextRecordsExecutionResult,
  threshold: number,
  rootDir: string,
  archiveRootDir: string | undefined,
  signal: AbortSignal,
): Promise<ToolValue> {
  if (threshold === 0) return result
  let active: number
  if (result.action === 'list' || result.action === 'search') {
    active = result.counts.active
  } else if ((result.action === 'create' || result.action === 'restore') && !result.dryRun) {
    // A failed advisory read must never turn a committed mutation into a failed tool call.
    try {
      const paths = resolveContextPaths({ rootDir, contextDir: result.contextDir, archiveRootDir })
      active = (await countRecords(paths, signal)).active
    } catch {
      return result
    }
  } else return result
  if (!exceedsActiveThreshold(active, threshold)) return result
  return {
    ...result,
    activeWarning: `Warning: ${active} active context records exceed the threshold of ${threshold}. `
      + 'If you have not mentioned this in this conversation, suggest archiving finished records. '
      + 'This warning does not authorize archiving.',
  }
}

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
  const text = formatContextResult(value as ContextRecordsExecutionResult).text
  return [{ type: 'text', text: typeof value.activeWarning === 'string' ? `${value.activeWarning}\n${text}` : text }]
}

const EXTERNAL_REF_SCHEMA: JsonSchemaNode = {
  type: 'object',
  additionalProperties: false,
  required: ['file', 'line'],
  properties: {
    file: { type: 'string' },
    line: { type: 'integer' },
  },
}

const ARCHIVE_BUCKET_SCHEMA: JsonSchemaNode = {
  type: 'string',
  enum: ['formal', 'deadbeef'],
}

const RECORD_SUMMARY_SCHEMA: JsonSchemaNode = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'title', 'state', 'taskDir', 'files', 'hasPlaceholder', 'scratchEntries'],
  properties: {
    name: { type: 'string' },
    title: { type: 'string' },
    status: { type: 'string' },
    state: { type: 'string', enum: ['active', 'archived'] },
    archiveBucket: ARCHIVE_BUCKET_SCHEMA,
    taskDir: { type: 'string' },
    readmePath: { type: 'string' },
    files: {
      type: 'array',
      items: { type: 'string' },
      description: 'Bounded breadth-first excerpt of durable files (depth <= 2, max 32 files).',
    },
    omittedFiles: {
      type: 'integer',
      description: 'Number of additional durable files omitted beyond files.',
    },
    omittedDirs: {
      type: 'array',
      items: { type: 'string' },
      description: 'Non-empty subdirectories skipped by depth, VCS, or build/cache bounds.',
    },
    omittedDirsTruncated: {
      type: 'boolean',
      const: true,
      description: 'True when more non-empty subdirectories were skipped beyond omittedDirs.',
    },
    hasPlaceholder: { type: 'boolean' },
    placeholderEstablished: { type: 'boolean', const: true },
    scratchEntries: { type: 'integer' },
  },
}

const SEARCH_MATCH_SCHEMA: JsonSchemaNode = {
  type: 'object',
  additionalProperties: false,
  required: ['file', 'line', 'preview'],
  properties: {
    file: { type: 'string' },
    line: { type: 'integer' },
    preview: { type: 'string' },
  },
}

const SEARCH_RECORD_HIT_SCHEMA: JsonSchemaNode = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'title', 'state', 'taskDir', 'files', 'hasPlaceholder', 'scratchEntries', 'matches'],
  properties: {
    ...RECORD_SUMMARY_SCHEMA.properties,
    matches: {
      type: 'array',
      items: SEARCH_MATCH_SCHEMA,
      description: 'Up to 3 line-level excerpt matches for this record.',
    },
  },
}

const COUNTS_SCHEMA: JsonSchemaNode = {
  type: 'object',
  additionalProperties: false,
  required: ['active', 'archivedFormal', 'archivedDeadbeef'],
  properties: {
    active: { type: 'integer' },
    archivedFormal: { type: 'integer' },
    archivedDeadbeef: { type: 'integer' },
  },
}

const OUTPUT_SCHEMA: JsonSchemaNode = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['ok', 'action', 'contextDir', 'archiveDir', 'scope', 'includeDeadbeef', 'counts', 'total', 'offset', 'limit', 'records'],
      properties: {
        ok: { type: 'boolean', const: true },
        action: { type: 'string', const: 'list' },
        activeWarning: { type: 'string' },
        contextDir: { type: 'string' },
        archiveDir: { type: 'string' },
        scope: { type: 'string', enum: [...LIST_RECORDS_SCOPES] },
        includeDeadbeef: { type: 'boolean' },
        counts: COUNTS_SCHEMA,
        total: { type: 'integer' },
        offset: { type: 'integer' },
        limit: { type: 'integer' },
        nextOffset: { type: 'integer' },
        records: { type: 'array', items: RECORD_SUMMARY_SCHEMA },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['ok', 'action', 'contextDir', 'archiveDir', 'query', 'scope', 'includeDeadbeef', 'counts', 'total', 'offset', 'limit', 'records'],
      properties: {
        ok: { type: 'boolean', const: true },
        action: { type: 'string', const: 'search' },
        activeWarning: { type: 'string' },
        contextDir: { type: 'string' },
        archiveDir: { type: 'string' },
        query: { type: 'string' },
        scope: { type: 'string', enum: [...LIST_RECORDS_SCOPES] },
        includeDeadbeef: { type: 'boolean' },
        counts: COUNTS_SCHEMA,
        total: { type: 'integer' },
        offset: { type: 'integer' },
        limit: { type: 'integer' },
        nextOffset: { type: 'integer' },
        records: { type: 'array', items: SEARCH_RECORD_HIT_SCHEMA },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['ok', 'action', 'contextDir', 'name', 'taskDir', 'readmePath', 'dryRun'],
      properties: {
        ok: { type: 'boolean', const: true },
        action: { type: 'string', const: 'create' },
        activeWarning: { type: 'string' },
        contextDir: { type: 'string' },
        name: { type: 'string' },
        taskDir: { type: 'string' },
        readmePath: { type: 'string' },
        placeholderPath: { type: 'string' },
        dryRun: { type: 'boolean' },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['ok', 'action', 'contextDir', 'name', 'taskDir', 'placeholderPath', 'hadPlaceholder', 'updatedStatus', 'dryRun'],
      properties: {
        ok: { type: 'boolean', const: true },
        action: { type: 'string', const: 'establish' },
        contextDir: { type: 'string' },
        name: { type: 'string' },
        taskDir: { type: 'string' },
        readmePath: { type: 'string' },
        placeholderPath: { type: 'string' },
        hadPlaceholder: { type: 'boolean' },
        updatedStatus: { type: 'boolean' },
        dryRun: { type: 'boolean' },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: [
        'ok',
        'action',
        'contextDir',
        'name',
        'source',
        'destination',
        'bucket',
        'establishedPlaceholder',
        'forcedPlaceholder',
        'droppedScratchEntries',
        'externalReferences',
        'dryRun',
      ],
      properties: {
        ok: { type: 'boolean', const: true },
        action: { type: 'string', const: 'archive' },
        contextDir: { type: 'string' },
        name: { type: 'string' },
        source: { type: 'string' },
        destination: { type: 'string' },
        bucket: ARCHIVE_BUCKET_SCHEMA,
        establishedPlaceholder: { type: 'boolean' },
        forcedPlaceholder: { type: 'boolean' },
        droppedScratchEntries: { type: 'array', items: { type: 'string' } },
        externalReferences: { type: 'array', items: EXTERNAL_REF_SCHEMA },
        dryRun: { type: 'boolean' },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: [
        'ok',
        'action',
        'contextDir',
        'name',
        'source',
        'destination',
        'bucket',
        'establishedPlaceholder',
        'externalReferences',
        'dryRun',
      ],
      properties: {
        ok: { type: 'boolean', const: true },
        action: { type: 'string', const: 'restore' },
        activeWarning: { type: 'string' },
        contextDir: { type: 'string' },
        name: { type: 'string' },
        source: { type: 'string' },
        destination: { type: 'string' },
        bucket: ARCHIVE_BUCKET_SCHEMA,
        establishedPlaceholder: { type: 'boolean' },
        externalReferences: { type: 'array', items: EXTERNAL_REF_SCHEMA },
        dryRun: { type: 'boolean' },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['ok', 'action', 'contextDir', 'duplicates', 'nonEmptyScratch', 'placeholders'],
      properties: {
        ok: { type: 'boolean', const: true },
        action: { type: 'string', const: 'audit' },
        contextDir: { type: 'string' },
        duplicates: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'taskDir', 'archiveDir'],
            properties: {
              name: { type: 'string' },
              taskDir: { type: 'string' },
              archiveDir: { type: 'string' },
            },
          },
        },
        nonEmptyScratch: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'scratchDir', 'entries'],
            properties: {
              name: { type: 'string' },
              scratchDir: { type: 'string' },
              entries: { type: 'array', items: { type: 'string' } },
            },
          },
        },
        placeholders: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'taskDir', 'assessment'],
            properties: {
              name: { type: 'string' },
              taskDir: { type: 'string' },
              assessment: {
                type: 'object',
                additionalProperties: false,
                required: ['looksLikePlaceholder', 'substantiveLines', 'substantiveChars', 'completedCheckboxes', 'extraFiles', 'reasons'],
                properties: {
                  looksLikePlaceholder: { type: 'boolean' },
                  substantiveLines: { type: 'integer' },
                  substantiveChars: { type: 'integer' },
                  completedCheckboxes: { type: 'integer' },
                  extraFiles: { type: 'array', items: { type: 'string' } },
                  extraFilesTruncated: { type: 'boolean', const: true },
                  reasons: { type: 'array', items: { type: 'string' } },
                },
              },
            },
          },
        },
      },
    },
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
    description: CONTEXT_RECORDS_TOOL_DESCRIPTION,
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
        case 'search':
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
        const result = await createContextContinuationService({
          rootDir,
          ...globalConfig,
          surface: 'tool',
        }).executeRecords(args, undefined, { signal: exec.signal })
        return withActiveWarning(result, deps.getActiveWarningThreshold(), rootDir, effective.archiveRootDir, exec.signal)
      } catch (error) {
        if (exec.signal.aborted) throw error
        const domainError = toContextContinuationError(error)
        return failure(domainError.code, domainError.message)
      }
    },
  }
}
