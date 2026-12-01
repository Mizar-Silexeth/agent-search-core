import { textForIndex, tokenize } from './chunk.js'
import type {
  KnowledgeChunk,
  RawSearchMatch,
} from './types.js'

interface SqliteStatement {
  run(...parameters: unknown[]): unknown
  all(...parameters: unknown[]): Array<Record<string, unknown>>
}

interface SqliteDatabase {
  exec(sql: string): void
  prepare(sql: string): SqliteStatement
  close(): void
}

interface SqliteModule {
  readonly DatabaseSync: new (location: string) => SqliteDatabase
}

interface SqliteRow {
  readonly rowid?: unknown
  readonly rank?: unknown
}

export class KnowledgeEngineUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KnowledgeEngineUnavailableError'
  }
}

export async function searchWithSqlite(
  chunks: readonly KnowledgeChunk[],
  queryTerms: readonly string[],
  limit: number,
): Promise<RawSearchMatch[]> {
  if (chunks.length === 0 || queryTerms.length === 0) return []

  let database: SqliteDatabase
  try {
    const sqlite = await import('node:sqlite') as unknown as SqliteModule
    database = new sqlite.DatabaseSync(':memory:')
    database.exec("CREATE VIRTUAL TABLE chunks USING fts5(heading, body, tokenize='unicode61')")
  } catch (error) {
    throw new KnowledgeEngineUnavailableError(errorMessage(error))
  }

  try {
    const insert = database.prepare('INSERT INTO chunks(heading, body) VALUES (?, ?)')
    database.exec('BEGIN')
    try {
      for (const chunk of chunks) {
        insert.run(textForIndex(chunk.heading ?? ''), textForIndex(chunk.text))
      }
      database.exec('COMMIT')
    } catch (error) {
      database.exec('ROLLBACK')
      throw error
    }

    const match = queryTerms.map(term => `"${term.replace(/"/g, '""')}"*`).join(' AND ')
    const statement = database.prepare(
      'SELECT rowid, bm25(chunks, 3.0, 1.0) AS rank '
      + 'FROM chunks WHERE chunks MATCH ? ORDER BY rank ASC, rowid ASC LIMIT ?',
    )
    const rows = statement.all(match, limit) as SqliteRow[]
    const matches: RawSearchMatch[] = []
    for (const row of rows) {
      const rowid = Number(row.rowid)
      const chunk = chunks[rowid - 1]
      if (chunk === undefined) continue
      const rank = Number(row.rank)
      matches.push({
        chunk,
        score: Number.isFinite(rank) ? Math.max(0, -rank) : 0,
      })
    }
    return matches
  } finally {
    database.close()
  }
}

export function searchWithMemory(
  chunks: readonly KnowledgeChunk[],
  queryTerms: readonly string[],
  limit: number,
): RawSearchMatch[] {
  if (chunks.length === 0 || queryTerms.length === 0) return []

  const postings = new Map<string, Map<number, number>>()
  const documentLengths = new Array<number>(chunks.length).fill(0)

  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index]
    if (chunk === undefined) continue
    const heading = chunk.heading ?? ''
    const searchable = `${heading}\n${heading}\n${heading}\n${chunk.text}`
    const tokens = tokenize(searchable)
    documentLengths[index] = tokens.length
    for (const token of tokens) {
      let documents = postings.get(token)
      if (documents === undefined) {
        documents = new Map<number, number>()
        postings.set(token, documents)
      }
      documents.set(index, (documents.get(index) ?? 0) + 1)
    }
  }

  const documentCount = chunks.length
  const averageLength = documentLengths.reduce((sum, value) => sum + value, 0) / documentCount
  if (averageLength <= 0) return []

  const scores = new Map<number, number>()
  const k1 = 1.2
  const b = 0.75

  for (const queryTerm of queryTerms) {
    const expandedTerms = [...postings.keys()].filter(term => term.startsWith(queryTerm))
    if (expandedTerms.length === 0) return []

    const termFrequencies = new Map<number, number>()
    for (const expanded of expandedTerms) {
      const documents = postings.get(expanded)
      if (documents === undefined) continue
      for (const [documentId, frequency] of documents) {
        termFrequencies.set(documentId, (termFrequencies.get(documentId) ?? 0) + frequency)
      }
    }
    if (termFrequencies.size === 0) return []

    const documentFrequency = termFrequencies.size
    const inverseDocumentFrequency = Math.log(
      1 + (documentCount - documentFrequency + 0.5) / (documentFrequency + 0.5),
    )

    for (const [documentId, frequency] of termFrequencies) {
      const length = documentLengths[documentId] ?? 0
      const denominator = frequency + k1 * (1 - b + b * length / averageLength)
      const contribution = inverseDocumentFrequency * (frequency * (k1 + 1)) / denominator
      scores.set(documentId, (scores.get(documentId) ?? 0) + contribution)
    }
  }

  return [...scores.entries()]
    .map(([index, score]) => ({ chunk: chunks[index], score }))
    .filter((match): match is RawSearchMatch => match.chunk !== undefined)
    .sort((left, right) => right.score - left.score || left.chunk.filePath.localeCompare(right.chunk.filePath)
      || left.chunk.startOffset - right.chunk.startOffset)
    .slice(0, limit)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
