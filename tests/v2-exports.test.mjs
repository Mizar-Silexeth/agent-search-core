import assert from 'node:assert/strict'
import test from 'node:test'
import * as core from '../dist/src/index.js'

test('package entry exports the v0.2 crawler, index, planner, retrieval, research, and citation APIs', () => {
  for (const name of [
    'Crawler',
    'SqliteFrontier',
    'SqliteIndex',
    'SqliteLexicalBackend',
    'SqliteSemanticBackend',
    'DeterministicQueryPlanner',
    'OpenAICompatibleQueryPlanner',
    'HybridRetriever',
    'HttpCrossEncoderReranker',
    'hybridRetrieverToResearch',
    'ResearchLoop',
    'assessClaim',
  ]) {
    assert.equal(typeof core[name], 'function', `${name} should be exported`)
  }
})
