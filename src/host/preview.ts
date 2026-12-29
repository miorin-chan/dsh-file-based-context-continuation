/** Global views have no Session to authorize a DSH file resource. */
import { constants, lstatSync, type Stats } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { parseRecordName } from '@miorin/file-based-context-continuation/core'
import {
  ContextContinuationError,
  DEADBEEF_ARCHIVE_DIR,
  SCRATCH_DIR_NAME,
  TEMPLATE_FILE_NAME,
  type ResolvedContextPaths,
} from '@miorin/file-based-context-continuation/node'

const PREVIEW_BYTES = 256 * 1024
const OPEN_READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

function checkedEntry(path: string, kind: 'directory' | 'file'): Stats {
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (!entry) throw new ContextContinuationError('not-found', 'Record preview file not found.')
  if (kind === 'directory' ? !entry.isDirectory() : !entry.isFile()) {
    throw new ContextContinuationError('outside-context', 'Record preview requires a regular file under a record directory.')
  }
  return entry
}

function validatePreviewFile(rawFile: string): readonly string[] {
  if (rawFile === '' || rawFile.includes('\0') || rawFile.includes('\\')) {
    throw new ContextContinuationError('outside-context', 'Invalid preview file path.')
  }
  if (rawFile.startsWith('/') || rawFile.endsWith('/')) {
    throw new ContextContinuationError('outside-context', 'Invalid preview file path.')
  }
  const segments = rawFile.split('/')
  if (segments.length < 1 || segments.length > 2) {
    throw new ContextContinuationError('outside-context', 'Preview file must be at most two segments deep.')
  }
  if (segments[0] === SCRATCH_DIR_NAME) {
    throw new ContextContinuationError('outside-context', 'Cannot preview files under scratch/.')
  }
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..' || segment.startsWith('.')) {
      throw new ContextContinuationError('outside-context', 'Invalid preview file path segment.')
    }
  }
  return segments
}

/**
 * Accept only the exact relative `taskDir` emitted by `list` and an optional
 * 1–2 segment non-dot, non-`scratch` regular UTF-8 file relative to it.
 */
export async function previewRecord(
  paths: ResolvedContextPaths,
  task: string,
  signal: AbortSignal,
  rawFile?: string,
) {
  const record = parseRecordName(task.slice(task.lastIndexOf('/') + 1))
  if (!record) throw new ContextContinuationError('outside-context', 'Invalid record directory.')
  let directory = paths.contextDirAbs
  if (task !== `${paths.contextRef}/${record.name}`) {
    const bucket = [record.year, DEADBEEF_ARCHIVE_DIR].find(value => task === `${paths.archiveBaseRef}/${value}/${record.name}`)
    if (!bucket) throw new ContextContinuationError('outside-context', 'Invalid record directory.')
    directory = join(paths.archiveBaseAbs, bucket)
    checkedEntry(directory, 'directory')
  }
  const recordDir = join(directory, record.name)
  checkedEntry(recordDir, 'directory')
  const segments = rawFile === undefined ? [TEMPLATE_FILE_NAME] : validatePreviewFile(rawFile)
  let file = recordDir
  if (segments.length === 2) {
    file = join(file, segments[0]!)
    checkedEntry(file, 'directory')
  }
  file = join(file, segments.at(-1)!)
  const expected = checkedEntry(file, 'file')
  const handle = await open(file, OPEN_READ_FLAGS)
  try {
    signal.throwIfAborted()
    const actual = await handle.stat()
    if (!actual.isFile() || actual.dev !== expected.dev || actual.ino !== expected.ino) {
      throw new ContextContinuationError('outside-context', 'Record changed while opening its file.')
    }
    const buffer = Buffer.alloc(PREVIEW_BYTES + 1)
    let length = 0
    while (length < buffer.length) {
      signal.throwIfAborted()
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length)
      if (bytesRead === 0) break
      length += bytesRead
    }
    signal.throwIfAborted()
    const truncated = length > PREVIEW_BYTES
    const bytes = buffer.subarray(0, Math.min(length, PREVIEW_BYTES))
    if (bytes.includes(0)) throw new ContextContinuationError('invalid-input', 'Expected a UTF-8 record file.')
    // Streaming skips a trailing partial UTF-8 sequence at the byte cap.
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated })
    return {
      ok: true,
      action: 'preview',
      ...(rawFile === undefined ? {} : { file: rawFile }),
      text,
      truncated,
    }
  } finally {
    await handle.close()
  }
}
