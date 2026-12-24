/**
 * Detail-page settings panel (`plugins.bundle.config`) built with
 * `@miorin/dsh-plugin-knobs-ui` and `@deepseek-ai/dsh-client-ui-primitives`.
 */

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  Button,
  IconContextInjectionOutlineMedium,
  IconFolderOpenOutlineMedium,
  IconListPenOutlineMedium,
  IconNewChatOutlineMedium,
  IconRefreshOutlineRegular,
  Input,
  StateDot,
  Switch,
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
  builtinPromptTemplate,
  hasUserOverride,
  normalizeTemplateConfig,
  validateContextDir,
  type ContextDirError,
  type ContextContinuationConfig,
  type TemplateConfig,
} from '@miorin/file-based-context-continuation/core'
import { ENTRY_ID, PACKAGE_NAME } from '../lib/dsh.js'
import type { LabelKey } from './locales.js'

export interface SettingsInjected {
  readonly form: ConfigForm<ContextContinuationConfig>
}

type SettingsProps = PluginConfigViewProps & InjectFace<SettingsInjected> & PropsLocale<typeof ENTRY_ID>

const EXTRA_STYLES = `
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcc-dir-input {
  width: min(220px, 100%);
  min-width: 120px;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcc-field-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 12px 0;
}
[data-knobs-scope="${PACKAGE_NAME}"] .knobs-item:last-child > .dsh-fbcc-field-block {
  padding-bottom: 4px;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcc-field-head {
  display: flex;
  align-items: flex-start;
  gap: 10px 12px;
  min-width: 0;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcc-field-action {
  display: inline-flex;
  flex: none;
  align-items: center;
  margin-inline-start: 4px;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcc-textarea-wrap {
  padding-inline-start: 32px;
  min-width: 0;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcc-textarea {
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
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcc-textarea-tall {
  min-height: 132px;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcc-textarea:disabled {
  opacity: 0.6;
  cursor: default;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcc-textarea:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
[data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcc-field-feedback {
  margin: 0;
  padding-inline-start: 32px;
}
@media (hover: hover) {
  [data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcc-textarea:hover:not(:disabled):not(:focus-visible) {
    border-color: var(--dsw-alias-border-l3);
  }
}
@media (pointer: coarse) {
  [data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcc-textarea {
    font-size: 16px;
  }
}
@container (max-width: 520px) {
  [data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcc-textarea-wrap,
  [data-knobs-scope="${PACKAGE_NAME}"] .dsh-fbcc-field-feedback {
    padding-inline-start: 0;
  }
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

function TextareaKnobRow({
  icon,
  title,
  description,
  hint,
  effectiveValue,
  resetValue,
  overridden,
  canEdit,
  status,
  writable,
  tall = false,
  dataAttr,
  resetAriaLabel,
  resetTooltip,
  onSave,
  t,
}: {
  readonly icon: ReactNode
  readonly title: string
  readonly description: string
  readonly hint?: (draft: string) => string | undefined
  readonly effectiveValue: string
  readonly resetValue: string
  readonly overridden: boolean
  readonly canEdit: boolean
  readonly status: 'loading' | 'ready' | 'unavailable'
  readonly writable: boolean
  readonly tall?: boolean
  readonly dataAttr: 'data-dsh-fbcc-prompt-input' | 'data-dsh-fbcc-opening-input'
  readonly resetAriaLabel: string
  readonly resetTooltip: string
  readonly onSave: (next: string | null) => Promise<boolean>
  readonly t: SettingsProps['t']
}): ReactNode {
  const id = useId()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const skipBlurRef = useRef(false)
  const [draft, setDraft] = useState(effectiveValue)
  const [focused, setFocused] = useState(false)

  useEffect(() => {
    if (!focused) setDraft(effectiveValue)
  }, [effectiveValue, focused])

  const save = useKnobSave<string | null>(onSave)
  const busy = save.pending !== undefined || status === 'loading'
  const feedbackKey = knobsFeedbackKey({
    status,
    writable,
    saving: save.pending !== undefined,
    failed: save.failed,
  })
  const hintText = hint?.(draft)

  const commit = (): void => {
    if (!canEdit || draft === effectiveValue) return
    void save.commit(draft)
  }

  return (
    <KnobItem>
      <div className="dsh-fbcc-field-block" aria-busy={busy || undefined}>
        <div className="dsh-fbcc-field-head">
          <span className="knobs-icon" aria-hidden="true">{icon}</span>
          <div className="knobs-copy">
            <div className="knobs-title-line">
              <label className="knobs-title" htmlFor={id}>{title}</label>
              {busy && <StateDot state="ongoing" size={12} />}
            </div>
            <p id={`${id}-help`} className="knobs-desc">{description}</p>
            {hintText !== undefined && <p className={KNOBS_PREVIEW_CLASS}>{hintText}</p>}
          </div>
          <div className="dsh-fbcc-field-action">
            <ResetButton
              ariaLabel={resetAriaLabel}
              tooltip={resetTooltip}
              disabled={!canEdit || (!overridden && draft === resetValue)}
              onReset={() => {
                setDraft(resetValue)
                if (focused) {
                  skipBlurRef.current = true
                  textareaRef.current?.blur()
                }
                if (overridden) void save.commit(null)
              }}
            />
          </div>
        </div>
        <div className="dsh-fbcc-textarea-wrap">
          <textarea
            ref={textareaRef}
            id={id}
            className={tall ? 'dsh-fbcc-textarea dsh-fbcc-textarea-tall' : 'dsh-fbcc-textarea'}
            value={draft}
            disabled={!canEdit}
            {...{ [dataAttr]: '' }}
            aria-describedby={`${id}-help${feedbackKey !== undefined ? ` ${id}-status` : ''}`}
            onFocus={() => { setFocused(true) }}
            onBlur={() => {
              const skip = skipBlurRef.current
              skipBlurRef.current = false
              setFocused(false)
              if (!skip) commit()
            }}
            onChange={(event) => {
              setDraft(event.currentTarget.value)
            }}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                event.preventDefault()
                commit()
              } else if (event.key === 'Escape') {
                skipBlurRef.current = true
                setDraft(effectiveValue)
                event.currentTarget.blur()
              }
            }}
          />
        </div>
        {feedbackKey !== undefined && (
          <p
            id={`${id}-status`}
            className="knobs-feedback dsh-fbcc-field-feedback"
            role={knobsFeedbackTone(feedbackKey)}
          >
            {t(feedbackKey)}
          </p>
        )}
      </div>
    </KnobItem>
  )
}

function SettingsFormBody({ form, t }: {
  readonly form: ConfigForm<ContextContinuationConfig>
  readonly t: SettingsProps['t']
}): ReactNode {
  const subscribe = useCallback((listener: () => void) => form.subscribe(listener), [form])
  const getSnapshot = useCallback(() => form.getSnapshot(), [form])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const { status, value, user, writable } = snapshot
  const canEdit = status === 'ready' && writable

  const dirId = useId()
  const placeholderDescId = useId()
  const dirInputRef = useRef<HTMLInputElement>(null)
  const skipDirBlurRef = useRef(false)

  const configuredDir = typeof value?.contextDir === 'string' ? value.contextDir : DEFAULT_CONFIG.contextDir
  const configuredPlaceholder = typeof value?.placeholderByDefault === 'boolean'
    ? value.placeholderByDefault
    : DEFAULT_CONFIG.placeholderByDefault
  const promptCfg = normalizeTemplateConfig(value?.prompt)
  const openingCfg = normalizeTemplateConfig(value?.opening)

  const dirOverridden = hasUserOverride(user, 'contextDir')
  const promptOverridden = promptCfg.mode !== 'builtin'
  const openingOverridden = openingCfg.mode !== 'builtin'

  const defaultPrompt = builtinPromptTemplate(configuredPlaceholder)
  const effectivePrompt = promptCfg.mode === 'custom'
    ? promptCfg.template
    : promptCfg.mode === 'disabled'
      ? ''
      : defaultPrompt

  const defaultOpening = t('defaultOpening')
  const effectiveOpening = openingCfg.mode === 'custom'
    ? openingCfg.template
    : openingCfg.mode === 'disabled'
      ? ''
      : defaultOpening

  const toTemplateConfig = (draft: string): TemplateConfig =>
    draft.trim() === '' ? { mode: 'disabled' } : { mode: 'custom', template: draft }

  const [dirDraft, setDirDraft] = useState(configuredDir)
  const [dirFocused, setDirFocused] = useState(false)
  const [dirError, setDirError] = useState<ContextDirError | null>(null)

  useEffect(() => {
    if (!dirFocused) {
      setDirDraft(configuredDir)
      setDirError(null)
    }
  }, [configuredDir, dirFocused])

  const saveDir = useKnobSave<string | null>(next =>
    next === null ? form.unset('contextDir') : form.set('contextDir', next),
  )
  const savePlaceholder = useKnobSave<boolean | null>(next =>
    next === null ? form.unset('placeholderByDefault') : form.set('placeholderByDefault', next),
  )

  const dirBusy = saveDir.pending !== undefined || status === 'loading'
  const placeholderBusy = savePlaceholder.pending !== undefined || status === 'loading'
  const placeholderFeedbackKey = knobsFeedbackKey({
    status,
    writable,
    saving: savePlaceholder.pending !== undefined,
    failed: savePlaceholder.failed,
  })
  const placeholderFeedback = placeholderFeedbackKey !== undefined
    ? { id: `${placeholderDescId}-status`, text: t(placeholderFeedbackKey), tone: knobsFeedbackTone(placeholderFeedbackKey) }
    : undefined
  const dirFeedbackKey = knobsFeedbackKey({
    status,
    writable,
    saving: saveDir.pending !== undefined,
    failed: saveDir.failed,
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
      data-dsh-fbcc-settings=""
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
              ref={dirInputRef}
              id={dirId}
              className="dsh-fbcc-dir-input"
              value={dirDraft}
              disabled={!canEdit}
              aria-invalid={dirError !== null ? 'true' : undefined}
              aria-describedby={`${dirId}-help${dirFeedback !== undefined ? ` ${dirId}-status` : ''}`}
              onFocus={() => { setDirFocused(true) }}
              onBlur={() => {
                const skip = skipDirBlurRef.current
                skipDirBlurRef.current = false
                setDirFocused(false)
                if (!skip) commitDir()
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
                  skipDirBlurRef.current = true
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
                if (dirFocused) {
                  skipDirBlurRef.current = true
                  dirInputRef.current?.blur()
                }
                if (dirOverridden) void saveDir.commit(null)
              }}
            />
          </div>
        )}
      />

      <KnobRow
        aria-busy={placeholderBusy || undefined}
        data-dsh-fbcc-placeholder-switch=""
        icon={<IconListPenOutlineMedium size={16} />}
        title={t('placeholderLabel')}
        onTitleClick={canEdit ? () => {
          void savePlaceholder.commit(configuredPlaceholder ? null : true)
        } : undefined}
        indicator={placeholderBusy ? <StateDot state="ongoing" size={12} /> : undefined}
        description={t('placeholderDesc')}
        descriptionId={placeholderDescId}
        feedback={placeholderFeedback}
        control={(
          <Switch
            checked={configuredPlaceholder}
            disabled={!canEdit}
            label={t('placeholderLabel')}
            describedBy={`${placeholderDescId}${placeholderFeedback !== undefined ? ` ${placeholderFeedback.id}` : ''}`}
            onChange={(next) => {
              if (canEdit) void savePlaceholder.commit(next ? true : null)
            }}
          />
        )}
      />

      <TextareaKnobRow
        icon={<IconContextInjectionOutlineMedium size={16} />}
        title={t('promptLabel')}
        description={t('promptDesc')}
        hint={(draft) => {
          if (draft.trim() === '') return t('promptDisabledHint')
          if ((promptCfg.mode === 'custom' || draft !== defaultPrompt) && configuredPlaceholder && !draft.includes('{{lifecycle}}') && !draft.includes('.deadbeef')) {
            return t('promptPlaceholderAppendedHint')
          }
          return undefined
        }}
        effectiveValue={effectivePrompt}
        resetValue={defaultPrompt}
        overridden={promptOverridden}
        canEdit={canEdit}
        status={status}
        writable={writable}
        tall
        dataAttr="data-dsh-fbcc-prompt-input"
        resetAriaLabel={t('resetPrompt')}
        resetTooltip={t('reset')}
        onSave={next => (next === null ? form.unset('prompt') : form.set('prompt', toTemplateConfig(next)))}
        t={t}
      />

      <TextareaKnobRow
        icon={<IconNewChatOutlineMedium size={16} />}
        title={t('openingLabel')}
        description={t('openingDesc')}
        hint={draft => (openingOverridden && draft.trim() === '' ? t('openingEmptyHint') : undefined)}
        effectiveValue={effectiveOpening}
        resetValue={defaultOpening}
        overridden={openingOverridden}
        canEdit={canEdit}
        status={status}
        writable={writable}
        dataAttr="data-dsh-fbcc-opening-input"
        resetAriaLabel={t('resetOpening')}
        resetTooltip={t('reset')}
        onSave={next => (next === null ? form.unset('opening') : form.set('opening', toTemplateConfig(next)))}
        t={t}
      />
    </KnobsPanel>
  )
}

export function ContextContinuationSettings(props: SettingsProps): ReactNode {
  if (props.view !== 'page') return null
  return <SettingsFormBody form={props.form} t={props.t} />
}
