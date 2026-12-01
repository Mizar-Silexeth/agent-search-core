import {
  SearchOrchestrator,
  createKnowledgeProvider,
  ConversationQueryPlanner,
  ResearchLoop,
} from '../dist/src/index.js'

const orchestrator = new SearchOrchestrator([
  createKnowledgeProvider({ roots: ['./notes'] }),
])

const history = [
  { role: 'user', content: 'How do we roll back a failed deployment?' },
  { role: 'assistant', content: 'Restore the last known-good artifact and verify it.' },
]

const planner = new ConversationQueryPlanner({
  deterministic: { maxQueries: 3 },
})

const researchPlanner = planner.forResearch(history)

const loop = new ResearchLoop(researchPlanner, {
  retrieve(query, context) {
    return orchestrator.search(query, context)
  },
})

const result = await loop.run(
  { text: 'What about verification?', limit: 5 },
  { signal: new AbortController().signal, now: new Date(), requestId: 'example-conversation', config: {} },
)

console.log(JSON.stringify(result, null, 2))
