import { DatabaseSync } from 'node:sqlite'
import type { CrawlState, FrontierEntry } from './types.js'
import { canonicalHttpUrl, hostKey, parseHttpUrl } from './url.js'

export type EnqueueResult = 'added' | 'updated' | 'exists' | 'invalid'

export interface EnqueueOptions {
  readonly depth?: number
  readonly priority?: number
  readonly force?: boolean
}

export interface CompleteOptions {
  readonly state: 'indexed' | 'failed' | 'blocked'
  readonly status?: number | undefined
  readonly etag?: string | undefined
  readonly lastModified?: string | undefined
  readonly contentHash?: string | undefined
  readonly duplicateOf?: string | undefined
  readonly error?: string | undefined
}

interface FrontierRow {
  url: string
  host: string
  depth: number
  priority: number
  state: string
  discovered_at: number
  updated_at: number
  last_attempt_at: number | null
  last_status: number | null
  etag: string | null
  last_modified: string | null
  content_hash: string | null
  duplicate_of: string | null
  error: string | null
}

function isCrawlState(value: string): value is CrawlState {
  return value === 'pending' || value === 'fetching' || value === 'indexed' || value === 'failed' || value === 'blocked'
}

function mapRow(row: FrontierRow): FrontierEntry {
  if (!isCrawlState(row.state)) throw new Error(`Invalid crawl state in frontier: ${row.state}`)
  return {
    url: row.url,
    host: row.host,
    depth: row.depth,
    priority: row.priority,
    state: row.state,
    discoveredAt: row.discovered_at,
    updatedAt: row.updated_at,
    ...(row.last_attempt_at === null ? {} : { lastAttemptAt: row.last_attempt_at }),
    ...(row.last_status === null ? {} : { lastStatus: row.last_status }),
    ...(row.etag === null ? {} : { etag: row.etag }),
    ...(row.last_modified === null ? {} : { lastModified: row.last_modified }),
    ...(row.content_hash === null ? {} : { contentHash: row.content_hash }),
    ...(row.duplicate_of === null ? {} : { duplicateOf: row.duplicate_of }),
    ...(row.error === null ? {} : { error: row.error }),
  }
}

export class SqliteFrontier {
  readonly #db: DatabaseSync

