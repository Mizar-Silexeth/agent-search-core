import { SearchOrchestrator, createGithubProvider, createNpmProvider } from '../dist/src/index.js'

const orchestrator = new SearchOrchestrator([
  createGithubProvider({ token: process.env.GITHUB_TOKEN }),
  createNpmProvider(),
])

const result = await orchestrator.search(
  { text: 'sqlite-vec', kinds: ['github', 'npm'], limit: 5 },
  { signal: new AbortController().signal, now: new Date(), requestId: 'example-search', config: {} },
)

console.log(JSON.stringify(result, null, 2))
