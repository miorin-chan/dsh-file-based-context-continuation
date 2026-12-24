/**
 * Detail-page settings panel (`plugins.bundle.config`) built with
 * `@miorin/dsh-plugin-knobs-ui` and `@deepseek-ai/dsh-client-ui-primitives`.
 */

import { useCallback, useEffect, useId, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  Button,
  IconContextInjectionOutlineMedium,
  IconFolderOpenOutlineMedium,
  IconNewChatOutlineMedium,
  IconRefreshOutlineRegular,
  Input,
  StateDot,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { PluginConfigViewProps } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import {
  KNOBS_INPUT_GROUP_CLASS,
  KNOBS_PREVIEW_CLASS,
  KNOBS_RESET_BUTTON_CLASS,
  KnobItem,
  KnobRow,
  KnobsPanel,
  knobsFeedbackKey,
  knobsFeedbackTone,
  useKnobSave,
} from '@miorin/dsh-plugin-knobs-ui'
import {
  DEFAULT_CONFIG,
  ENTRY_ID,
  PACKAGE_NAME,
  hasUserOverride,
  validateContextDir,
  type ContextDirError,
  type ContextSwitchConfig,
} from '../lib/config.js'
import type { LabelKey } from './locales.js'

export interface SettingsInjected {
  readonly form: ConfigForm<ContextSwitchConfig>
}

type SettingsProps = PluginConfigViewProps & InjectFace<SettingsInjected> & PropsLocale<typeof ENTRY_ID>

const EXTRA_STYLES = `
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcs-dir-input {
  width: min(220px, 100%);
  min-width: 120px;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcs-field-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 12px 0;
}
[data-knobs-scope="${PACKAGE_NAME}"] .knobs-item:last-child > .dsh-fbcs-field-block {
  padding-bottom: 4px;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcs-field-head {
  display: flex;
  align-items: flex-start;
  gap: 10px 12px;
  min-width: 0;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcs-field-action {
  display: inline-flex;
  flex: none;
  align-items: center;
  margin-inline-start: 4px;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcs-textarea-wrap {
  padding-inline-start: 32px;
  min-width: 0;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcs-textarea {
  box-sizing: border-box;
  display: block;
  width: 100%;
  padding: 8px 10px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family);
  font-size: 12.5px;
  line-height: 1.55;
  resize: vertical;
  min-height: 76px;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcs-textarea-tall {
  min-height: 132px;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcs-textarea:disabled {
  opacity: 0.6;
  cursor: default;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcs-textarea:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcs-field-feedback {
  margin: 0;
  padding-inline-start: 32px;
}
@media (hover: hover) {
  [data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcs-textarea:hover:not(:disabled):not(:focus-visible) {
    border-color: var(--dsw-alias-border-l3);
  }
}
@media (pointer: coarse) {
  [data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcs-textarea {
    font-size: 16px;
  }
}
@container (max-width: 520px) {
  [data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcs-textarea-wrap,
  [data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcs-field-feedback {
    padding-inline-start: 0;
  }
}
[data-dsh-aggregate-member] [data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcs-field-block {
  padding: 6px 0;
}
[data-dsh-aggregate-member] [data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcs-textarea-wrap,
[data-dsh-aggregate-member] [data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcs-field-feedback {
  padding-inline-start: 0;
}
`

function dirErrorKey(reason: ContextDirError): LabelKey {
  switch (reason) {
    case 'empty': return 'dirErrorEmpty'
    case 'control-or-quote': return 'dirErrorInvalid'
    case 'traversal': return 'dirErrorTraversal'
    case 'root': return 'dirErrorRoot'
  }
}

function ResetButton({
  ariaLabel,
  tooltip,
  disabled,
  onReset,
}: {
  readonly ariaLabel: string
  readonly tooltip: string
  readonly disabled: boolean
  readonly onReset: () => void
}): ReactNode {
  return (
    <Tooltip label={tooltip} side="bottom" align="end">
      <Button
        variant="outline"
        size="sm"
        className={KNOBS_RESET_BUTTON_CLASS}
        aria-label={ariaLabel}
        disabled={disabled}
        onPointerDown={(event) => {
          // Prevent a blur-triggered save on a focused input/textarea from racing the reset click.
          event.preventDefault()
        }}
        onClick={onReset}
        icon={<IconRefreshOutlineRegular size={14} />}
      />
    </Tooltip>
  )
}

function SettingsFormBody({ form, t }: {
  readonly form: ConfigForm<ContextSwitchConfig>
  readonly t: SettingsProps['t']
}): ReactNode {
  const subscribe = useCallback((listener: () => void) => form.subscribe(listener), [form])
  const getSnapshot = useCallback(() => form.getSnapshot(), [form])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const { status, value, user, writable } = snapshot
  const canEdit = status === 'ready' && writable

  const dirId = useId()
  const promptId = useId()
  const openingId = useId()

  const configuredDir = typeof value?.contextDir === 'string' ? value.contextDir : DEFAULT_CONFIG.contextDir
  const configuredPrompt = typeof value?.promptTemplate === 'string' ? value.promptTemplate : DEFAULT_CONFIG.promptTemplate
  const configuredOpening = typeof value?.openingTemplate === 'string' ? value.openingTemplate : DEFAULT_CONFIG.openingTemplate

  const dirOverridden = hasUserOverride(user, 'contextDir')
  const promptOverridden = hasUserOverride(user, 'promptTemplate')
  const openingOverridden = hasUserOverride(user, 'openingTemplate')

  const defaultOpening = t('defaultOpening')
  const effectiveOpening = openingOverridden ? configuredOpening : defaultOpening

  const [dirDraft, setDirDraft] = useState(configuredDir)
  const [dirFocused, setDirFocused] = useState(false)
  const [dirError, setDirError] = useState<ContextDirError | null>(null)

  const [promptDraft, setPromptDraft] = useState(configuredPrompt)
  const [promptFocused, setPromptFocused] = useState(false)

  const [openingDraft, setOpeningDraft] = useState(effectiveOpening)
  const [openingFocused, setOpeningFocused] = useState(false)

  useEffect(() => {
    if (!dirFocused) {
      setDirDraft(configuredDir)
      setDirError(null)
    }
  }, [configuredDir, dirFocused])

  useEffect(() => {
    if (!promptFocused) {
      setPromptDraft(configuredPrompt)
    }
  }, [configuredPrompt, promptFocused])

  useEffect(() => {
    if (!openingFocused) {
      setOpeningDraft(effectiveOpening)
    }
  }, [effectiveOpening, openingFocused])

  const saveDir = useKnobSave<string | null>(next =>
    next === null ? form.unset('contextDir') : form.set('contextDir', next),
  )
  const savePrompt = useKnobSave<string | null>(next =>
    next === null ? form.unset('promptTemplate') : form.set('promptTemplate', next),
  )
  const saveOpening = useKnobSave<string | null>(next =>
    next === null ? form.unset('openingTemplate') : form.set('openingTemplate', next),
  )

  const dirBusy = saveDir.pending !== undefined || status === 'loading'
  const promptBusy = savePrompt.pending !== undefined || status === 'loading'
  const openingBusy = saveOpening.pending !== undefined || status === 'loading'

  const dirFeedbackKey = knobsFeedbackKey({
    status,
    writable,
    saving: saveDir.pending !== undefined,
    failed: saveDir.failed,
  })
  const promptFeedbackKey = knobsFeedbackKey({
    status,
    writable,
    saving: savePrompt.pending !== undefined,
    failed: savePrompt.failed,
  })
  const openingFeedbackKey = knobsFeedbackKey({
    status,
    writable,
    saving: saveOpening.pending !== undefined,
    failed: saveOpening.failed,
  })

  const commitDir = (): void => {
    if (!canEdit) return
    const check = validateContextDir(dirDraft)
    if (!check.ok) {
      setDirError(check.reason)
      return
    }
    setDirError(null)
    setDirDraft(check.normalized)
    if (check.normalized === configuredDir) return
    void saveDir.commit(check.normalized)
  }

  const commitPrompt = (): void => {
    if (!canEdit || promptDraft === configuredPrompt) return
    void savePrompt.commit(promptDraft)
  }

  const commitOpening = (): void => {
    if (!canEdit) return
    if (!openingOverridden && openingDraft === defaultOpening) return
    if (openingOverridden && openingDraft === configuredOpening) return
    void saveOpening.commit(openingDraft)
  }

  const dirFeedback = dirError !== null
    ? { id: `${dirId}-status`, text: t(dirErrorKey(dirError)), tone: 'alert' as const }
    : dirFeedbackKey !== undefined
      ? { id: `${dirId}-status`, text: t(dirFeedbackKey), tone: knobsFeedbackTone(dirFeedbackKey) }
      : undefined

  return (
    <KnobsPanel
      scope={PACKAGE_NAME}
      heading={t('settingsTitle')}
      styles={EXTRA_STYLES}
      data-dsh-fbcs-settings=""
    >
      <KnobRow
        aria-busy={dirBusy || undefined}
        icon={<IconFolderOpenOutlineMedium size={16} />}
        title={t('dirLabel')}
        titleFor={dirId}
        indicator={dirBusy ? <StateDot state="ongoing" size={12} /> : undefined}
        description={t('dirDesc')}
        descriptionId={`${dirId}-help`}
        wrap="wide"
        feedback={dirFeedback}
        control={(
          <div className={KNOBS_INPUT_GROUP_CLASS}>
            <Input
              id={dirId}
              className="dsh-fbcs-dir-input"
              value={dirDraft}
              disabled={!canEdit}
              aria-invalid={dirError !== null ? 'true' : undefined}
              aria-describedby={`${dirId}-help${dirFeedback !== undefined ? ` ${dirId}-status` : ''}`}
              onFocus={() => { setDirFocused(true) }}
              onBlur={() => {
                setDirFocused(false)
                commitDir()
              }}
              onChange={(event) => {
                const next = event.currentTarget.value
                setDirDraft(next)
                if (dirError !== null) {
                  const check = validateContextDir(next)
                  setDirError(check.ok ? null : check.reason)
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  commitDir()
                } else if (event.key === 'Escape') {
                  setDirDraft(configuredDir)
                  setDirError(null)
                  event.currentTarget.blur()
                }
              }}
            />
            <ResetButton
              ariaLabel={t('resetDir')}
              tooltip={t('reset')}
              disabled={!canEdit || (!dirOverridden && dirDraft === DEFAULT_CONFIG.contextDir && dirError === null)}
              onReset={() => {
                setDirError(null)
                setDirDraft(DEFAULT_CONFIG.contextDir)
                if (dirOverridden) void saveDir.commit(null)
              }}
            />
          </div>
        )}
      />

      <KnobItem>
        <div className="dsh-fbcs-field-block" aria-busy={promptBusy || undefined}>
          <div className="dsh-fbcs-field-head">
            <span className="knobs-icon" aria-hidden="true">
              <IconContextInjectionOutlineMedium size={16} />
            </span>
            <div className="knobs-copy">
              <div className="knobs-title-line">
                <label className="knobs-title" htmlFor={promptId}>{t('promptLabel')}</label>
                {promptBusy && <StateDot state="ongoing" size={12} />}
              </div>
              <p id={`${promptId}-help`} className="knobs-desc">{t('promptDesc')}</p>
              {promptDraft.trim() === '' && (
                <p className={KNOBS_PREVIEW_CLASS}>{t('promptDisabledHint')}</p>
              )}
            </div>
            <div className="dsh-fbcs-field-action">
              <ResetButton
                ariaLabel={t('resetPrompt')}
                tooltip={t('reset')}
                disabled={!canEdit || (!promptOverridden && promptDraft === DEFAULT_CONFIG.promptTemplate)}
                onReset={() => {
                  setPromptDraft(DEFAULT_CONFIG.promptTemplate)
                  if (promptOverridden) void savePrompt.commit(null)
                }}
              />
            </div>
          </div>
          <div className="dsh-fbcs-textarea-wrap">
            <textarea
              id={promptId}
              className="dsh-fbcs-textarea dsh-fbcs-textarea-tall"
              value={promptDraft}
              disabled={!canEdit}
              data-dsh-fbcs-prompt-input=""
              aria-describedby={`${promptId}-help${promptFeedbackKey !== undefined ? ` ${promptId}-status` : ''}`}
              onFocus={() => { setPromptFocused(true) }}
              onBlur={() => {
                setPromptFocused(false)
                commitPrompt()
              }}
              onChange={(event) => {
                setPromptDraft(event.currentTarget.value)
              }}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                  event.preventDefault()
                  commitPrompt()
                } else if (event.key === 'Escape') {
                  setPromptDraft(configuredPrompt)
                  event.currentTarget.blur()
                }
              }}
            />
          </div>
          {promptFeedbackKey !== undefined && (
            <p
              id={`${promptId}-status`}
              className="knobs-feedback dsh-fbcs-field-feedback"
              role={knobsFeedbackTone(promptFeedbackKey)}
            >
              {t(promptFeedbackKey)}
            </p>
          )}
        </div>
      </KnobItem>

      <KnobItem>
        <div className="dsh-fbcs-field-block" aria-busy={openingBusy || undefined}>
          <div className="dsh-fbcs-field-head">
            <span className="knobs-icon" aria-hidden="true">
              <IconNewChatOutlineMedium size={16} />
            </span>
            <div className="knobs-copy">
              <div className="knobs-title-line">
                <label className="knobs-title" htmlFor={openingId}>{t('openingLabel')}</label>
                {openingBusy && <StateDot state="ongoing" size={12} />}
              </div>
              <p id={`${openingId}-help`} className="knobs-desc">{t('openingDesc')}</p>
              {openingOverridden && openingDraft.trim() === '' && (
                <p className={KNOBS_PREVIEW_CLASS}>{t('openingEmptyHint')}</p>
              )}
            </div>
            <div className="dsh-fbcs-field-action">
              <ResetButton
                ariaLabel={t('resetOpening')}
                tooltip={t('reset')}
                disabled={!canEdit || (!openingOverridden && openingDraft === defaultOpening)}
                onReset={() => {
                  setOpeningDraft(defaultOpening)
                  if (openingOverridden) void saveOpening.commit(null)
                }}
              />
            </div>
          </div>
          <div className="dsh-fbcs-textarea-wrap">
            <textarea
              id={openingId}
              className="dsh-fbcs-textarea"
              value={openingDraft}
              disabled={!canEdit}
              data-dsh-fbcs-opening-input=""
              aria-describedby={`${openingId}-help${openingFeedbackKey !== undefined ? ` ${openingId}-status` : ''}`}
              onFocus={() => { setOpeningFocused(true) }}
              onBlur={() => {
                setOpeningFocused(false)
                commitOpening()
              }}
              onChange={(event) => {
                setOpeningDraft(event.currentTarget.value)
              }}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                  event.preventDefault()
                  commitOpening()
                } else if (event.key === 'Escape') {
                  setOpeningDraft(effectiveOpening)
                  event.currentTarget.blur()
                }
              }}
            />
          </div>
          {openingFeedbackKey !== undefined && (
            <p
              id={`${openingId}-status`}
              className="knobs-feedback dsh-fbcs-field-feedback"
              role={knobsFeedbackTone(openingFeedbackKey)}
            >
              {t(openingFeedbackKey)}
            </p>
          )}
        </div>
      </KnobItem>
    </KnobsPanel>
  )
}

export function ContextSwitchSettings(props: SettingsProps): ReactNode {
  if (props.view !== 'page') return null
  return <SettingsFormBody form={props.form} t={props.t} />
}
