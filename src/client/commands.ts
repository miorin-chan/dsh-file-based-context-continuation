/**
 * Registers the localized `/context-branch` client slash command via
 * `commandUi` (`popupSelect`) plus exact-match argument claiming via
 * `inputTriggers` so both picker selection and `/context-branch <record>`
 * reuse the owner fetch route and shared `branch()` action.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { CommandUiContract, SelectOption } from '@deepseek-ai/dsh-client-ui-commands/client'
import type { CommandClaim, InputTriggerServiceContract } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { resolveOpeningText, type MatchedContextFile } from '@miorin/file-based-context-switching/core'
import { BRANCH_COMMAND_NAME, ENTRY_ID, RECORDS_API_PATH } from '../lib/dsh.js'
import type { createBranchFromContextFilesAction } from './branch.js'
import { ContextBranchIcon } from './icon.js'
import { namespace } from './locales.js'

const COMMAND_TOKEN = `/${BRANCH_COMMAND_NAME}`

interface RecordRow {
  readonly name: string
  readonly title: string
  readonly files: readonly string[]
  readonly hasPlaceholder: boolean
}

export interface CommandConfigSnapshot {
  readonly contextDir: string
  readonly openingTemplate: string
  readonly hasOpeningOverride: boolean
}

export interface ContextBranchCommandDeps {
  readonly locale: Pick<LocaleRuntime, 'bind'>
  readonly sessions: Pick<ISessions, 'subagentAddress' | 'sessionOf' | 'binding'>
  readonly commandUi: Pick<CommandUiContract, 'register' | 'dismiss'>
  readonly inputTriggers: Pick<InputTriggerServiceContract, 'registerSource'>
  readonly effect: Context['effect']
  readonly getConfig: () => CommandConfigSnapshot
  readonly branch: ReturnType<typeof createBranchFromContextFilesAction>
  readonly fetchImpl?: typeof fetch
}

function isRecordRow(value: unknown): value is RecordRow {
  return typeof value === 'object'
    && value !== null
    && typeof (value as { name?: unknown }).name === 'string'
    && typeof (value as { title?: unknown }).title === 'string'
    && Array.isArray((value as { files?: unknown }).files)
    && typeof (value as { hasPlaceholder?: unknown }).hasPlaceholder === 'boolean'
}

function isMatchedFile(value: unknown): value is MatchedContextFile {
  return typeof value === 'object'
    && value !== null
    && typeof (value as { path?: unknown }).path === 'string'
    && typeof (value as { subpath?: unknown }).subpath === 'string'
    && typeof (value as { label?: unknown }).label === 'string'
    && typeof (value as { mention?: unknown }).mention === 'string'
}

/** Register `/context-branch` picker and parameterized direct-entry input trigger. */
export function registerContextBranchCommand(deps: ContextBranchCommandDeps): void {
  const lifetime = new AbortController()
  const t = deps.locale.bind(namespace)
  const doFetch = deps.fetchImpl ?? fetch

  const isBranchable = (sessionId: SessionId): boolean => {
    if (lifetime.signal.aborted) return false
    const addr = deps.sessions.subagentAddress(sessionId)
    return addr === undefined || addr.mode === 'continuable'
  }

  async function post(body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const abort = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal
    let response: Response
    try {
      response = await doFetch(RECORDS_API_PATH, {
        method: 'POST',
        signal: abort,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    } catch {
      abort.throwIfAborted()
      throw new Error(t('commandLoadFailed'))
    }
    abort.throwIfAborted()
    let data: unknown
    try {
      data = await response.json()
    } catch {
      throw new Error(t('commandLoadFailed'))
    }
    abort.throwIfAborted()
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      throw new Error(t('commandLoadFailed'))
    }
    return data as Record<string, unknown>
  }

  async function loadOptions(sessionId: SessionId, signal: AbortSignal): Promise<readonly SelectOption[]> {
    const data = await post({ action: 'list', sessionId }, signal)
    if (data.ok !== true || !Array.isArray(data.records)) {
      throw new Error(t('commandLoadFailed'))
    }
    const rows = data.records.filter(isRecordRow)
    return rows.map((record) => {
      const detailParts = [
        record.name,
        t('recordFilesCount', { n: record.files.length }),
        record.hasPlaceholder ? t('recordPlaceholderTag') : undefined,
      ].filter((part): part is string => part !== undefined && part !== '')
      return {
        id: record.name,
        label: record.title,
        detail: detailParts.join(' · '),
      }
    })
  }

  async function handoffAndBranch(sessionId: SessionId, task: string, signal?: AbortSignal): Promise<void> {
    if (!isBranchable(sessionId)) throw new Error(t('commandUnavailable'))
    const data = await post({ action: 'handoff', sessionId, task }, signal)
    if (data.ok !== true) {
      if (data.reason === 'not-found') throw new Error(t('commandNotFound', { task }))
      throw new Error(t('commandLoadFailed'))
    }
    const files = Array.isArray(data.files) ? data.files.filter(isMatchedFile) : []
    if (files.length === 0) throw new Error(t('commandEmptyFiles'))
    const cfg = deps.getConfig()
    const openingText = resolveOpeningText({
      contextDir: typeof data.contextDir === 'string' ? data.contextDir : cfg.contextDir,
      configuredOpening: cfg.openingTemplate,
      hasOpeningOverride: cfg.hasOpeningOverride,
      localizedDefaultOpening: t('defaultOpening'),
    })
    const ok = await deps.branch({
      sourceSessionId: sessionId,
      files,
      openingText,
      archiveSource: false,
      branchFailedText: t('branchFailed'),
      archiveFailedText: t('archiveFailed'),
    })
    if (!ok) throw new Error(t('branchFailed'))
  }

  deps.effect(() => {
    const dispose = deps.commandUi.register({
      name: BRANCH_COMMAND_NAME,
      icon: ContextBranchIcon,
      label: () => t('commandLabel'),
      description: () => t('commandDescription'),
      available: ({ sessionId }) => isBranchable(sessionId),
      ui: {
        kind: 'popupSelect',
        searchLabels: () => ({
          placeholder: t('pickerPlaceholder'),
          empty: t('pickerEmpty'),
          noResults: t('pickerNoResults'),
        }),
        options: ({ sessionId }, signal) => loadOptions(sessionId, signal),
        async onSelect(option, { sessionId }) {
          await handoffAndBranch(sessionId, option.id)
        },
      },
    })
    return () => {
      lifetime.abort()
      deps.commandUi.dismiss(BRANCH_COMMAND_NAME)
      dispose()
    }
  }, `${ENTRY_ID}: command picker`)

  function claim(sessionId: SessionId): CommandClaim {
    return {
      name: BRANCH_COMMAND_NAME,
      token: `${COMMAND_TOKEN} `,
      hint: t('commandHint'),
      async submit(args, actx, attachments) {
        if (attachments.length > 0) return { kind: 'error', text: t('commandAttachmentsUnsupported') }
        const task = args.trim()
        if (task === '' || /\s/u.test(task)) return { kind: 'error', text: t('commandInvalidArg') }
        const session = deps.sessions.sessionOf(actx)
        if (session === undefined || deps.sessions.binding(sessionId)?.session !== session || lifetime.signal.aborted) {
          return { kind: 'error', text: t('commandUnavailable') }
        }
        try {
          await handoffAndBranch(sessionId, task)
          return { kind: 'success', text: t('commandSuccess') }
        } catch (error) {
          return { kind: 'error', text: error instanceof Error ? error.message : t('branchFailed') }
        }
      },
    }
  }

  deps.effect(() => deps.inputTriggers.registerSource({
    trigger: '/',
    name: ENTRY_ID,
    candidates: async () => [],
    onPick: () => undefined,
    matchSpace: ({ sessionId }, token) => (token === COMMAND_TOKEN ? { claim: claim(sessionId) } : undefined),
    matchClaim: async ({ sessionId }, token) => (token === COMMAND_TOKEN ? claim(sessionId) : undefined),
    async matchEnter({ sessionId }, line, signal, envelope) {
      if (line === COMMAND_TOKEN && !isBranchable(sessionId)) throw new Error(t('commandUnavailable'))
      if (!line.startsWith(COMMAND_TOKEN) || !/^\s/u.test(line.slice(COMMAND_TOKEN.length))) return undefined
      signal.throwIfAborted()
      if (envelope.attachments) throw new Error(t('commandAttachmentsUnsupported'))
      return { claim: claim(sessionId) }
    },
  }), `${ENTRY_ID}: command arguments`)
}
