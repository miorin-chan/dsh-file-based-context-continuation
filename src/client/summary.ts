/**
 * Pure extractor for concise record summaries rendered inside the shared
 * context-record summary modal. Keeps zero DOM or framework imports.
 */

export interface ReadmeSummary {
  readonly excerpt: string
  readonly hasMore: boolean
}

const DEFAULT_MAX_LINES = 8
const DEFAULT_MAX_CHARS = 480

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/
const H1_RE = /^#\s+/
const H2_RE = /^##\s+(.+?)\s*#*$/
const HEADER_META_RE = /^-\s*(?:状态|开始日期|Status|State|Started|Date|Start Date)[：:]\s*.*$/iu
const EMPTY_META_RE = /^-\s*[^：:[\]]+[：:]\s*$/u
const EMPTY_CHECKBOX_RE = /^-\s*\[\s\]\s*$/
const PARENTHETICAL_HINT_RE = /^(?:（[^）]+）|\([^)]+\))$/

function isNoiseLine(trimmed: string): boolean {
  return HEADER_META_RE.test(trimmed)
    || EMPTY_META_RE.test(trimmed)
    || EMPTY_CHECKBOX_RE.test(trimmed)
    || PARENTHETICAL_HINT_RE.test(trimmed)
}

interface ParsedSection {
  readonly heading?: string
  readonly lines: readonly string[]
  readonly hasSubstantive: boolean
}

function trimEdgeBlanks(lines: readonly string[]): string[] {
  let start = 0
  let end = lines.length
  while (start < end && lines[start]!.trim() === '') start += 1
  while (end > start && lines[end - 1]!.trim() === '') end -= 1
  return lines.slice(start, end)
}

function parseFenceMarker(line: string): { readonly char: '`' | '~'; readonly length: number } | undefined {
  const match = FENCE_RE.exec(line)
  if (!match) return undefined
  const marker = match[1]!
  return { char: marker[0] as '`' | '~', length: marker.length }
}

function closesFence(line: string, fence: { readonly char: '`' | '~'; readonly length: number }): boolean {
  const marker = parseFenceMarker(line)
  if (!marker || marker.char !== fence.char || marker.length < fence.length) return false
  return line.slice(line.indexOf(marker.char) + marker.length).trim() === ''
}

function splitSections(markdown: string): { readonly lead: ParsedSection; readonly sections: readonly ParsedSection[] } {
  const rawLines = markdown.replace(/\r\n?/g, '\n').split('\n')
  let activeFence: { readonly char: '`' | '~'; readonly length: number } | undefined
  let skippedH1 = false

  let currentHeading: string | undefined
  let currentLines: string[] = []
  let currentHasSubstantive = false
  let lead: ParsedSection | undefined
  const sections: ParsedSection[] = []

  const flush = (): void => {
    const trimmed = trimEdgeBlanks(currentLines)
    const section: ParsedSection = {
      ...(currentHeading === undefined ? {} : { heading: currentHeading }),
      lines: trimmed,
      hasSubstantive: currentHasSubstantive,
    }
    if (lead === undefined) lead = section
    else sections.push(section)
    currentLines = []
    currentHasSubstantive = false
  }

  for (const line of rawLines) {
    if (activeFence !== undefined) {
      currentLines.push(line)
      currentHasSubstantive = true
      if (closesFence(line, activeFence)) activeFence = undefined
      continue
    }

    const fence = parseFenceMarker(line)
    if (fence !== undefined) {
      activeFence = fence
      currentLines.push(line)
      currentHasSubstantive = true
      continue
    }

    const trimmed = line.trim()
    if (!skippedH1 && currentHeading === undefined && !currentHasSubstantive) {
      if (trimmed === '') continue
      if (H1_RE.test(trimmed)) {
        skippedH1 = true
        continue
      }
    }

    const h2 = H2_RE.exec(trimmed)
    if (h2 !== null) {
      flush()
      currentHeading = h2[1]!.trim()
      continue
    }

    if (trimmed === '') {
      if (currentLines.length > 0) currentLines.push('')
      continue
    }

    if (isNoiseLine(trimmed)) continue

    currentLines.push(line)
    currentHasSubstantive = true
  }
  flush()

  return { lead: lead!, sections }
}

/**
 * Extract a bounded Markdown excerpt from a record README: prefers substantive
 * lead content before the first `## ` heading, otherwise uses the first
 * substantive `## ` section (demoted to `### ` for compact modal display).
 */
export function extractReadmeSummary(
  markdown: string,
  options?: { readonly maxLines?: number; readonly maxChars?: number },
): ReadmeSummary {
  const maxLines = options?.maxLines ?? DEFAULT_MAX_LINES
  const maxChars = options?.maxChars ?? DEFAULT_MAX_CHARS
  const { lead, sections } = splitSections(markdown)

  let chosenLines: string[]
  let hasMore = false

  if (lead.hasSubstantive) {
    chosenLines = [...lead.lines]
    hasMore = sections.some(section => section.hasSubstantive)
  } else {
    const firstIndex = sections.findIndex(section => section.hasSubstantive)
    if (firstIndex === -1) return { excerpt: '', hasMore: false }
    const first = sections[firstIndex]!
    chosenLines = first.heading ? [`### ${first.heading}`, '', ...first.lines] : [...first.lines]
    hasMore = sections.slice(firstIndex + 1).some(section => section.hasSubstantive)
  }

  let openFence: { readonly char: '`' | '~'; readonly length: number } | undefined
  let nonBlankCount = 0
  let charCount = 0
  let truncated = false
  const out: string[] = []

  for (const line of chosenLines) {
    const isBlank = line.trim() === ''
    const nextNonBlank = isBlank ? nonBlankCount : nonBlankCount + 1
    const addedChars = out.length === 0 ? line.length : line.length + 1
    const nextChars = charCount + addedChars

    if (!isBlank && (nextNonBlank > maxLines || nextChars > maxChars)) {
      if (out.length === 0) {
        const sliced = line.slice(0, Math.max(0, maxChars))
        out.push(sliced)
      }
      truncated = true
      break
    }

    if (openFence !== undefined) {
      if (closesFence(line, openFence)) openFence = undefined
    } else {
      const fence = parseFenceMarker(line)
      if (fence !== undefined) openFence = fence
    }

    out.push(line)
    nonBlankCount = nextNonBlank
    charCount = nextChars
  }

  while (out.length > 0 && out[out.length - 1]!.trim() === '') out.pop()

  if (openFence !== undefined) {
    out.push(openFence.char.repeat(openFence.length))
  }

  return {
    excerpt: out.join('\n'),
    hasMore: hasMore || truncated,
  }
}
