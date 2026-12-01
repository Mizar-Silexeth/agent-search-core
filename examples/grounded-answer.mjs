import { SearchOrchestrator, createArxivProvider, answerQuestion } from '../dist/src/index.js'

const orchestrator = new SearchOrchestrator([createArxivProvider()])
const search = await orchestrator.search(
  { text: 'Beyond Goldfish Memory', kinds: ['arxiv'], limit: 3 },
  { signal: new AbortController().signal, now: new Date(), requestId: 'example-answer', config: {} },
)

const answer = await answerQuestion({
  question: 'What is Beyond Goldfish Memory?',
  evidence: search.items,
})

console.log(answer.answer)
console.log(JSON.stringify(answer.claims, null, 2))
