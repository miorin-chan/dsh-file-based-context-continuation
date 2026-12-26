/**
 * Registers the localized `/context-continue` client slash command via
 * `commandUi` (`popupSelect`) plus exact-match argument claiming via
 * `inputTriggers` so both picker selection and `/context-continue <record>`
 * reuse the owner fetch route and shared `continueFromContext()` action.
 *
 * Restricted strictly to root sessions running on the local execution host.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { CommandUiContract, SelectOption } from '@deepseek-ai/dsh-client-ui-commands/client'
import type { CommandClaim, InputTriggerServiceContract } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { CONTINUE_COMMAND_NAME, ENTRY_ID } from '../lib/dsh.js'
import {
  isMatchedTarget,
  postContextRecordsRoute,
  readActiveLocale,
  type ActiveLocaleReader,
  type createContinueFromContextAction,
} from './continue.js'
import { ContextContinueIcon } from './icon.js'
import { namespace } from './locales.js'

const COMMAND_TOKEN = `/${CONTINUE_COMMAND_NAME}`
const PICKER_ARCHIVED_LIMIT = 20

interface RecordRow {
  readonly name: string
  readonly title: string
  readonly state?: 'active' | 'archived'
  readonly files: readonly string[]
  readonly hasPlaceholder: boolean
}

/** Live client mirror of the Host configuration fields needed before click-time verification. */
export interface ConfigMirrorSnapshot {
  readonly contextDir: string
  readonly placeholderByDefault: boolean
}

