/**
 * Workspace-level `.fbcc/config.json` client cache and sidebar
 * Workspace right-click submenu (`workspace.context-continuation`).
 *
 * Uses the owner-authenticated `RECORDS_API_PATH` with `workspaceId` only (the
 * Host resolves directories through `workspaceRegistry`), keeps reply-button
 * rendering zero-RPC by updating the shared client cache, and mirrors
 * `dsh-workspace-default-preset`'s fail-safe menu presentation.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { ContextMenuTargetMap, ContextMenus, MenuAction } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { createLazyTransportFetch, type TransportFetch } from '@miorin/dsh-http-bridge/client'
import {
  DEFAULT_ARCHIVE_DIR,
  DEFAULT_CONTEXT_DIR,
  isEmptyWorkspaceContextConfig,
  parseWorkspaceContextConfig,
  type WorkspaceContextConfig,
  type WorkspaceContextPatch,
} from '@miorin/file-based-context-continuation/core'
import { ENTRY_ID } from '../lib/dsh.js'
import { postContextRecordsRoute } from './continue.js'
import { ContextIcon } from './icon.js'
import { namespace } from './locales.js'

const MENU_ORDER = 260
const ICON_KEY = `${ENTRY_ID}.menu`

/** Client-side cache of `.fbcc/config.json` keyed by `workspaceId`. */
export interface WorkspaceConfigClient {
  readonly subscribe: (listener: () => void) => () => void
  readonly get: (workspaceId: string | undefined) => WorkspaceContextConfig | undefined
  readonly recordsKey: (workspaceId: string) => string | null
  /** Record folder as links in this workspace's sessions spell it; absolute when a parent folder keeps the records. */
  readonly contextPath: (workspaceId: string) => string | undefined
  readonly drop: (workspaceId: string) => void
  readonly load: (
    workspaceId: string,
    options?: { readonly fresh?: boolean; readonly signal?: AbortSignal },
  ) => Promise<WorkspaceContextConfig>
  readonly update: (
    workspaceId: string,
    body: { readonly reset: true } | { readonly patch: WorkspaceContextPatch },
    signal?: AbortSignal,
  ) => Promise<WorkspaceContextConfig>
  readonly prime: (workspaceIds: readonly string[]) => void
}

export function recordsKey(rootDir: string, config: Pick<WorkspaceContextConfig, 'contextDir' | 'archiveRootDir'>): string {
  return JSON.stringify([rootDir, config.contextDir ?? DEFAULT_CONTEXT_DIR, config.archiveRootDir ?? DEFAULT_ARCHIVE_DIR])
}

function sameWorkspaceConfig(a: WorkspaceContextConfig | undefined, b: WorkspaceContextConfig): boolean {
  if (a === undefined) return false
  if (
    a.contextDir !== b.contextDir
    || a.archiveRootDir !== b.archiveRootDir
    || a.placeholderByDefault !== b.placeholderByDefault
    || a.requireTemplate !== b.requireTemplate
  ) return false
  const ao = a.opening
  const bo = b.opening
  if (ao === bo) return true
  if (ao === undefined || bo === undefined || ao.mode !== bo.mode) return false
  return ao.mode !== 'custom' || (bo.mode === 'custom' && ao.template === bo.template)
}

