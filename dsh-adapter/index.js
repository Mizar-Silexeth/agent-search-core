import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const name = 'agent-search-core-dsh'
export const inject = ['web']

function coreModuleUrl(config) {
  if (typeof config.corePath === 'string' && config.corePath.trim() !== '') {
    return pathToFileURL(path.resolve(config.corePath)).href
  }
  return new URL('../dist/src/index.js', import.meta.url).href
}

export function toDshSource(item) {
  return {
    url: typeof item.url === 'string' && item.url.length > 0
      ? item.url
      : `urn:agent-search-core:${encodeURIComponent(item.provider)}:${encodeURIComponent(item.id)}`,
    ...(item.title === undefined ? {} : { title: item.title }),
    ...(item.snippet === undefined ? {} : { snippet: item.snippet }),
    ...(item.content === undefined && item.snippet === undefined ? {} : { summary: item.content ?? item.snippet }),
    ...(item.publishedAt === undefined ? {} : { publishedAt: item.publishedAt }),
  }
}

export function apply(ctx, config = {}) {
  const limit = Number.isInteger(config.limit) && config.limit > 0 ? config.limit : 8
  const maxChars = Number.isInteger(config.maxChars) && config.maxChars >= 0 ? config.maxChars : 12_000
  let corePromise

  const loadCore = () => {
    corePromise ??= import(coreModuleUrl(config))
    return corePromise
  }

  ctx.web.registerSearchProvider({
    id: 'agent-search-core',
    title: 'Agent Search Core',
    available: () => true,
    ready: async () => true,
    search: async (request, context = {}) => {
      const core = await loadCore()
      const signal = context.signal instanceof AbortSignal ? context.signal : new AbortController().signal
      const providers = []
      for (const factory of [
        core.createGithubProvider,
        core.createNpmProvider,
        core.createArxivProvider,
        core.createDocsProvider,
        core.createSecurityProvider,
        core.createNewsProvider,
        core.createSiteProvider,
        core.createKnowledgeProvider,
      ]) {
        try { providers.push(factory()) } catch { /* optional provider stays isolated */ }
      }
      const active = new core.SearchOrchestrator(providers, {
        defaultLimit: limit,
        maxChars,
        deadlineMs: 30_000,
      })
      const result = await active.search({
        text: request.query,
        limit: request.maxResults ?? limit,
      }, {
        signal,
        now: context.now instanceof Date ? context.now : new Date(),
        requestId: context.requestId ?? 'dsh-agent-search-core',
        config: {},
      })
      const diagnostics = result.diagnostics.map(item => `[${item.level}] ${item.code}: ${item.message}`)
      return {
        ...(diagnostics.length === 0 ? {} : { content: diagnostics.join('\n') }),
        sources: result.items.map(toDshSource),
        truncated: result.truncated,
      }
    },
  })
}