export interface ContextContinueCommandDeps {
  readonly locale: Pick<LocaleRuntime, 'bind'> & ActiveLocaleReader
  readonly sessions: Pick<ISessions, 'subagentAddress' | 'sessionOf' | 'binding'>
  readonly commandUi: Pick<CommandUiContract, 'register' | 'dismiss'>
  readonly inputTriggers: Pick<InputTriggerServiceContract, 'registerSource'>
  readonly effect: Context['effect']
  readonly continueFromContext: ReturnType<typeof createContinueFromContextAction>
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

/** Register `/context-continue` picker and parameterized direct-entry input trigger. */
export function registerContextContinueCommand(deps: ContextContinueCommandDeps): void {
  const lifetime = new AbortController()
  const t = deps.locale.bind(namespace)
  const doFetch = deps.fetchImpl ?? fetch

  const isAvailableSession = (sessionId: SessionId): boolean => {
    if (lifetime.signal.aborted) return false
    if (deps.sessions.subagentAddress(sessionId) !== undefined) return false
    const session = deps.sessions.binding(sessionId)?.session
    const remoteHost = session?.projections?.faceOf?.('workingDirectoryHost')?.getSnapshot()
    return remoteHost === undefined || remoteHost === null
  }

  async function post(body: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const abort = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal
    return postContextRecordsRoute(doFetch, body, abort, t('commandLoadFailed'))
  }

  async function loadOptions(sessionId: SessionId, signal: AbortSignal): Promise<readonly SelectOption[]> {
    const data = await post({ action: 'list', sessionId, scope: 'all', limit: PICKER_ARCHIVED_LIMIT }, signal)
    if (data.ok !== true || !Array.isArray(data.records)) {
      throw new Error(t('commandLoadFailed'))
    }
    const rows = [...data.records.filter(isRecordRow)].sort((a, b) => {
      const aArchived = a.state === 'archived' ? 1 : 0
      const bArchived = b.state === 'archived' ? 1 : 0
      return aArchived !== bArchived ? aArchived - bArchived : b.name.localeCompare(a.name)
    })
    return rows.map((record) => {
      const detailParts = [
        record.name,
        record.state === 'archived' ? t('recordArchivedTag') : undefined,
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

  async function handoffAndContinue(sessionId: SessionId, task: string, signal?: AbortSignal): Promise<void> {
    if (!isAvailableSession(sessionId)) throw new Error(t('commandUnavailable'))
    const locale = readActiveLocale(deps.locale)
    const data = await post({ action: 'handoff', sessionId, task, ...(locale !== undefined ? { locale } : {}) }, signal)
    if (data.ok !== true) {
      if (data.reason === 'not-found') throw new Error(t('commandNotFound', { task }))
      throw new Error(t('commandLoadFailed'))
    }
    const targets = Array.isArray(data.targets) ? data.targets.filter(isMatchedTarget) : []
    if (targets.length === 0) throw new Error(t('commandEmptyTargets'))
    const openingText = typeof data.openingText === 'string' ? data.openingText : ''
    const ok = await deps.continueFromContext({
      sourceSessionId: sessionId,
      targets,
      openingText,
      archiveSource: false,
      continueFailedText: t('continueFailed'),
      archiveFailedText: t('archiveFailed'),
    })
    if (!ok) throw new Error(t('continueFailed'))
  }

  deps.effect(() => {
    const dispose = deps.commandUi.register({
      name: CONTINUE_COMMAND_NAME,
      icon: ContextContinueIcon,
      label: () => t('commandLabel'),
      description: () => t('commandDescription'),
      available: ({ sessionId }) => isAvailableSession(sessionId),
      ui: {
        kind: 'popupSelect',
        searchLabels: () => ({
          placeholder: t('pickerPlaceholder'),
          empty: t('pickerEmpty'),
          noResults: t('pickerNoResults'),
        }),
        options: ({ sessionId }, signal) => loadOptions(sessionId, signal),
        async onSelect(option, { sessionId }) {
          await handoffAndContinue(sessionId, option.id)
        },
      },
    })
    return () => {
      lifetime.abort()
      deps.commandUi.dismiss(CONTINUE_COMMAND_NAME)
      dispose()
    }
  }, `${ENTRY_ID}: command picker`)

  function claim(sessionId: SessionId): CommandClaim {
    return {
      name: CONTINUE_COMMAND_NAME,
      token: `${COMMAND_TOKEN} `,
      hint: t('commandHint'),
      async submit(args, actx, attachments) {
        if (attachments.length > 0) return { kind: 'error', text: t('commandAttachmentsUnsupported') }
        const task = args.trim()
        if (task === '' || /\s/u.test(task)) return { kind: 'error', text: t('commandInvalidArg') }
        const session = deps.sessions.sessionOf(actx)
        if (session === undefined || deps.sessions.binding(sessionId)?.session !== session || !isAvailableSession(sessionId)) {
          return { kind: 'error', text: t('commandUnavailable') }
        }
        try {
          await handoffAndContinue(sessionId, task)
          return { kind: 'success', text: t('commandSuccess') }
        } catch (error) {
          return { kind: 'error', text: error instanceof Error ? error.message : t('continueFailed') }
        }
      },
    }
  }

  deps.effect(() => deps.inputTriggers.registerSource({
    trigger: '/',
    name: ENTRY_ID,
    candidates: async () => [],
    onPick: () => undefined,
    matchSpace: ({ sessionId }, token) => (token === COMMAND_TOKEN && isAvailableSession(sessionId) ? { claim: claim(sessionId) } : undefined),
    matchClaim: async ({ sessionId }, token) => (token === COMMAND_TOKEN && isAvailableSession(sessionId) ? claim(sessionId) : undefined),
    async matchEnter({ sessionId }, line, signal, envelope) {
      if (line === COMMAND_TOKEN && !isAvailableSession(sessionId)) throw new Error(t('commandUnavailable'))
      if (!line.startsWith(COMMAND_TOKEN) || !/^\s/u.test(line.slice(COMMAND_TOKEN.length))) return undefined
      signal.throwIfAborted()
      if (envelope.attachments) throw new Error(t('commandAttachmentsUnsupported'))
      return { claim: claim(sessionId) }
    },
  }), `${ENTRY_ID}: command arguments`)
}
