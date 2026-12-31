/**
 * Native `Modal` overlay (`shell.overlay`) for editing per-workspace relative
 * `contextDir` and `archiveRootDir` overrides in `.fbcc/config.json`.
 */

import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react'
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import {
  DEFAULT_ARCHIVE_DIR,
  DEFAULT_CONTEXT_DIR,
  composeArchiveRef,
  isArchiveInsideContextDir,
  isEmptyWorkspaceContextConfig,
  validateWorkspaceContextDir,
  type WorkspaceContextConfig,
  type WorkspaceContextDirError,
} from '@miorin/file-based-context-continuation/core'
import type { LabelKey, namespace } from './locales.js'
import type { WorkspaceConfigClient } from './workspace-menu.js'

const DIALOG_STYLES = `
.dsh-fbcc-paths-dialog.dsh-fbcc-paths-dialog {
  width: min(420px, 100%);
}
.dsh-fbcc-paths-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.dsh-fbcc-paths-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.dsh-fbcc-paths-label {
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.dsh-fbcc-paths-form .dsh-fbcc-paths-input {
  box-sizing: border-box;
  width: 100%;
}
.dsh-fbcc-paths-hint {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  overflow-wrap: anywhere;
}
.dsh-fbcc-paths-error {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-error-primary);
  overflow-wrap: anywhere;
}
.dsh-fbcc-paths-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
}
.dsh-fbcc-paths-footer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
@media (pointer: coarse) {
  .dsh-fbcc-paths-form .dsh-fbcc-paths-input input {
    font-size: 16px;
  }
}
`

export interface WorkspacePathsDialogRequest {
  readonly seq: number
  readonly workspaceId: WorkspaceId
  readonly initialConfig: WorkspaceContextConfig
}

export interface WorkspacePathsDialogStore {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => WorkspacePathsDialogRequest | null
  readonly open: (request: {
    readonly workspaceId: WorkspaceId
    readonly initialConfig: WorkspaceContextConfig
  }) => void
  readonly close: () => void
}

/** Create an external-store controller for the single active workspace paths dialog. */
export function createWorkspacePathsDialogStore(): WorkspacePathsDialogStore {
  let current: WorkspacePathsDialogRequest | null = null
  let seq = 0
  const listeners = new Set<() => void>()

  const emit = (): void => {
    for (const listener of listeners) listener()
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getSnapshot: () => current,
    open(request) {
      seq += 1
      current = {
        seq,
        workspaceId: request.workspaceId,
        initialConfig: request.initialConfig,
      }
      emit()
    },
    close() {
      if (current === null) return
      current = null
      emit()
    },
  }
}

function workspaceDirErrorKey(reason: WorkspaceContextDirError): LabelKey {
  switch (reason) {
    case 'absolute': return 'dirErrorRelativeOnly'
    case 'traversal': return 'dirErrorTraversal'
    case 'root': return 'dirErrorRoot'
    case 'control-or-quote':
    case 'empty':
      return 'dirErrorInvalid'
  }
}

function isImeOrBlocked(event: KeyboardEvent<HTMLInputElement>): boolean {
  return event.nativeEvent?.isComposing || event.keyCode === 229
}

type Translate = PropsLocale<typeof namespace>['t']

