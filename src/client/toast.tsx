/**
 * Frame-wide transient `Toast` controller mounted on `shell.overlay` so record
 * mutation outcomes survive tab switches and panel unmounts without shifting
 * the list layout.
 */

import { useSyncExternalStore, type ReactNode } from 'react'
import { IconWarningOutlineRegular, Toast } from '@deepseek-ai/dsh-client-ui-primitives'

export interface FbccToastAction {
  readonly label: string
  readonly prefix?: string
  readonly onClick: () => void
}

export interface FbccToastPayload {
  readonly text: string
  readonly tone?: 'success' | 'error' | 'info'
  readonly holdMs?: number
  readonly actions?: readonly FbccToastAction[]
}

export interface FbccToastEntry extends FbccToastPayload {
  readonly seq: number
}

export interface FbccToastStore {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => FbccToastEntry | null
  readonly show: (payload: FbccToastPayload) => void
  readonly dismiss: (seq?: number) => void
}

/** Create an external store managing the single active FBCC toast banner. */
export function createFbccToastStore(): FbccToastStore {
  let current: FbccToastEntry | null = null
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
    show(payload) {
      seq += 1
      current = { ...payload, seq }
      emit()
    },
    dismiss(targetSeq) {
      if (current === null) return
      if (targetSeq !== undefined && current.seq !== targetSeq) return
      current = null
      emit()
    },
  }
}

/** `shell.overlay` component rendering the active DSH native `Toast`. */
export function FbccToastOverlay({ store }: { readonly store: FbccToastStore }): ReactNode {
  const entry = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  if (entry === null || typeof Toast !== 'function') return null
  const isSuccess = entry.tone === 'success'
  const holdMs = entry.holdMs ?? (
    entry.tone === 'error' ? 5000 : entry.actions && entry.actions.length > 0 ? 5500 : 3000
  )
  return (
    <Toast
      key={entry.seq}
      text={entry.text}
      holdMs={holdMs}
      {...(isSuccess
        ? { tone: 'success' as const }
        : { icon: typeof IconWarningOutlineRegular === 'function' ? <IconWarningOutlineRegular size={16} /> : undefined })}
      {...(entry.actions && entry.actions.length > 0
        ? {
            actions: entry.actions.map(action => ({
              label: action.label,
              ...(action.prefix !== undefined ? { prefix: action.prefix } : {}),
              onClick: () => {
                action.onClick()
                store.dismiss(entry.seq)
              },
            })),
          }
        : {})}
      onDone={() => { store.dismiss(entry.seq) }}
    />
  )
}