/** Create the per-workspace config cache backed by `RECORDS_API_PATH`. */
export function createWorkspaceConfigClient(params: {
  readonly signal: AbortSignal
  readonly fetchImpl?: TransportFetch
  readonly loadFailedText: () => string
}): WorkspaceConfigClient {
  const doFetch = createLazyTransportFetch(params.fetchImpl)
  const cache = new Map<string, WorkspaceContextConfig>()
  const keys = new Map<string, string>()
  const contextPaths = new Map<string, string>()
  const inflight = new Map<string, Promise<WorkspaceContextConfig>>()
  const listeners = new Set<() => void>()

  const emit = (): void => {
    for (const listener of listeners) listener()
  }

  const storeConfig = (workspaceId: string, data: Record<string, unknown>): WorkspaceContextConfig => {
    const parsed = parseWorkspaceContextConfig(data.workspaceConfig)
    const prev = cache.get(workspaceId)
    const key = typeof data.rootDir === 'string' ? recordsKey(data.rootDir, parsed) : undefined
    const contextPath = typeof data.contextPath === 'string' ? data.contextPath : undefined
    if (!sameWorkspaceConfig(prev, parsed) || keys.get(workspaceId) !== key || contextPaths.get(workspaceId) !== contextPath) {
      if (contextPath !== undefined) contextPaths.set(workspaceId, contextPath)
      else contextPaths.delete(workspaceId)
      if (key !== undefined) keys.set(workspaceId, key)
      else keys.delete(workspaceId)
      cache.set(workspaceId, parsed)
      emit()
    }
    return parsed
  }

  const load = async (
    workspaceId: string,
    options?: { readonly fresh?: boolean; readonly signal?: AbortSignal },
  ): Promise<WorkspaceContextConfig> => {
    if (!options?.fresh) {
      const cached = cache.get(workspaceId)
      if (cached !== undefined) return cached
    }
    const pending = inflight.get(workspaceId)
    if (pending !== undefined && !options?.signal) return pending
    const abort = options?.signal ? AbortSignal.any([options.signal, params.signal]) : params.signal
    const promise: Promise<WorkspaceContextConfig> = postContextRecordsRoute(
      doFetch,
      { action: 'workspace-config-get', workspaceId },
      abort,
      params.loadFailedText(),
    ).then(data => {
      if (data.ok !== true) throw new Error(params.loadFailedText())
      if (inflight.get(workspaceId) !== promise) return cache.get(workspaceId) ?? parseWorkspaceContextConfig(data.workspaceConfig)
      return storeConfig(workspaceId, data)
    })
    inflight.set(workspaceId, promise)
    try {
      return await promise
    } finally {
      if (inflight.get(workspaceId) === promise) inflight.delete(workspaceId)
    }
  }

  const update = async (
    workspaceId: string,
    body: { readonly reset: true } | { readonly patch: WorkspaceContextPatch },
    signal?: AbortSignal,
  ): Promise<WorkspaceContextConfig> => {
    const abort = signal ? AbortSignal.any([signal, params.signal]) : params.signal
    const data = await postContextRecordsRoute(
      doFetch,
      { action: 'workspace-config-set', workspaceId, ...body },
      abort,
      params.loadFailedText(),
    )
    if (data.ok !== true) {
      const message = typeof data.message === 'string' ? data.message : params.loadFailedText()
      throw new Error(message)
    }
    inflight.delete(workspaceId)
    return storeConfig(workspaceId, data)
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    get: workspaceId => (workspaceId !== undefined ? cache.get(workspaceId) : undefined),
    recordsKey: workspaceId => keys.get(workspaceId) ?? null,
    contextPath: workspaceId => contextPaths.get(workspaceId),
    drop(workspaceId) {
      cache.delete(workspaceId)
      keys.delete(workspaceId)
      contextPaths.delete(workspaceId)
      inflight.delete(workspaceId)
    },
    load,
    update,
    prime(workspaceIds) {
      if (params.signal.aborted) return
      for (const workspaceId of workspaceIds) {
        if (cache.has(workspaceId) || inflight.has(workspaceId)) continue
        load(workspaceId).catch(() => undefined)
      }
    },
  }
}

export interface WorkspaceMenuDeps {
  readonly locale: Pick<LocaleRuntime, 'bind'>
  readonly slots: Context['slots']
  readonly contextMenus: Pick<ContextMenus, 'register' | 'notify'>
  readonly effect: Context['effect']
  readonly client: WorkspaceConfigClient
  readonly getGlobalPlaceholderByDefault: () => boolean
  readonly openPathsDialog: (request: {
    readonly workspaceId: WorkspaceId
    readonly initialConfig: WorkspaceContextConfig
  }) => void
  readonly openRecordsView?: (workspaceId: WorkspaceId) => void | Promise<void>
  readonly canOpenRecordsView?: () => boolean
  readonly listWorkspaceIds: () => readonly WorkspaceId[]
  readonly subscribeWorkspaces?: (listener: () => void) => () => void
}

