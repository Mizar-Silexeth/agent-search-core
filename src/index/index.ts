import { SqliteIndex } from './sqlite-index.js'

export { SqliteLexicalBackend, SqliteSemanticBackend } from './backends.js'
export type { SqliteLexicalBackendOptions, SqliteSemanticBackendOptions } from './backends.js'
export {
  IndexValidationError,
  SqliteIndex,
  createSqliteIndex,
  SqliteIndex as LocalIndex,
  SqliteIndex as IndexStore,
} from './sqlite-index.js'
export type {
  IndexChunkInput,
  IndexDocument,
  IndexDocumentInput,
  IndexSearchHit,
  IndexSearchOptions,
  IndexStats,
  IndexWriteResult,
  SqliteIndexOptions,
  StoredIndexChunk,
  StoredIndexDocument,
  VectorInput,
} from './types.js'

export default SqliteIndex