  constructor(dbPath = ':memory:') {
    this.#db = new DatabaseSync(dbPath)
    this.#db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS frontier (
        url TEXT PRIMARY KEY,
        host TEXT NOT NULL,
        depth INTEGER NOT NULL,
        priority INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL CHECK (state IN ('pending', 'fetching', 'indexed', 'failed', 'blocked')),
        discovered_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_attempt_at INTEGER,
        last_status INTEGER,
        etag TEXT,
        last_modified TEXT,
        content_hash TEXT,
        duplicate_of TEXT,
        error TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS frontier_state_order
        ON frontier(state, priority DESC, depth ASC, discovered_at ASC);
      CREATE TABLE IF NOT EXISTS content_hashes (
        hash TEXT PRIMARY KEY,
        url TEXT NOT NULL,
        first_seen_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS host_state (
        host TEXT PRIMARY KEY,
        next_allowed_at INTEGER NOT NULL
      ) STRICT;
    `)
    this.#db.prepare("UPDATE frontier SET state = 'pending', updated_at = ? WHERE state = 'fetching'").run(Date.now())
  }

  enqueue(value: string, options: EnqueueOptions = {}): EnqueueResult {
    const url = canonicalHttpUrl(value)
    if (url === undefined) return 'invalid'
    const parsed = parseHttpUrl(url)
    if (parsed === undefined) return 'invalid'
    const now = Date.now()
    const depth = Math.max(0, Math.floor(options.depth ?? 0))
    const priority = Math.max(0, Math.floor(options.priority ?? 0))
    const existing = this.get(url)
    if (existing !== undefined) {
      if (options.force === true) {
        this.#db.prepare(`
          UPDATE frontier
          SET depth = MIN(depth, ?), priority = MAX(priority, ?), state = 'pending', updated_at = ?, error = NULL
          WHERE url = ?
        `).run(depth, priority, now, url)
        return 'updated'
      }
      if (existing.state === 'pending' || existing.state === 'fetching') {
        const nextDepth = Math.min(existing.depth, depth)
        const nextPriority = Math.max(existing.priority, priority)
        if (nextDepth !== existing.depth || nextPriority !== existing.priority) {
          this.#db.prepare('UPDATE frontier SET depth = ?, priority = ?, updated_at = ? WHERE url = ?')
            .run(nextDepth, nextPriority, now, url)
          return 'updated'
        }
      }
      return 'exists'
    }

    this.#db.prepare(`
      INSERT INTO frontier (
        url, host, depth, priority, state, discovered_at, updated_at
      ) VALUES (?, ?, ?, ?, 'pending', ?, ?)
    `).run(url, hostKey(parsed), depth, priority, now, now)
    return 'added'
  }

  claim(limit: number): FrontierEntry[] {
    const count = Math.max(1, Math.floor(limit))
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const rows = this.#db.prepare(`
        SELECT * FROM frontier
        WHERE state = 'pending'
        ORDER BY priority DESC, depth ASC, discovered_at ASC, url ASC
        LIMIT ?
      `).all(count) as unknown as FrontierRow[]
      const update = this.#db.prepare("UPDATE frontier SET state = 'fetching', last_attempt_at = ?, updated_at = ? WHERE url = ?")
      const now = Date.now()
      for (const row of rows) update.run(now, now, row.url)
      this.#db.exec('COMMIT')
      return rows.map(row => ({ ...mapRow(row), state: 'fetching' as const }))
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  complete(url: string, options: CompleteOptions): void {
    this.#db.prepare(`
      UPDATE frontier
      SET state = ?, updated_at = ?, last_status = ?, etag = ?, last_modified = ?,
          content_hash = ?, duplicate_of = ?, error = ?
      WHERE url = ?
    `).run(
      options.state,
      Date.now(),
      options.status ?? null,
      options.etag ?? null,
      options.lastModified ?? null,
      options.contentHash ?? null,
      options.duplicateOf ?? null,
      options.error ?? null,
      url,
    )
  }

  registerContentHash(
    url: string,
    previousHash: string | undefined,
    newHash: string,
  ): { readonly duplicate: boolean; readonly originalUrl: string } {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      if (previousHash !== undefined && previousHash !== newHash) {
        this.#db.prepare('DELETE FROM content_hashes WHERE hash = ? AND url = ?').run(previousHash, url)
      }
      this.#db.prepare('INSERT OR IGNORE INTO content_hashes (hash, url, first_seen_at) VALUES (?, ?, ?)')
        .run(newHash, url, Date.now())
      const row = this.#db.prepare('SELECT url FROM content_hashes WHERE hash = ?').get(newHash) as { url: string } | undefined
      this.#db.exec('COMMIT')
      if (row === undefined) throw new Error(`Content hash was not recorded: ${newHash}`)
      return { duplicate: row.url !== url, originalUrl: row.url }
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  reserveHost(host: string, now: number, delayMs: number): number {
    const delay = Math.max(0, Math.floor(delayMs))
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.#db.prepare('SELECT next_allowed_at FROM host_state WHERE host = ?').get(host) as
        | { next_allowed_at: number }
        | undefined
      const start = Math.max(now, row?.next_allowed_at ?? 0)
      this.#db.prepare(`
        INSERT INTO host_state (host, next_allowed_at) VALUES (?, ?)
        ON CONFLICT(host) DO UPDATE SET next_allowed_at = excluded.next_allowed_at
      `).run(host, start + delay)
      this.#db.exec('COMMIT')
      return start
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  get(url: string): FrontierEntry | undefined {
    const row = this.#db.prepare('SELECT * FROM frontier WHERE url = ?').get(url) as FrontierRow | undefined
    return row === undefined ? undefined : mapRow(row)
  }

  list(limit = 100): FrontierEntry[] {
    const rows = this.#db.prepare(`
      SELECT * FROM frontier
      ORDER BY priority DESC, depth ASC, discovered_at ASC, url ASC
      LIMIT ?
    `).all(Math.max(1, Math.floor(limit))) as unknown as FrontierRow[]
    return rows.map(mapRow)
  }

  stateCounts(): Record<CrawlState, number> {
    const rows = this.#db.prepare('SELECT state, COUNT(*) AS count FROM frontier GROUP BY state').all() as Array<{
      state: string
      count: number
    }>
    const counts: Record<CrawlState, number> = { pending: 0, fetching: 0, indexed: 0, failed: 0, blocked: 0 }
    for (const row of rows) {
      if (isCrawlState(row.state)) counts[row.state] = row.count
    }
    return counts
  }

  close(): void {
    this.#db.close()
  }
}