/** Register the sidebar Workspace right-click submenu and prime known workspaces once. */
export function registerWorkspaceContextMenu(deps: WorkspaceMenuDeps): void {
  const t = deps.locale.bind(namespace)

  deps.effect(() => deps.slots.inject('contextMenu.icon', () => deps.slots.register({
    name: 'contextMenu.icon',
    key: ICON_KEY,
  }, () => ContextIcon({ size: 16 }))), `${ENTRY_ID}: menu icon`)

  const primeCurrent = (): void => {
    deps.client.prime(deps.listWorkspaceIds())
  }
  primeCurrent()
  if (deps.subscribeWorkspaces !== undefined) {
    deps.effect(() => deps.subscribeWorkspaces!(primeCurrent), `${ENTRY_ID}: workspace prime`)
  }

  const saveReset = async (target: ContextMenuTargetMap['workspace']): Promise<void> => {
    await deps.client.update(target.workspaceId, { reset: true })
    deps.contextMenus.notify(t('workspaceMenuCleared'), true)
  }

  const savePatch = async (
    target: ContextMenuTargetMap['workspace'],
    patch: WorkspaceContextPatch,
  ): Promise<void> => {
    await deps.client.update(target.workspaceId, { patch })
    deps.contextMenus.notify(t('workspaceMenuSaved'), true)
  }

  deps.effect(() => deps.contextMenus.register({
    id: 'workspace.context-continuation',
    target: 'workspace',
    order: MENU_ORDER,
    resolve: async (target, signal): Promise<readonly MenuAction[]> => {
      let wsCfg: WorkspaceContextConfig
      try {
        wsCfg = await deps.client.load(target.workspaceId, { fresh: true, signal })
      } catch {
        if (signal.aborted) return []
        return [{
          id: 'unavailable',
          label: t('workspaceMenuUnavailable'),
          icon: { key: ICON_KEY },
          disabled: true,
        }]
      }
      if (signal.aborted) return []

      const hasOverrides = !isEmptyWorkspaceContextConfig(wsCfg)
      const effectivePlaceholder = wsCfg.placeholderByDefault ?? deps.getGlobalPlaceholderByDefault()
      const effectiveRequireTemplate = wsCfg.requireTemplate ?? false
      const stateLabel = hasOverrides ? t('workspaceMenuStateCustom') : t('workspaceMenuStateGlobal')

      const showManageRecords = deps.openRecordsView !== undefined && (deps.canOpenRecordsView?.() ?? true)
      const children: MenuAction[] = [
        ...(showManageRecords ? [{
          id: 'manage-records',
          label: t('workspaceMenuManageRecords'),
          icon: { key: ICON_KEY },
          failureLabel: t('workspaceMenuFailed'),
          run: () => deps.openRecordsView!(target.workspaceId),
        } satisfies MenuAction] : []),
        {
          id: 'global',
          label: t('workspaceMenuUseGlobal'),
          ...(showManageRecords ? { separatorBefore: true } : { icon: { key: ICON_KEY } }),
          ...(hasOverrides ? {} : { disabled: true }),
          failureLabel: t('workspaceMenuFailed'),
          run: () => saveReset(target),
        },
        {
          id: 'paths',
          label: t('workspaceMenuEditPaths'),
          separatorBefore: true,
          run: () => {
            deps.openPathsDialog({
              workspaceId: target.workspaceId,
              initialConfig: wsCfg,
            })
          },
        },
        {
          id: 'toggle-placeholder',
          label: t('placeholderLabel') + (effectivePlaceholder ? ' ✓' : ''),
          separatorBefore: true,
          failureLabel: t('workspaceMenuFailed'),
          run: () => savePatch(target, { placeholderByDefault: !effectivePlaceholder }),
        },
        {
          id: 'toggle-require-template',
          label: t('workspaceMenuRequireTemplate') + (effectiveRequireTemplate ? ' ✓' : ''),
          failureLabel: t('workspaceMenuFailed'),
          run: () => savePatch(target, { requireTemplate: !effectiveRequireTemplate }),
        },
      ]

      return [{
        id: 'context-continuation',
        label: t('workspaceMenuTitle', { state: stateLabel }),
        icon: { key: ICON_KEY },
        children,
      }]
    },
  }), `${ENTRY_ID}: workspace menu`)
}
