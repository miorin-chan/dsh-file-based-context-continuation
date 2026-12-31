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

/** Cached state and located-root metadata for one registered workspace. */
export interface WorkspaceConfigSnapshot {
  readonly enabled: boolean
  readonly inherited: boolean
  readonly rootDir?: string
  readonly localRootDir?: string
  readonly contextPath?: string
  readonly workspaceConfig: WorkspaceContextConfig
}

/** Client-side cache of `.fbcc/config.json` keyed by `workspaceId`. */
export interface WorkspaceConfigClient {
  readonly subscribe: (listener: () => void) => () => void
  readonly get: (workspaceId: string | undefined) => WorkspaceContextConfig | undefined
  readonly snapshot: (workspaceId: string | undefined) => WorkspaceConfigSnapshot | undefined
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
  readonly enable: (
    workspaceId: string,
    options?: { readonly contained?: boolean },
    signal?: AbortSignal,
  ) => Promise<WorkspaceContextConfig>
  readonly disable: (workspaceId: string, signal?: AbortSignal) => Promise<WorkspaceContextConfig>
  readonly prime: (workspaceIds: readonly string[]) => void
}

export function recordsKey(rootDir: string, config: Pick<WorkspaceContextConfig, 'contextDir' | 'archiveRootDir'>): string {
  return JSON.stringify([rootDir, config.contextDir ?? DEFAULT_CONTEXT_DIR, config.archiveRootDir ?? DEFAULT_ARCHIVE_DIR])
}

