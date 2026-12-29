/**
 * Detail-page settings panel (`plugins.bundle.config`) built with
 * `@miorin/dsh-plugin-knobs-ui` and `@deepseek-ai/dsh-client-ui-primitives`.
 */

import { useCallback, useId, useSyncExternalStore, type ReactNode } from 'react'
import {
  Button,
  IconContextInjectionOutlineMedium,
  IconListPenOutlineMedium,
  IconNewChatOutlineMedium,
  IconRefreshOutlineRegular,
  IconWarningOutlineRegular,
  Input,
  StateDot,
  Switch,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { PluginConfigViewProps } from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { WorkbenchPreference } from '@miorin/dsh-atelier'
import {
  KNOBS_INPUT_GROUP_CLASS,
  KNOBS_PREVIEW_CLASS,
  KnobRow,
  KnobTextarea,
  KnobsPanel,
  knobResetButtonProps,
  knobsFeedbackKey,
  knobsFeedbackTone,
  useKnobField,
  useKnobNumberDraft,
  useKnobSave,
  useKnobTextDraft,
} from '@miorin/dsh-plugin-knobs-ui'
import {
  DEFAULT_CONFIG,
  builtinPromptTemplate,
  normalizeTemplateConfig,
  type TemplateConfig,
} from '@miorin/file-based-context-continuation/core'
import { DEFAULT_ACTIVE_WARNING_THRESHOLD, ENTRY_ID, PACKAGE_NAME, type PluginConfig } from '../lib/dsh.js'
import { ContextIcon } from './icon.js'

export interface SettingsInjected {
  readonly form: ConfigForm<PluginConfig>
  readonly preference: WorkbenchPreference
}

type SettingsProps = PluginConfigViewProps & InjectFace<SettingsInjected> & PropsLocale<typeof ENTRY_ID>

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
  resetLabel,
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
  readonly resetLabel: string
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
        <Button
          {...knobResetButtonProps(resetLabel)}
          icon={<IconRefreshOutlineRegular />}
          disabled={!canEdit || (!overridden && textDraft.draft === resetValue)}
          onPointerDown={textDraft.preventBlurOnPointerDown}
          onClick={() => {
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

function SettingsFormBody({ form, preference, t }: SettingsInjected & Pick<SettingsProps, 't'>): ReactNode {
  const enabled = useSyncExternalStore(preference.subscribe, preference.getSnapshot)
  const preferenceDescId = useId()
  const subscribe = useCallback((listener: () => void) => form.subscribe(listener), [form])
  const getSnapshot = useCallback(() => form.getSnapshot(), [form])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
  const { status, value, writable } = snapshot
  const canEdit = status === 'ready' && writable

  const placeholderDescId = useId()

  const configuredPlaceholder = typeof value?.placeholderByDefault === 'boolean'
    ? value.placeholderByDefault
    : DEFAULT_CONFIG.placeholderByDefault
  const promptCfg = normalizeTemplateConfig(value?.prompt)
  const openingCfg = normalizeTemplateConfig(value?.opening)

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

  const placeholderField = useKnobField<boolean>({
    value: configuredPlaceholder,
    status,
    writable,
    save: next => (next ? form.set('placeholderByDefault', true) : form.unset('placeholderByDefault')),
  })

  const placeholderFeedback = placeholderField.rowFeedback(t, `${placeholderDescId}-status`)
  const thresholdId = useId()
  const threshold = useKnobField<number>({
    value: value?.activeWarningThreshold ?? DEFAULT_ACTIVE_WARNING_THRESHOLD,
    status,
    writable,
    save: next => next === DEFAULT_ACTIVE_WARNING_THRESHOLD
      ? form.unset('activeWarningThreshold')
      : form.set('activeWarningThreshold', next),
  })
  const draft = useKnobNumberDraft({
    value: threshold.value,
    defaultValue: DEFAULT_ACTIVE_WARNING_THRESHOLD,
    canEdit: !threshold.disabled,
    parse: raw => /^\d+$/.test(raw.trim()) && Number.isSafeInteger(Number(raw)) ? Number(raw) : undefined,
    onCommitValue: next => { void threshold.commit(next) },
  })
  const feedbackId = `${thresholdId}-status`
  const feedback = draft.invalid
    ? { id: feedbackId, text: t('thresholdInvalid'), tone: 'alert' as const }
    : threshold.rowFeedback(t, feedbackId)

  return (
    <KnobsPanel
      scope={PACKAGE_NAME}
      heading={t('settingsTitle')}
      data-dsh-fbcc-settings=""
    >
      <KnobRow
        data-dsh-fbcc-workbench-switch=""
        icon={<ContextIcon size={16} />}
        title={t('workbenchLabel')}
        description={t('workbenchHint')}
        descriptionId={preferenceDescId}
        onTitleClick={() => preference.setEnabled(!enabled)}
        control={<Switch checked={enabled} label={t('workbenchLabel')} describedBy={preferenceDescId}
          onChange={next => preference.setEnabled(next)} />}
      />
      <KnobRow
        aria-busy={placeholderField.busy || undefined}
        data-dsh-fbcc-placeholder-switch=""
        icon={<IconListPenOutlineMedium size={16} />}
        title={t('placeholderLabel')}
        onTitleClick={placeholderField.canEdit ? () => {
          void placeholderField.commit(!placeholderField.value)
        } : undefined}
        indicator={placeholderField.busy ? <StateDot state="ongoing" size={12} /> : undefined}
        description={t('placeholderDesc')}
        descriptionId={placeholderDescId}
        feedback={placeholderFeedback}
        control={(
          <Switch
            checked={placeholderField.value}
            disabled={placeholderField.disabled}
            label={t('placeholderLabel')}
            describedBy={`${placeholderDescId}${placeholderFeedback !== undefined ? ` ${placeholderFeedback.id}` : ''}`}
            onChange={(next) => {
              void placeholderField.commit(next)
            }}
          />
        )}
      />

      <KnobRow
        data-dsh-fbcc-threshold=""
        aria-busy={threshold.busy || undefined}
        icon={<IconWarningOutlineRegular size={16} />}
        title={t('thresholdLabel')}
        titleFor={thresholdId}
        description={t('thresholdDesc')}
        descriptionId={`${thresholdId}-help`}
        feedback={feedback}
        indicator={threshold.busy ? <StateDot state="ongoing" size={12} /> : undefined}
        control={(
          <div className={KNOBS_INPUT_GROUP_CLASS}>
            <Input
              {...draft.fieldProps}
              id={thresholdId}
              inputMode="numeric"
              style={{ width: 78 }}
              disabled={threshold.disabled}
              aria-invalid={draft.invalid || undefined}
              aria-describedby={`${thresholdId}-help${feedback ? ` ${feedbackId}` : ''}`}
            />
            <Button
              {...knobResetButtonProps(t('reset'), t('thresholdLabel'))}
              icon={<IconRefreshOutlineRegular />}
              disabled={threshold.disabled || !draft.canReset}
              onPointerDown={draft.preventBlurOnPointerDown}
              onClick={draft.resetToDefault}
            />
          </div>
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
        resetLabel={t('resetPrompt')}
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
        resetLabel={t('resetOpening')}
        onSave={next => (next === null ? form.unset('opening') : form.set('opening', toTemplateConfig(next)))}
        t={t}
      />
    </KnobsPanel>
  )
}

export function ContextContinuationSettings(props: SettingsProps): ReactNode {
  if (props.view !== 'page') return null
  return <SettingsFormBody form={props.form} preference={props.preference} t={props.t} />
}
