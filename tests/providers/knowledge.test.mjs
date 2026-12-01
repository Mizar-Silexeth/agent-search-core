import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import {
  DEFAULT_KNOWLEDGE_PROVIDER_ID,
  KNOWLEDGE_PROVIDER_ID,
  createKnowledgeProvider,
} from '../../dist/src/providers/knowledge/index.js'
import { chunkKnowledgeFile } from '../../dist/src/providers/knowledge/chunk.js'
import { stableId } from '../../dist/src/util.js'

const NOW = new Date('2026-01-01T00:00:00.000Z')

function context(config = {}, overrides = {}) {
  return {
    signal: new AbortController().signal,
    now: NOW,
    requestId: 'knowledge-test',
    config,
    ...overrides,
  }
}

async function temporaryDirectory(t, label = 'knowledge') {
  const directory = await mkdtemp(path.join(os.tmpdir(), `agent-search-${label}-`))
  t.after(async () => {
    await rm(directory, { recursive: true, force: true })
  })
  return directory
}

async function sqliteFts5Available() {
  try {
    const { DatabaseSync } = await import('node:sqlite')
    const database = new DatabaseSync(':memory:')
    try {
      database.exec('CREATE VIRTUAL TABLE probe USING fts5(body)')
      return true
    } finally {
      database.close()
    }
  } catch {
    return false
  }
}

test('Markdown heading fixture is found with file, line, heading, and verbatim citation locators', async (t) => {
  const root = await temporaryDirectory(t)
  const markdown = [
    '# Runbook',
    '',
    '## Rollback',
    '',
    'To rollback a deploy, restore the previous image.',
    'Keep the audit trail.',
    '',
    '## Deploy',
    '',
    'Ship the new image.',
  ].join('\r\n')
  const filePath = path.join(root, 'runbook.md')
  await writeFile(filePath, markdown)

  const provider = createKnowledgeProvider()
  const result = await provider.search(
    { text: 'rollback', kinds: ['knowledge'], limit: 5 },
    context({ roots: [root] }),
  )

  assert.equal(result.items.length, 1)
  const item = result.items[0]
  assert.ok(item)
  assert.equal(item.provider, KNOWLEDGE_PROVIDER_ID)
  assert.equal(item.kind, 'knowledge')
  assert.equal(item.title, 'Rollback')
  assert.equal(item.metadata.heading, '## Rollback')
  assert.equal(item.metadata.lineStart, 3)
  assert.equal(item.metadata.lineEnd, 7)
  assert.match(item.citations[0]?.locator ?? '', /runbook\.md:3-7 \[## Rollback\]/)
  assert.equal(item.id, stableId(KNOWLEDGE_PROVIDER_ID, item.citations[0].locator))
  assert.equal(DEFAULT_KNOWLEDGE_PROVIDER_ID, 'knowledge')
  assert.equal(typeof item.snippet, 'string')
  assert.equal(Number.isFinite(item.score), true)
  assert.equal(item.metadata.engine === 'sqlite' || item.metadata.engine === 'memory', true)

  const citation = item.citations[0]
  assert.ok(citation)
  const normalized = markdown.replace(/\r\n?/g, '\n')
  assert.equal(normalized.slice(citation.start, citation.end), citation.quote)
  assert.equal(normalized.includes(citation.quote), true)
  assert.match(citation.quote, /rollback/i)

  if (await sqliteFts5Available()) {
    assert.equal(item.metadata.engine, 'sqlite')
  }

  const repeated = await provider.search(
    { text: 'rollback', kinds: ['knowledge'], limit: 5 },
    context({ roots: [root] }),
  )
  assert.equal(repeated.items[0]?.id, item.id)
})

test('forced memory engine supports prefix matching and the same heading anchor', async (t) => {
  const root = await temporaryDirectory(t)
  await writeFile(path.join(root, 'rollback.md'), '# Ops\n\n## Rollback\n\nRollback restores the last release.\n')

  const provider = createKnowledgeProvider({ engine: 'memory' })
  const result = await provider.search(
    { text: 'roll', limit: 10 },
    context({ roots: [root] }),
  )

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0]?.metadata.engine, 'memory')
  assert.equal(result.items[0]?.title, 'Rollback')
  assert.match(result.items[0]?.citations[0]?.locator ?? '', /## Rollback/)
})

test('JSON, text, and malformed JSON fixtures are searched as bounded local text', async (t) => {
  const root = await temporaryDirectory(t)
  const json = '{\n  "rollback": "Restore the previous release",\n  "safe": true\n}\n'
  const text = 'Rollback policy\n\nAlways keep a known-good build.\n'
  const malformed = '{ "rollback": "unterminated but still searchable"\n'
  await writeFile(path.join(root, 'data.json'), json)
  await writeFile(path.join(root, 'notes.txt'), text)
  await writeFile(path.join(root, 'broken.json'), malformed)

  const provider = createKnowledgeProvider({ engine: 'memory' })
  const result = await provider.search(
    { text: 'rollback', limit: 10 },
    context({ roots: [root] }),
  )

  assert.equal(result.items.length, 3)
  assert.deepEqual(
    new Set(result.items.map(item => item.metadata.extension)),
    new Set(['.json', '.txt']),
  )
  for (const item of result.items) {
    const citation = item.citations[0]
    assert.ok(citation)
    const source = item.metadata.extension === '.txt' ? text : item.metadata.relativePath === 'broken.json' ? malformed : json
    assert.equal(source.slice(citation.start, citation.end), citation.quote)
  }
})

test('CJK substring queries work without changing verbatim source citations', async (t) => {
  const root = await temporaryDirectory(t)
  const source = '# 运维\n\n## 回滚\n\n执行回滚流程以恢复服务。\n'
  await writeFile(path.join(root, '运维.md'), source)

  const provider = createKnowledgeProvider()
  const result = await provider.search(
    { text: '回滚', limit: 5 },
    context({ roots: [root] }),
  )

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0]?.title, '回滚')
  const citation = result.items[0]?.citations[0]
  assert.ok(citation)
  assert.equal(source.slice(citation.start, citation.end), citation.quote)
  assert.match(citation.quote, /回滚/)
})