function sameWorkspaceConfig(a: WorkspaceContextConfig | undefined, b: WorkspaceContextConfig): boolean {
  if (a === undefined) return false
  if (
    JSON.stringify(a.childRepos) !== JSON.stringify(b.childRepos)
    || a.contextDir !== b.contextDir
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

function errorMessageFromRoute(data: Record<string, unknown>, fallback: string): string {
  return typeof data.message === 'string' && data.message.trim() !== '' ? data.message : fallback
}

function normalizeRootPrefix(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.replace(/[/\\]+$/, '')
  return trimmed === '' ? undefined : trimmed
}

function matchesRootPrefix(candidate: string | undefined, prefix: string): boolean {
  if (candidate === undefined) return false
  return candidate === prefix || candidate.startsWith(`${prefix}/`) || candidate.startsWith(`${prefix}\\`)
}

/** Create the per-workspace config cache backed by `RECORDS_API_PATH`. */
export function createWorkspaceConfigClient(params: {
  readonly signal: AbortSignal
  readonly fetchImpl?: TransportFetch
  readonly loadFailedText: () => string
}): WorkspaceConfigClient {
  const doFetch = createLazyTransportFetch(params.fetchImpl)
  const cache = new Map<string, WorkspaceContextConfig>()
  const snapshots = new Map<string, WorkspaceConfigSnapshot>()
  const keys = new Map<string, string>()
  const contextPaths = new Map<string, string>()
  const inflight = new Map<string, Promise<WorkspaceContextConfig>>()
  const listeners = new Set<() => void>()

  const emit = (): void => {
    for (const listener of listeners) listener()
  }

  const removeCached = (workspaceId: string): boolean => {
    const hadCached = snapshots.delete(workspaceId)
      || cache.has(workspaceId)
      || keys.has(workspaceId)
      || contextPaths.has(workspaceId)
    cache.delete(workspaceId)
    keys.delete(workspaceId)
    contextPaths.delete(workspaceId)
    return hadCached
  }

  const storeConfig = (workspaceId: string, data: Record<string, unknown>): WorkspaceConfigSnapshot => {
    const parsed = parseWorkspaceContextConfig(data.workspaceConfig)
    const rootDir = typeof data.rootDir === 'string' ? data.rootDir : undefined
    const localRootDir = typeof data.localRootDir === 'string' ? data.localRootDir : undefined
    const contextPath = typeof data.contextPath === 'string' ? data.contextPath : undefined
    const next: WorkspaceConfigSnapshot = {
      enabled: data.enabled === true,
      inherited: data.inherited === true,
      ...(rootDir !== undefined ? { rootDir } : {}),
      ...(localRootDir !== undefined ? { localRootDir } : {}),
      ...(contextPath !== undefined ? { contextPath } : {}),
      workspaceConfig: parsed,
    }
    const prev = snapshots.get(workspaceId)
    const key = rootDir !== undefined ? recordsKey(rootDir, parsed) : undefined
    if (
      !sameWorkspaceConfig(prev?.workspaceConfig, parsed)
      || prev?.enabled !== next.enabled
      || prev?.inherited !== next.inherited
      || prev?.rootDir !== next.rootDir
      || prev?.localRootDir !== next.localRootDir
      || keys.get(workspaceId) !== key
      || contextPaths.get(workspaceId) !== contextPath
    ) {
      if (contextPath !== undefined) contextPaths.set(workspaceId, contextPath)
      else contextPaths.delete(workspaceId)
      if (key !== undefined) keys.set(workspaceId, key)
      else keys.delete(workspaceId)
      cache.set(workspaceId, parsed)
      snapshots.set(workspaceId, next)
      emit()
    }
    return next
  }

  const syncSiblingWorkspaces = (
    changedId: string,
    prevSnap: WorkspaceConfigSnapshot | undefined,
    nextSnap: WorkspaceConfigSnapshot,
  ): void => {
    const prefixes = [...new Set([
      normalizeRootPrefix(prevSnap?.rootDir),
      normalizeRootPrefix(nextSnap.rootDir),
      normalizeRootPrefix(prevSnap?.localRootDir),
      normalizeRootPrefix(nextSnap.localRootDir),
    ].filter((value): value is string => value !== undefined))]
    if (prefixes.length === 0) return
    const affected: string[] = []
    for (const [otherId, snap] of snapshots) {
      if (otherId === changedId) continue
      if (prefixes.some(prefix => matchesRootPrefix(snap.rootDir, prefix) || matchesRootPrefix(snap.localRootDir, prefix))) {
        affected.push(otherId)
      }
    }
    if (affected.length === 0) return
    for (const otherId of affected) {
      removeCached(otherId)
      inflight.delete(otherId)
    }
    emit()
    for (const otherId of affected) {
      void load(otherId, { fresh: true }).catch(() => undefined)
    }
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
      if (data.ok !== true) {
        const message = errorMessageFromRoute(data, params.loadFailedText())
        if (inflight.get(workspaceId) === promise && removeCached(workspaceId)) emit()
        throw new Error(message)
      }
      if (inflight.get(workspaceId) !== promise) return cache.get(workspaceId) ?? parseWorkspaceContextConfig(data.workspaceConfig)
      return storeConfig(workspaceId, data).workspaceConfig
    })
    inflight.set(workspaceId, promise)
    try {
      return await promise
    } finally {
      if (inflight.get(workspaceId) === promise) inflight.delete(workspaceId)
    }
  }

  const mutate = async (
    workspaceId: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<WorkspaceContextConfig> => {
    const abort = signal ? AbortSignal.any([signal, params.signal]) : params.signal
    const data = await postContextRecordsRoute(
      doFetch,
      body,
      abort,
      params.loadFailedText(),
    )
    if (data.ok !== true) {
      throw new Error(errorMessageFromRoute(data, params.loadFailedText()))
    }
    inflight.delete(workspaceId)
    const prevSnap = snapshots.get(workspaceId)
    const nextSnap = storeConfig(workspaceId, data)
    syncSiblingWorkspaces(workspaceId, prevSnap, nextSnap)
    return nextSnap.workspaceConfig
  }

  const update = (
    workspaceId: string,
    body: { readonly reset: true } | { readonly patch: WorkspaceContextPatch },
    signal?: AbortSignal,
  ): Promise<WorkspaceContextConfig> => mutate(
    workspaceId,
    { action: 'workspace-config-set', workspaceId, ...body },
    signal,
  )

  const enable = (
    workspaceId: string,
    options?: { readonly contained?: boolean },
    signal?: AbortSignal,
  ): Promise<WorkspaceContextConfig> => mutate(
    workspaceId,
    {
      action: 'workspace-enable',
      workspaceId,
      ...(options?.contained !== undefined ? { contained: options.contained } : {}),
    },
    signal,
  )

  const disable = (workspaceId: string, signal?: AbortSignal): Promise<WorkspaceContextConfig> => mutate(
    workspaceId,
    { action: 'workspace-disable', workspaceId },
    signal,
  )

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    get: workspaceId => (workspaceId !== undefined ? cache.get(workspaceId) : undefined),
    snapshot: workspaceId => (workspaceId !== undefined ? snapshots.get(workspaceId) : undefined),
    recordsKey: workspaceId => keys.get(workspaceId) ?? null,
    contextPath: workspaceId => contextPaths.get(workspaceId),
    drop(workspaceId) {
      removeCached(workspaceId)
      inflight.delete(workspaceId)
    },
    load,
    update,
    enable,
    disable,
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

  const notifyFailure = (err: unknown): void => {
    deps.contextMenus.notify(
      err instanceof Error && err.message.trim() !== '' ? err.message : t('workspaceMenuFailed'),
      false,
    )
  }

  const saveEnable = async (
    target: ContextMenuTargetMap['workspace'],
    contained: boolean,
  ): Promise<void> => {
    try {
      await deps.client.enable(target.workspaceId, { contained })
      deps.contextMenus.notify(t('workspaceMenuEnabled'), true)
    } catch (err) {
      notifyFailure(err)
    }
  }

  const saveDisable = async (target: ContextMenuTargetMap['workspace']): Promise<void> => {
    try {
      await deps.client.disable(target.workspaceId)
      deps.contextMenus.notify(t('workspaceMenuDisabled'), true)
    } catch (err) {
      notifyFailure(err)
    }
  }

  const saveReset = async (target: ContextMenuTargetMap['workspace']): Promise<void> => {
    try {
      await deps.client.update(target.workspaceId, { reset: true })
      deps.contextMenus.notify(t('workspaceMenuCleared'), true)
    } catch (err) {
      notifyFailure(err)
    }
  }

  const savePatch = async (
    target: ContextMenuTargetMap['workspace'],
    patch: WorkspaceContextPatch,
  ): Promise<void> => {
    try {
      await deps.client.update(target.workspaceId, { patch })
      deps.contextMenus.notify(t('workspaceMenuSaved'), true)
    } catch (err) {
      notifyFailure(err)
    }
  }

  deps.effect(() => deps.contextMenus.register({
    id: 'workspace.context-continuation',
    target: 'workspace',
    order: MENU_ORDER,
    resolve: async (target, signal): Promise<readonly MenuAction[]> => {
      const showManageRecords = deps.openRecordsView !== undefined && (deps.canOpenRecordsView?.() ?? true)
      const manageAction: MenuAction[] = showManageRecords ? [{
        id: 'manage-records',
        label: t('workspaceMenuManageRecords'),
        icon: { key: ICON_KEY },
        failureLabel: t('workspaceMenuFailed'),
        run: () => deps.openRecordsView!(target.workspaceId),
      }] : []

      try {
        await deps.client.load(target.workspaceId, { fresh: true, signal })
      } catch (err) {
        if (signal.aborted) return []
        const errMsg = err instanceof Error && err.message.trim() !== ''
          ? err.message
          : t('workspaceMenuUnavailable')
        return [{
          id: 'context-continuation',
          label: t('workspaceMenuTitle', { state: t('workspaceMenuStateError') }),
          icon: { key: ICON_KEY },
          children: [
            ...manageAction,
            {
              id: 'unavailable',
              label: errMsg,
              ...(showManageRecords ? { separatorBefore: true } : {}),
              disabled: true,
            },
          ],
        }]
      }
      if (signal.aborted) return []

      const snap = deps.client.snapshot(target.workspaceId)
      if (snap === undefined || !snap.enabled) {
        return [{
          id: 'context-continuation',
          label: t('workspaceMenuTitle', { state: t('workspaceMenuStateOff') }),
          icon: { key: ICON_KEY },
          children: [
            {
              id: 'enable',
              label: t('workspaceMenuEnable'),
              failureLabel: t('workspaceMenuFailed'),
              run: () => saveEnable(target, false),
            },
            {
              id: 'enable-contained',
              label: t('workspaceMenuEnableContained'),
              failureLabel: t('workspaceMenuFailed'),
              run: () => saveEnable(target, true),
            },
            ...(showManageRecords ? [{
              ...manageAction[0]!,
              separatorBefore: true,
            } satisfies MenuAction] : []),
          ],
        }]
      }

      if (snap.inherited) {
        const parentName = snap.rootDir?.split(/[/\\]/).filter(Boolean).at(-1) || snap.rootDir || ''
        return [{
          id: 'context-continuation',
          label: t('workspaceMenuTitle', { state: t('workspaceMenuStateInherited', { parent: parentName }) }),
          icon: { key: ICON_KEY },
          children: [
            ...manageAction,
            {
              id: 'enable-local',
              label: t('workspaceMenuEnableLocal'),
              ...(showManageRecords ? { separatorBefore: true } : {}),
              failureLabel: t('workspaceMenuFailed'),
              run: () => saveEnable(target, false),
            },
            {
              id: 'enable-local-contained',
              label: t('workspaceMenuEnableLocalContained'),
              failureLabel: t('workspaceMenuFailed'),
              run: () => saveEnable(target, true),
            },
          ],
        }]
      }

      const wsCfg = snap.workspaceConfig
      const hasOverrides = !isEmptyWorkspaceContextConfig(wsCfg)
      const effectivePlaceholder = wsCfg.placeholderByDefault ?? deps.getGlobalPlaceholderByDefault()
      const effectiveRequireTemplate = wsCfg.requireTemplate ?? false
      const stateLabel = hasOverrides ? t('workspaceMenuStateCustom') : t('workspaceMenuStateGlobal')

      return [{
        id: 'context-continuation',
        label: t('workspaceMenuTitle', { state: stateLabel }),
        icon: { key: ICON_KEY },
        children: [
          ...manageAction,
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
          {
            id: 'disable',
            label: t('workspaceMenuDisable'),
            separatorBefore: true,
            failureLabel: t('workspaceMenuFailed'),
            run: () => saveDisable(target),
          },
        ],
      }]
    },
  }), `${ENTRY_ID}: workspace menu`)
}
