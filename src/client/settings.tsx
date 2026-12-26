/**
 * Detail-page settings panel (`plugins.bundle.config`) built with
 * `@miorin/dsh-plugin-knobs-ui` and `@deepseek-ai/dsh-client-ui-primitives`.
 */

import { useCallback, useId, useState, useSyncExternalStore, type ReactNode } from 'react'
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
  KnobRow,
  KnobTextarea,
  KnobsPanel,
  knobsFeedbackKey,
  knobsFeedbackTone,
  useKnobSave,
  useKnobTextDraft,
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
  const save = useKnobSave<string | null>(onSave)
  const textDraft = useKnobTextDraft<HTMLTextAreaElement>({
    value: effectiveValue,
    resetValue,
    canEdit,
    multiline: true,
    onCommit: (draft) => {
      if (draft !== effectiveValue) void save.commit(draft)
    },
  })
  const busy = save.pending !== undefined || status === 'loading'
  const feedbackKey = knobsFeedbackKey({
    status,
    writable,
    saving: save.pending !== undefined,
    failed: save.failed,
  })
  const feedback = feedbackKey !== undefined
    ? { id: `${id}-status`, text: t(feedbackKey), tone: knobsFeedbackTone(feedbackKey) }
    : undefined
  const hintText = hint?.(textDraft.draft)

  return (
    <KnobRow
      aria-busy={busy || undefined}
      icon={icon}
      title={title}
      titleFor={id}
      indicator={busy ? <StateDot state="ongoing" size={12} /> : undefined}
      description={description}
      descriptionId={`${id}-help`}
      extraCopy={hintText !== undefined ? <p className={KNOBS_PREVIEW_CLASS}>{hintText}</p> : undefined}
      feedback={feedback}
      control={(
        <ResetButton
          ariaLabel={resetAriaLabel}
          tooltip={resetTooltip}
          disabled={!canEdit || (!overridden && textDraft.draft === resetValue)}
          onReset={() => {
            textDraft.reset()
            if (overridden) void save.commit(null)
          }}
        />
      )}
      below={(
        <KnobTextarea
          {...textDraft.fieldProps}
          id={id}
          tall={tall}
          disabled={!canEdit}
          {...{ [dataAttr]: '' }}
          aria-describedby={`${id}-help${feedback !== undefined ? ` ${feedback.id}` : ''}`}
        />
      )}
    />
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

  const [dirError, setDirError] = useState<ContextDirError | null>(null)

  const saveDir = useKnobSave<string | null>(next =>
    next === null ? form.unset('contextDir') : form.set('contextDir', next),
  )
  const savePlaceholder = useKnobSave<boolean | null>(next =>
    next === null ? form.unset('placeholderByDefault') : form.set('placeholderByDefault', next),
  )

  const dirText = useKnobTextDraft<HTMLInputElement>({
    value: configuredDir,
    resetValue: DEFAULT_CONFIG.contextDir,
    canEdit,
    onCommit: (draft) => {
      const check = validateContextDir(draft)
      if (!check.ok) {
        setDirError(check.reason)
        return
      }
      setDirError(null)
      if (check.normalized !== configuredDir) void saveDir.commit(check.normalized)
      return check.normalized
    },
    onDraftChange: (next) => {
      if (dirError !== null) {
        const check = validateContextDir(next)
        setDirError(check.ok ? null : check.reason)
      }
    },
    onCancel: () => {
      setDirError(null)
    },
  })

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
              {...dirText.fieldProps}
              id={dirId}
              className="dsh-fbcc-dir-input"
              disabled={!canEdit}
              aria-invalid={dirError !== null ? 'true' : undefined}
              aria-describedby={`${dirId}-help${dirFeedback !== undefined ? ` ${dirId}-status` : ''}`}
            />
            <ResetButton
              ariaLabel={t('resetDir')}
              tooltip={t('reset')}
              disabled={!canEdit || (!dirOverridden && dirText.draft === DEFAULT_CONFIG.contextDir && dirError === null)}
              onReset={() => {
                dirText.reset()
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