test('empty queries and unmatched queries return diagnostics instead of throwing', async (t) => {
  const root = await temporaryDirectory(t)
  await writeFile(path.join(root, 'note.txt'), 'Deployment notes only.\n')
  const provider = createKnowledgeProvider({ engine: 'memory' })

  const empty = await provider.search({ text: '   ' }, context({ roots: [root] }))
  assert.deepEqual(empty.items, [])
  assert.equal(empty.diagnostics.some(item => item.code === 'knowledge_empty_query'), true)

  const unmatched = await provider.search({ text: 'nonexistentterm' }, context({ roots: [root] }))
  assert.deepEqual(unmatched.items, [])
  assert.equal(unmatched.diagnostics.some(item => item.code === 'knowledge_no_matches'), true)
  assert.equal(unmatched.diagnostics.some(item => item.code === 'knowledge_search_complete'), true)
})

test('symbolic links cannot escape configured roots', async (t) => {
  const root = await temporaryDirectory(t, 'knowledge-root')
  const outside = await temporaryDirectory(t, 'knowledge-outside')
  await writeFile(path.join(outside, 'secret.txt'), 'outsidecanarytoken must never be indexed.\n')
  await mkdir(path.join(outside, 'secret-dir'))
  await writeFile(path.join(outside, 'secret-dir', 'nested.txt'), 'outsidecanarytoken nested.\n')
  await symlink(path.join(outside, 'secret.txt'), path.join(root, 'escape.txt'))
  await symlink(path.join(outside, 'secret-dir'), path.join(root, 'escape-dir'))

  const provider = createKnowledgeProvider({ engine: 'memory' })
  const result = await provider.search(
    { text: 'outsidecanarytoken', limit: 10 },
    context({ roots: [root] }),
  )

  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics.some(item => item.code === 'knowledge_symlinks_skipped'), true)
  assert.equal(result.diagnostics.find(item => item.code === 'knowledge_no_files') !== undefined, true)
})

test('aborted searches reject with AbortError', async (t) => {
  const root = await temporaryDirectory(t)
  await writeFile(path.join(root, 'note.txt'), 'Rollback notes.\n')
  const controller = new AbortController()
  controller.abort()
  const provider = createKnowledgeProvider({ engine: 'memory' })

  await assert.rejects(
    provider.search({ text: 'rollback' }, context({ roots: [root] }, { signal: controller.signal })),
    error => error instanceof Error && error.name === 'AbortError',
  )
})

