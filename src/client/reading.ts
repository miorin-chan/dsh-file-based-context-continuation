import { createReadingStore } from '@miorin/dsh-atelier'

export interface Reading {
  scope: 'active' | 'archived'
  search: string
  includeDeadbeef: boolean
  selected: string | null
  scroll: number
}

export function createRecordsReading() {
  return createReadingStore<Reading>('fbcc:records', value => {
    if (typeof value !== 'object' || value === null) return undefined
    const { scope, search, includeDeadbeef, selected, scroll } = value as Partial<Reading>
    if ((scope !== 'active' && scope !== 'archived') || typeof search !== 'string'
      || typeof includeDeadbeef !== 'boolean' || (selected !== null && typeof selected !== 'string')
      || typeof scroll !== 'number' || !Number.isFinite(scroll) || scroll < 0) return undefined
    return { scope, search, includeDeadbeef, selected, scroll }
  })
}