function WorkspacePathsDialog({
  workspaceId,
  initialConfig,
  client,
  onClose,
  notify,
  t,
}: {
  readonly workspaceId: WorkspaceId
  readonly initialConfig: WorkspaceContextConfig
  readonly client: WorkspaceConfigClient
  readonly onClose: () => void
  readonly notify: (text: string, success: boolean) => void
  readonly t: Translate
}): ReactNode {
  const contextInputId = useId()
  const contextHintId = useId()
  const contextErrId = useId()
  const archiveInputId = useId()
  const archiveHintId = useId()
  const archiveErrId = useId()

  const [contextDraft, setContextDraft] = useState(initialConfig.contextDir ?? '')
  const [archiveDraft, setArchiveDraft] = useState(initialConfig.archiveRootDir ?? '')
  const [contextError, setContextError] = useState<string | null>(null)
  const [archiveError, setArchiveError] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const previewCtxCheck = contextDraft.trim() === '' ? undefined : validateWorkspaceContextDir(contextDraft)
  const previewContextDir = previewCtxCheck?.ok ? previewCtxCheck.normalized : DEFAULT_CONTEXT_DIR
  const previewArcCheck = archiveDraft.trim() === '' ? undefined : validateWorkspaceContextDir(archiveDraft)
  const previewArchiveRoot = previewArcCheck?.ok ? previewArcCheck.normalized : DEFAULT_ARCHIVE_DIR

  const resetDisabled = saving || (
    contextDraft === ''
    && archiveDraft === ''
    && initialConfig.contextDir === undefined
    && initialConfig.archiveRootDir === undefined
  )

  const handleClose = (): void => {
    if (!saving) onClose()
  }

  const handleReset = (): void => {
    if (resetDisabled) return
    setContextDraft('')
    setArchiveDraft('')
    setContextError(null)
    setArchiveError(null)
    setSubmitError(null)
  }

  const handleSave = async (): Promise<void> => {
    if (saving) return

    let nextContextDir: string | null = null
    let nextContextErr: string | null = null
    if (contextDraft.trim() !== '') {
      const check = validateWorkspaceContextDir(contextDraft)
      if (!check.ok) {
        nextContextErr = t(workspaceDirErrorKey(check.reason))
      } else {
        nextContextDir = check.normalized === DEFAULT_CONTEXT_DIR ? null : check.normalized
      }
    }

    let nextArchiveRootDir: string | null = null
    let nextArchiveErr: string | null = null
    if (archiveDraft.trim() !== '') {
      const check = validateWorkspaceContextDir(archiveDraft)
      if (!check.ok) {
        nextArchiveErr = t(workspaceDirErrorKey(check.reason))
      } else {
        nextArchiveRootDir = check.normalized === DEFAULT_ARCHIVE_DIR ? null : check.normalized
      }
    }

    if (nextContextErr !== null || nextArchiveErr !== null) {
      setContextError(nextContextErr)
      setArchiveError(nextArchiveErr)
      setSubmitError(null)
      return
    }

    const effectiveContextDir = nextContextDir ?? DEFAULT_CONTEXT_DIR
    const effectiveArchiveRootDir = nextArchiveRootDir ?? DEFAULT_ARCHIVE_DIR
    if (isArchiveInsideContextDir(effectiveContextDir, effectiveArchiveRootDir)) {
      setContextError(null)
      setArchiveError(t('dirErrorOverlap', {
        archiveDir: composeArchiveRef(effectiveArchiveRootDir, effectiveContextDir),
        contextDir: effectiveContextDir,
      }))
      setSubmitError(null)
      return
    }

    setContextError(null)
    setArchiveError(null)
    setSubmitError(null)

    if (
      (initialConfig.contextDir ?? null) === nextContextDir
      && (initialConfig.archiveRootDir ?? null) === nextArchiveRootDir
    ) {
      onClose()
      return
    }

    setSaving(true)
    try {
      const updated = await client.update(workspaceId, {
        patch: {
          contextDir: nextContextDir,
          archiveRootDir: nextArchiveRootDir,
        },
      })
      if (!mountedRef.current) return
      onClose()
      notify(
        t(isEmptyWorkspaceContextConfig(updated) ? 'workspaceMenuCleared' : 'workspaceMenuSaved'),
        true,
      )
    } catch (error) {
      if (!mountedRef.current) return
      const message = error instanceof Error && error.message.trim() !== ''
        ? error.message
        : t('workspaceMenuFailed')
      setSubmitError(message)
      setSaving(false)
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (isImeOrBlocked(event)) return
    if (event.key === 'Enter') {
      event.preventDefault()
      void handleSave()
    } else if (event.key === 'Escape' && !saving) {
      event.preventDefault()
      onClose()
    }
  }

  return (
    <Modal
      open
      onClose={handleClose}
      title={t('workspacePathsTitle')}
      closeLabel={t('dialogClose')}
      description={t('workspacePathsDesc')}
      className="dsh-fbcc-paths-dialog"
      footer={(
        <div className="dsh-fbcc-paths-footer">
          <Button
            variant="ghost"
            size="sm"
            disabled={resetDisabled}
            onClick={handleReset}
          >
            {t('reset')}
          </Button>
          <div className="dsh-fbcc-paths-footer-actions">
            <Button
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={handleClose}
            >
              {t('dialogCancel')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={saving}
              onClick={() => { void handleSave() }}
            >
              {t('dialogSave')}
            </Button>
          </div>
        </div>
      )}
    >
      <style>{DIALOG_STYLES}</style>
      <div className="dsh-fbcc-paths-form" data-dsh-fbcc-paths-dialog="">
        <div className="dsh-fbcc-paths-field">
          <label className="dsh-fbcc-paths-label" htmlFor={contextInputId}>
            {t('dirLabel')}
          </label>
          <Input
            id={contextInputId}
            className="dsh-fbcc-paths-input"
            data-modal-autofocus=""
            data-dsh-fbcc-context-dir=""
            value={contextDraft}
            placeholder={DEFAULT_CONTEXT_DIR}
            disabled={saving}
            aria-invalid={contextError !== null ? 'true' : undefined}
            aria-describedby={`${contextHintId}${contextError !== null ? ` ${contextErrId}` : ''}`}
            onChange={(event) => {
              setContextDraft(event.target.value)
              if (contextError !== null) setContextError(null)
              if (submitError !== null) setSubmitError(null)
            }}
            onKeyDown={handleKeyDown}
          />
          <p className="dsh-fbcc-paths-hint" id={contextHintId}>
            {t('workspaceContextDirHint')}
          </p>
          {contextError !== null && (
            <p className="dsh-fbcc-paths-error" id={contextErrId} role="alert">
              {contextError}
            </p>
          )}
        </div>

        <div className="dsh-fbcc-paths-field">
          <label className="dsh-fbcc-paths-label" htmlFor={archiveInputId}>
            {t('archiveDirLabel')}
          </label>
          <Input
            id={archiveInputId}
            className="dsh-fbcc-paths-input"
            data-dsh-fbcc-archive-dir=""
            value={archiveDraft}
            placeholder={DEFAULT_ARCHIVE_DIR}
            disabled={saving}
            aria-invalid={archiveError !== null ? 'true' : undefined}
            aria-describedby={`${archiveHintId}${archiveError !== null ? ` ${archiveErrId}` : ''}`}
            onChange={(event) => {
              setArchiveDraft(event.target.value)
              if (archiveError !== null) setArchiveError(null)
              if (submitError !== null) setSubmitError(null)
            }}
            onKeyDown={handleKeyDown}
          />
          <p className="dsh-fbcc-paths-hint" id={archiveHintId}>
            {t('workspaceArchiveDirHint', { path: composeArchiveRef(previewArchiveRoot, previewContextDir) })}
          </p>
          {archiveError !== null && (
            <p className="dsh-fbcc-paths-error" id={archiveErrId} role="alert">
              {archiveError}
            </p>
          )}
        </div>

        {submitError !== null && (
          <p className="dsh-fbcc-paths-error" role="alert">
            {submitError}
          </p>
        )}
      </div>
    </Modal>
  )
}

export interface WorkspacePathsOverlayProps {
  readonly store: WorkspacePathsDialogStore
  readonly client: WorkspaceConfigClient
  readonly listWorkspaceIds: () => readonly WorkspaceId[]
  readonly notify: (text: string, success: boolean) => void
  readonly useWorkspaces?: (selector: (state: { readonly items: readonly { readonly workspaceId: WorkspaceId }[] }) => boolean) => boolean
  readonly t: Translate
}

function WorkspaceExistsGuard({
  workspaceId,
  useWorkspaces,
  children,
}: {
  readonly workspaceId: WorkspaceId
  readonly useWorkspaces: NonNullable<WorkspacePathsOverlayProps['useWorkspaces']>
  readonly children: ReactNode
}): ReactNode {
  const exists = useWorkspaces(state => state.items.some(item => item.workspaceId === workspaceId))
  return exists ? children : null
}

/** `shell.overlay` entry rendering the native workspace paths dialog when requested. */
export function WorkspacePathsOverlay({
  store,
  client,
  listWorkspaceIds,
  notify,
  useWorkspaces,
  t,
}: WorkspacePathsOverlayProps): ReactNode {
  const request = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  if (request === null) return null

  const dialog = (
    <WorkspacePathsDialog
      key={`${request.workspaceId}:${request.seq}`}
      workspaceId={request.workspaceId}
      initialConfig={request.initialConfig}
      client={client}
      onClose={store.close}
      notify={notify}
      t={t}
    />
  )

  if (typeof useWorkspaces === 'function') {
    return (
      <WorkspaceExistsGuard workspaceId={request.workspaceId} useWorkspaces={useWorkspaces}>
        {dialog}
      </WorkspaceExistsGuard>
    )
  }
  return listWorkspaceIds().includes(request.workspaceId) ? dialog : null
}