test('configuration and size boundaries are reported without reading oversized files', async (t) => {
  const root = await temporaryDirectory(t)
  await writeFile(path.join(root, 'large.txt'), 'rollback '.repeat(100))
  const provider = createKnowledgeProvider({ engine: 'memory' })

  const missingRoots = await provider.search({ text: 'rollback' }, context())
  assert.deepEqual(missingRoots.items, [])
  assert.equal(missingRoots.diagnostics.some(item => item.code === 'knowledge_invalid_config'), true)

  const oversized = await provider.search(
    { text: 'rollback' },
    context({ roots: [root], maxFileBytes: 32 }),
  )
  assert.deepEqual(oversized.items, [])
  assert.equal(oversized.diagnostics.some(item => item.code === 'knowledge_file_too_large'), true)
})

test('includeContent=false keeps citations while omitting chunk content', async (t) => {
  const root = await temporaryDirectory(t)
  await writeFile(path.join(root, 'note.txt'), 'Rollback restores the previous release.\n')
  const provider = createKnowledgeProvider({ engine: 'memory' })

  const result = await provider.search(
    { text: 'rollback', filters: { includeContent: false } },
    context({ roots: [root] }),
  )

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0]?.content, undefined)
  assert.match(result.items[0]?.citations[0]?.quote ?? '', /Rollback/)
})

test('heading chunks preserve C# and split long sections with stable part locators', async (t) => {
  const root = await temporaryDirectory(t)
  const source = `# Guide\n\n## C#\n\n${'rollback detail '.repeat(80)}\n`
  await writeFile(path.join(root, 'guide.md'), source)
  const provider = createKnowledgeProvider({ engine: 'memory', maxChunkChars: 160 })

  const result = await provider.search(
    { text: 'rollback', limit: 20 },
    context({ roots: [root] }),
  )

  assert.equal(result.items.length > 1, true)
  assert.equal(result.items.every(item => item.metadata.heading === '## C#'), true)
  assert.equal(result.items.every(item => typeof item.metadata.part === 'number'), true)
  assert.equal(new Set(result.items.map(item => item.id)).size, result.items.length)
  for (const item of result.items) {
    const citation = item.citations[0]
    assert.ok(citation)
    assert.equal(source.slice(citation.start, citation.end), citation.quote)
  }
})

test('headings inside fenced code blocks do not create false sections', async (t) => {
  const root = await temporaryDirectory(t)
  const source = [
    '# Guide',
    '',
    '## Real section',
    '',
    '```md',
    '## Fake heading',
    'fencedcanarytoken',
    '```',
    '',
    '## Next section',
    '',
    'Other text.',
  ].join('\n')
  await writeFile(path.join(root, 'fences.md'), source)
  const provider = createKnowledgeProvider({ engine: 'memory' })

  const result = await provider.search(
    { text: 'fencedcanarytoken', limit: 5 },
    context({ roots: [root] }),
  )

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0]?.metadata.heading, '## Real section')
  assert.doesNotMatch(result.items[0]?.citations[0]?.locator ?? '', /Fake heading/)
})

test('diacritic-insensitive matching still cites the original spelling', async (t) => {
  const root = await temporaryDirectory(t)
  const source = '## Café\n\nRollback policy for the café deployment.\n'
  await writeFile(path.join(root, 'cafe.md'), source)
  const provider = createKnowledgeProvider({ engine: 'memory' })

  const result = await provider.search(
    { text: 'cafe', limit: 5 },
    context({ roots: [root] }),
  )

  assert.equal(result.items.length, 1)
  assert.match(result.items[0]?.citations[0]?.quote ?? '', /café/i)
})

