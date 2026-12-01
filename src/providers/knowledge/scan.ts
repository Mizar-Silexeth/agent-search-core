import { constants } from 'node:fs'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import type { ProviderDiagnostic } from '../../types.js'
import { chunkKnowledgeFile, normalizeContent } from './chunk.js'
import type {
  KnowledgeChunk,
  ResolvedKnowledgeOptions,
} from './types.js'

export interface KnowledgeScanResult {
  readonly chunks: readonly KnowledgeChunk[]
  readonly diagnostics: readonly ProviderDiagnostic[]
  readonly fileCount: number
  readonly omittedChunks: number
}

interface ScanState {
  readonly options: ResolvedKnowledgeOptions
  readonly signal: AbortSignal
  readonly chunks: KnowledgeChunk[]
  readonly diagnostics: ProviderDiagnostic[]
  fileCount: number
  totalBytes: number
  omittedChunks: number
  skippedSymlinks: number
  skippedHidden: number
  stoppedByLimit: boolean
}

export async function scanKnowledgeRoots(
  configuredRoots: readonly string[],
  options: ResolvedKnowledgeOptions,
  signal: AbortSignal,
): Promise<KnowledgeScanResult> {
  const state: ScanState = {
    options,
    signal,
    chunks: [],
    diagnostics: [],
    fileCount: 0,
    totalBytes: 0,
    omittedChunks: 0,
    skippedSymlinks: 0,
    skippedHidden: 0,
    stoppedByLimit: false,
  }

  const roots = await resolveRoots(configuredRoots, state.diagnostics, options.includeAbsolutePaths)
  for (const root of roots) {
    signal.throwIfAborted()
    if (state.stoppedByLimit) break
    await walkDirectory(root, root, state)
  }

  if (state.skippedSymlinks > 0) {
    addDiagnostic(state.diagnostics, {
      level: 'info',
      code: 'knowledge_symlinks_skipped',
      message: `Skipped ${state.skippedSymlinks} symbolic link(s); links are not followed.`,
      provider: 'knowledge',
      metadata: { count: state.skippedSymlinks },
    })
  }
  if (state.skippedHidden > 0) {
    addDiagnostic(state.diagnostics, {
      level: 'info',
      code: 'knowledge_hidden_skipped',
      message: `Skipped ${state.skippedHidden} hidden file(s) or directory(s).`,
      provider: 'knowledge',
      metadata: { count: state.skippedHidden },
    })
  }
  if (state.stoppedByLimit) {
    addDiagnostic(state.diagnostics, {
      level: 'warn',
      code: 'knowledge_scan_limit',
      message: 'Knowledge scan stopped at the configured file or byte limit.',
      provider: 'knowledge',
      metadata: {
        fileCount: state.fileCount,
        totalBytes: state.totalBytes,
        maxFiles: options.maxFiles,
        maxTotalBytes: options.maxTotalBytes,
      },
    })
  }

  return {
    chunks: state.chunks,
    diagnostics: state.diagnostics,
    fileCount: state.fileCount,
    omittedChunks: state.omittedChunks,
  }
}

async function resolveRoots(
  configuredRoots: readonly string[],
  diagnostics: ProviderDiagnostic[],
  includeAbsolutePaths: boolean,
): Promise<string[]> {
  const roots: string[] = []
  const seen = new Set<string>()
  for (const configured of configuredRoots) {
    const absolute = path.resolve(configured)
    const display = displayPath(absolute, undefined, includeAbsolutePaths)
    try {
      const canonical = await realpath(absolute)
      const info = await stat(canonical)
      if (!info.isDirectory()) {
        addDiagnostic(diagnostics, {
          level: 'warn',
          code: 'knowledge_root_not_directory',
          message: `Configured knowledge root is not a directory: ${display}`,
          provider: 'knowledge',
          metadata: { root: display },
        })
        continue
      }
      if (!seen.has(canonical)) {
        seen.add(canonical)
        roots.push(canonical)
      }
    } catch (error) {
      addDiagnostic(diagnostics, {
        level: 'warn',
        code: 'knowledge_root_unavailable',
        message: `Unable to read configured knowledge root: ${display}`,
        provider: 'knowledge',
        metadata: { root: display, error: errorMessage(error, includeAbsolutePaths) },
      })
    }
  }
  return roots
}

