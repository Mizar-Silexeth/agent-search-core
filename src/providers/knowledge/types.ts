export type KnowledgeEngineMode = 'auto' | 'sqlite' | 'memory'

export interface KnowledgeProviderOptions {
  /** Authoritative roots. `context.config.roots` is only a fallback when this is omitted. */
  readonly roots?: readonly string[]
  /** `auto` uses SQLite FTS5 when available and otherwise uses the memory index. */
  readonly engine?: KnowledgeEngineMode
  readonly extensions?: readonly string[]
  readonly maxFiles?: number
  readonly maxFileBytes?: number
  readonly maxTotalBytes?: number
  readonly maxChunkChars?: number
  readonly maxChunksPerFile?: number
  readonly includeHidden?: boolean
  /** Expose absolute filesystem paths and `file://` URLs. Defaults to false. */
  readonly includeAbsolutePaths?: boolean
}

export interface ResolvedKnowledgeOptions {
  readonly roots: readonly string[]
  readonly engine: KnowledgeEngineMode
  readonly extensions: ReadonlySet<string>
  readonly maxFiles: number
  readonly maxFileBytes: number
  readonly maxTotalBytes: number
  readonly maxChunkChars: number
  readonly maxChunksPerFile: number
  readonly includeHidden: boolean
  readonly includeAbsolutePaths: boolean
}

export interface KnowledgeChunk {
  readonly filePath: string
  readonly rootPath: string
  readonly relativePath: string
  readonly sourceContent: string
  readonly text: string
  readonly startOffset: number
  readonly endOffset: number
  readonly lineStart: number
  readonly lineEnd: number
  readonly heading?: string
  readonly headingText?: string
  readonly part?: number
}

export interface KnowledgeFile {
  readonly filePath: string
  readonly rootPath: string
  readonly relativePath: string
  readonly content: string
}

export interface TokenPosition {
  readonly term: string
  readonly start: number
  readonly end: number
}

export interface RawSearchMatch {
  readonly chunk: KnowledgeChunk
  readonly score: number
}