test('factory roots cannot be overridden by context config', async (t) => {
  const factoryRoot = await temporaryDirectory(t, 'knowledge-factory')
  const requestRoot = await temporaryDirectory(t, 'knowledge-request')
  await writeFile(path.join(factoryRoot, 'factory.md'), 'factorycanarytoken is only in the factory root.\n')
  await writeFile(path.join(requestRoot, 'request.md'), 'requestcanarytoken is only in the request root.\n')

  const provider = createKnowledgeProvider({ roots: [factoryRoot], engine: 'memory' })
  const result = await provider.search(
    { text: 'factorycanarytoken', limit: 10 },
    context({ roots: [requestRoot] }),
  )

  assert.deepEqual(result.items.map(item => item.metadata.relativePath), ['factory.md'])
  assert.equal(JSON.stringify(result).includes('requestcanarytoken'), false)

  const requestOnly = await provider.search(
    { text: 'requestcanarytoken', limit: 10 },
    context({ roots: [requestRoot] }),
  )
  assert.deepEqual(requestOnly.items, [])
})

test('default results redact absolute paths and file URLs unless explicitly enabled', async (t) => {
  const root = await temporaryDirectory(t, 'knowledge-redaction')
  const relativePath = path.join('private', 'note.md')
  const filePath = path.join(root, relativePath)
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, '## Private\n\nredactioncanarytoken stays local.\n')

  const redactedProvider = createKnowledgeProvider({ roots: [root], engine: 'memory' })
  const redacted = await redactedProvider.search({ text: 'redactioncanarytoken', limit: 5 }, context())
  const redactedItem = redacted.items[0]
  assert.ok(redactedItem)
  assert.equal(redactedItem.url, undefined)
  assert.equal(redactedItem.metadata.filePath, undefined)
  assert.equal(redactedItem.metadata.rootPath, undefined)
  assert.equal(redactedItem.metadata.relativePath, relativePath)
  assert.equal(redactedItem.citations[0]?.locator.startsWith(`${relativePath}:`), true)
  assert.equal(JSON.stringify(redacted).includes(root), false)
  assert.equal(JSON.stringify(redacted).includes(filePath), false)
  assert.equal(JSON.stringify(redacted).includes('file://'), false)

  const exposedProvider = createKnowledgeProvider({
    roots: [root],
    engine: 'memory',
    includeAbsolutePaths: true,
  })
  const exposed = await exposedProvider.search({ text: 'redactioncanarytoken', limit: 5 }, context())
  const exposedItem = exposed.items[0]
  assert.ok(exposedItem)
  const canonicalRoot = await realpath(root)
  const canonicalFile = await realpath(filePath)
  assert.equal(exposedItem.url, pathToFileURL(canonicalFile).href)
  assert.equal(exposedItem.metadata.filePath, canonicalFile)
  assert.equal(exposedItem.metadata.rootPath, canonicalRoot)
})

test('many-heading large files scan line starts once and stop creating chunks at the cap', () => {
  const headingCount = 1_200
  const source = Array.from({ length: headingCount }, (_, index) => (
    `## Heading ${index}\n\nrollback detail ${index}\n`
  )).join('\n')
  let characterReads = 0
  const content = new Proxy(Object(source), {
    get(target, property) {
      if (typeof property === 'string' && /^(0|[1-9]\d*)$/.test(property)) characterReads += 1
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })

  const result = chunkKnowledgeFile({
    filePath: '/virtual/knowledge.md',
    rootPath: '/virtual',
    relativePath: 'knowledge.md',
    content,
  }, 80, 32)

  assert.equal(result.chunks.length, 32)
  assert.equal(result.omittedChunks, headingCount - 32)
  assert.ok(characterReads <= source.length * 4, `line starts were scanned too often: ${characterReads} character reads`)
})

test('many-heading large markdown files remain bounded through the provider', async (t) => {
  const root = await temporaryDirectory(t, 'knowledge-many-headings')
  const headingCount = 2_000
  const source = Array.from({ length: headingCount }, (_, index) => (
    `## Heading ${index}\n\nrollback detail ${index}\n`
  )).join('\n')
  await writeFile(path.join(root, 'large.md'), source)
  const provider = createKnowledgeProvider({
    roots: [root],
    engine: 'memory',
    maxChunkChars: 80,
    maxChunksPerFile: 16,
  })

  const result = await provider.search({ text: 'rollback', limit: 100 }, context())

  assert.equal(result.items.length, 16)
  assert.equal(result.diagnostics.some(item => item.code === 'knowledge_chunks_omitted'), true)
  for (const item of result.items) {
    const citation = item.citations[0]
    assert.ok(citation)
    assert.equal(source.slice(citation.start, citation.end), citation.quote)
  }
})