async function walkDirectory(directory: string, root: string, state: ScanState): Promise<void> {
  state.signal.throwIfAborted()
  if (state.stoppedByLimit) return

  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    const display = displayPath(directory, root, state.options.includeAbsolutePaths)
    addDiagnostic(state.diagnostics, {
      level: 'warn',
      code: 'knowledge_directory_unreadable',
      message: `Unable to list knowledge directory: ${display}`,
      provider: 'knowledge',
      metadata: { directory: display, error: errorMessage(error, state.options.includeAbsolutePaths) },
    })
    return
  }

  entries.sort((left, right) => left.name.localeCompare(right.name))
  for (const entry of entries) {
    state.signal.throwIfAborted()
    if (state.stoppedByLimit) return
    if (!state.options.includeHidden && entry.name.startsWith('.')) {
      state.skippedHidden += 1
      continue
    }
    if (entry.isSymbolicLink()) {
      state.skippedSymlinks += 1
      continue
    }

    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      let canonicalDirectory: string
      try {
        canonicalDirectory = await realpath(entryPath)
      } catch (error) {
        const display = displayPath(entryPath, root, state.options.includeAbsolutePaths)
        addDiagnostic(state.diagnostics, {
          level: 'warn',
          code: 'knowledge_directory_unreadable',
          message: `Unable to resolve knowledge directory: ${display}`,
          provider: 'knowledge',
          metadata: { directory: display, error: errorMessage(error, state.options.includeAbsolutePaths) },
        })
        continue
      }
      if (!isWithin(root, canonicalDirectory)) {
        const display = displayPath(entryPath, root, state.options.includeAbsolutePaths)
        addDiagnostic(state.diagnostics, {
          level: 'warn',
          code: 'knowledge_outside_root_skipped',
          message: `Skipped directory outside configured root: ${display}`,
          provider: 'knowledge',
          metadata: {
            path: display,
            root: displayPath(root, undefined, state.options.includeAbsolutePaths),
          },
        })
        continue
      }
      await walkDirectory(canonicalDirectory, root, state)
      continue
    }
    if (!entry.isFile()) continue
    if (!state.options.extensions.has(path.extname(entry.name).toLowerCase())) continue
    if (state.fileCount >= state.options.maxFiles) {
      state.stoppedByLimit = true
      return
    }

    await readKnowledgeFile(entryPath, root, state)
  }
}

