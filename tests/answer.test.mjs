import assert from 'node:assert/strict'
import test from 'node:test'
import {
  SearchAnswerEngine,
  answerQuestion,
  streamAnswer,
} from '../dist/src/answer/index.js'

function evidence(overrides = {}) {
  const content = overrides.content ?? 'BM25 is a lexical ranking function. It uses term frequency and inverse document frequency.'
  return {
    id: overrides.id ?? 'e1',
    provider: overrides.provider ?? 'mock',
    kind: overrides.kind ?? 'web',
    title: overrides.title ?? 'BM25 reference',
    ...(overrides.url === undefined ? {} : { url: overrides.url }),
    snippet: overrides.snippet ?? content.slice(0, 80),
    content,
    score: overrides.score ?? 1,
    citations: overrides.citations ?? [{ quote: content, start: 0, end: content.length, locator: 'BM25 reference' }],
    metadata: overrides.metadata ?? {},
  }
}

function llmResponse(content) {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

const question = 'What is BM25?'

test('deterministic answer extracts sentences with verified [n] citations and claim support', async () => {
  const source = evidence()
  const result = await answerQuestion({ question, evidence: [source] })
  assert.equal(result.strategy, 'deterministic')
  assert.ok(result.answer.includes('[1]'))
  assert.ok(result.sentences.length >= 1)
  assert.equal(result.sources.length, 1)
  assert.equal(result.sources[0].evidenceId, source.id)
  assert.equal(result.claims[0].label, 'support')
  for (const sentence of result.sentences) {
    assert.ok(sentence.citationIndices.includes(1))
    for (const citation of sentence.citations) {
      assert.equal(source.content.slice(citation.start, citation.end), citation.quote)
    }
  }
})

test('empty evidence returns an empty answer without calling the LLM', async () => {
  let calls = 0
  const result = await answerQuestion({
    question,
    evidence: [],
    options: { llm: { endpoint: 'http://localhost/v1', model: 'mock', fetchImpl: async () => { calls += 1; return llmResponse('{}') } } },
  })
  assert.equal(calls, 0)
  assert.equal(result.answer, '')
  assert.deepEqual(result.sentences, [])
  assert.deepEqual(result.sources, [])
  assert.ok(result.diagnostics.some(item => item.code === 'answer_no_evidence'))
})

test('LLM answer is accepted only after schema and citation revalidation', async () => {
  const source = evidence()
  const result = await answerQuestion({
    question,
    evidence: [source],
    options: {
      llm: {
        endpoint: 'http://localhost/v1',
        model: 'mock',
        fetchImpl: async () => llmResponse(JSON.stringify({
          sentences: [{ text: 'BM25 is a lexical ranking function.', citations: [1] }],
        })),
      },
    },
  })
  assert.equal(result.strategy, 'llm')
  assert.equal(result.sentences.length, 1)
  assert.equal(result.claims[0].label, 'support')
  assert.ok(result.answer.includes('[1]'))
})

test('LLM timeout falls back to the deterministic answer', async () => {
  const source = evidence()
  const result = await answerQuestion({
    question,
    evidence: [source],
    options: {
      llm: {
        endpoint: 'http://localhost/v1',
        model: 'mock',
        timeoutMs: 20,
        fetchImpl: async () => new Promise(() => {}),
      },
    },
  })
  assert.equal(result.strategy, 'deterministic')
  assert.ok(result.answer.includes('[1]'))
  assert.ok(result.diagnostics.some(item => item.code === 'answer_llm_fallback' && item.metadata?.cause === 'timeout'))
})

test('LLM bad JSON falls back to the deterministic answer', async () => {
  const source = evidence()
  const result = await answerQuestion({
    question,
    evidence: [source],
    options: {
      llm: { endpoint: 'http://localhost/v1', model: 'mock', fetchImpl: async () => llmResponse('not json') },
    },
  })
  assert.equal(result.strategy, 'deterministic')
  assert.ok(result.diagnostics.some(item => item.code === 'answer_llm_fallback' && item.metadata?.cause === 'bad_json'))
})

test('illegal LLM citation falls back instead of producing an ungrounded answer', async () => {
  const source = evidence()
  const result = await answerQuestion({
    question,
    evidence: [source],
    options: {
      llm: {
        endpoint: 'http://localhost/v1',
        model: 'mock',
        fetchImpl: async () => llmResponse(JSON.stringify({
          sentences: [{ text: 'BM25 is a lexical ranking function.', citations: [99] }],
        })),
      },
    },
  })
  assert.equal(result.strategy, 'deterministic')
  assert.ok(result.diagnostics.some(item => item.code === 'answer_llm_fallback' && item.metadata?.cause === 'invalid_citation'))
})

test('LLM sentence with no supporting evidence is rejected and falls back', async () => {
  const source = evidence()
  const result = await answerQuestion({
    question,
    evidence: [source],
    options: {
      llm: {
        endpoint: 'http://localhost/v1',
        model: 'mock',
        fetchImpl: async () => llmResponse(JSON.stringify({
          sentences: [{ text: 'The Moon is made of green cheese.', citations: [1] }],
        })),
      },
    },
  })
  assert.equal(result.strategy, 'deterministic')
  assert.ok(result.diagnostics.some(item => item.code === 'answer_llm_fallback'))
})

test('async stream emits validated sentences, sources, diagnostics, and final result', async () => {
  const chunks = []
  for await (const chunk of streamAnswer({ question, evidence: [evidence()] })) chunks.push(chunk)
  assert.equal(chunks[0].type, 'status')
  assert.ok(chunks.some(chunk => chunk.type === 'sentence'))
  assert.ok(chunks.some(chunk => chunk.type === 'sources'))
  const done = chunks.find(chunk => chunk.type === 'done')
  assert.ok(done)
  assert.ok(done.result.answer.includes('[1]'))
})

test('SearchAnswerEngine implements the same answer contract', async () => {
  const engine = new SearchAnswerEngine()
  const result = await engine.answer({ question, evidence: [evidence()] })
  assert.equal(result.strategy, 'deterministic')
  assert.equal(result.sources.length, 1)
})
