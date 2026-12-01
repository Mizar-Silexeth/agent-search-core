import type { EvidenceCitation } from '../types.js'

export type VectorInput = readonly number[] | Float32Array

export interface IndexDocument {
  readonly url: string
  readonly title: string
  readonly content: string
  readonly citations: readonly EvidenceCitation[]
  readonly metadata: Readonly<Record<string, unknown>>
}

export interface IndexChunkInput {
  readonly content: string
  readonly heading?: string
  readonly locator?: string
  readonly metadata?: Readonly<Record<string, unknown>>
  readonly vector?: VectorInput
}

export interface IndexDocumentInput extends IndexDocument {
  /** Optional stable document id. By default an id is derived from the content hash. */
  readonly id?: string
  /** Optional caller-supplied hash. By default SHA-256 of normalized content is used. */
  readonly contentHash?: string
  /** Explicit chunks. When omitted, content is chunked by headings/lines. */
  readonly chunks?: readonly IndexChunkInput[]
  /** Default vector for chunks that do not provide their own vector. */
  readonly vector?: VectorInput
}

export interface StoredIndexChunk {
  readonly id: string
  readonly documentId: string
  readonly ordinal: number
  readonly heading?: string
  readonly locator: string
  readonly content: string
  readonly metadata: Readonly<Record<string, unknown>>
  readonly vector?: readonly number[]
}

export interface StoredIndexDocument extends IndexDocument {
  readonly id: string
  readonly contentHash: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly chunks: readonly StoredIndexChunk[]
}

export interface IndexSearchHit {
  readonly id: string
  readonly documentId: string
  readonly url: string
  readonly title: string
  readonly heading?: string
  readonly locator: string
  readonly content: string
  readonly snippet: string
  readonly score: number
  readonly matchType: 'lexical' | 'vector'
  readonly citations: readonly EvidenceCitation[]
  readonly metadata: Readonly<Record<string, unknown>>
}

export interface IndexWriteResult {
  readonly status: 'inserted' | 'updated' | 'duplicate'
  readonly documentId: string
  readonly contentHash: string
  readonly chunksWritten: number
  readonly vectorsWritten: number
}

export interface IndexStats {
  readonly documents: number
  readonly chunks: number
  readonly vectors: number
  readonly documentsIndexed: number
  readonly documentsUpdated: number
  readonly duplicatesSkipped: number
  readonly chunksIndexed: number
  readonly vectorsIndexed: number
  readonly bytesIndexed: number
  readonly lastIndexedAt?: string
}

export interface IndexSearchOptions {
  readonly limit?: number
  readonly minScore?: number
}

export interface SqliteIndexOptions {
  readonly databasePath?: string
  readonly chunkChars?: number
  readonly maxChunksPerDocument?: number
  readonly maxVectorDimensions?: number
  readonly defaultLimit?: number
}