async function readKnowledgeFile(filePath: string, root: string, state: ScanState): Promise<void> {
  let canonicalFile: string
  try {
    canonicalFile = await realpath(filePath)
  } catch (error) {
    const display = displayPath(filePath, root, state.options.includeAbsolutePaths)
    addDiagnostic(state.diagnostics, {
      level: 'warn',
      code: 'knowledge_file_unreadable',
      message: `Unable to resolve knowledge file: ${display}`,
      provider: 'knowledge',
      metadata: { filePath: display, error: errorMessage(error, state.options.includeAbsolutePaths) },
    })
    return
  }
  if (!isWithin(root, canonicalFile)) {
    const display = displayPath(filePath, root, state.options.includeAbsolutePaths)
    addDiagnostic(state.diagnostics, {
      level: 'warn',
      code: 'knowledge_outside_root_skipped',
      message: `Skipped file outside configured root: ${display}`,
      provider: 'knowledge',
      metadata: {
        filePath: display,
        root: displayPath(root, undefined, state.options.includeAbsolutePaths),
      },
    })
    return
  }

  let handle: Awaited<ReturnType<typeof open>> | undefined
  const display = displayPath(filePath, root, state.options.includeAbsolutePaths)
  try {
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
    handle = await open(canonicalFile, flags)
    const info = await handle.stat()
    if (!info.isFile()) return
    if (info.size > state.options.maxFileBytes) {
      addDiagnostic(state.diagnostics, {
        level: 'warn',
        code: 'knowledge_file_too_large',
        message: `Skipped knowledge file larger than ${state.options.maxFileBytes} bytes: ${display}`,
        provider: 'knowledge',
        metadata: { filePath: display, size: info.size, maxFileBytes: state.options.maxFileBytes },
      })
      return
    }
    if (state.totalBytes + info.size > state.options.maxTotalBytes) {
      state.stoppedByLimit = true
      return
    }

    const { bytesRead, text } = await readBoundedUtf8(handle, state.options.maxFileBytes)
    if (bytesRead > state.options.maxFileBytes) {
      addDiagnostic(state.diagnostics, {
        level: 'warn',
        code: 'knowledge_file_too_large',
        message: `Skipped knowledge file larger than ${state.options.maxFileBytes} bytes: ${display}`,
        provider: 'knowledge',
        metadata: { filePath: display, size: bytesRead, maxFileBytes: state.options.maxFileBytes },
      })
      return
    }
    if (state.totalBytes + bytesRead > state.options.maxTotalBytes) {
      state.stoppedByLimit = true
      return
    }

    state.totalBytes += bytesRead
    state.fileCount += 1
    const content = normalizeContent(text)
    if (content.trim().length === 0) return

    const result = chunkKnowledgeFile(
      {
        filePath: canonicalFile,
        rootPath: root,
        relativePath: path.relative(root, canonicalFile),
        content,
      },
      state.options.maxChunkChars,
      state.options.maxChunksPerFile,
    )
    state.chunks.push(...result.chunks)
    state.omittedChunks += result.omittedChunks
    if (result.omittedChunks > 0) {
      addDiagnostic(state.diagnostics, {
        level: 'warn',
        code: 'knowledge_chunk_limit',
        message: `Omitted ${result.omittedChunks} chunk(s) from ${display}.`,
        provider: 'knowledge',
        metadata: { filePath: display, omittedChunks: result.omittedChunks },
      })
    }
  } catch (error) {
    addDiagnostic(state.diagnostics, {
      level: 'warn',
      code: 'knowledge_file_unreadable',
      message: `Unable to read knowledge file: ${display}`,
      provider: 'knowledge',
      metadata: { filePath: display, error: errorMessage(error, state.options.includeAbsolutePaths) },
    })
  } finally {
    if (handle !== undefined) {
      try {
        await handle.close()
      } catch {
        // The read result remains valid; a close failure must not mask it.
      }
    }
  }
}

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  return relative === ''
    || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

function addDiagnostic(diagnostics: ProviderDiagnostic[], diagnostic: ProviderDiagnostic): void {
  if (diagnostics.length >= 50) return
  diagnostics.push(diagnostic)
}

async function readBoundedUtf8(
  handle: Awaited<ReturnType<typeof open>>,
  maxBytes: number,
): Promise<{ bytesRead: number; text: string }> {
  const buffer = Buffer.allocUnsafe(maxBytes + 1)
  let offset = 0
  while (offset < buffer.length) {
    const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
    if (bytesRead === 0) break
    offset += bytesRead
  }
  return {
    bytesRead: offset,
    text: buffer.subarray(0, offset).toString('utf8'),
  }
}

function displayPath(
  filePath: string,
  root: string | undefined,
  includeAbsolutePaths: boolean,
): string {
  if (includeAbsolutePaths) return filePath
  if (root !== undefined) {
    const relative = path.relative(root, filePath)
    if (relative === '') return '.'
    if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
      return relative
    }
  }
  return path.basename(filePath) || '<knowledge-root>'
}

function errorMessage(error: unknown, includeAbsolutePaths = true): string {
  const message = error instanceof Error ? error.message : String(error)
  if (includeAbsolutePaths) return message
  return message
    .replace(/(?<![:/])\/(?:[^/\s"'`]+\/)*[^/\s"'`]+/g, '<redacted-path>')
    .replace(/[A-Za-z]:\\[^\s"'`]+/g, '<redacted-path>')
}
