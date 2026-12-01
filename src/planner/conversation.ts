import type { ProviderDiagnostic, SearchFilters, SearchKind } from '../types.js'
import type { ResearchPlanner } from '../research/types.js'
import { DeterministicQueryPlanner, cleanQueryText } from './deterministic.js'
import { OpenAICompatibleQueryPlanner } from './llm.js'
import type { OpenAICompatiblePlannerOptions } from './llm.js'
import type {
  DeterministicPlannerOptions,
  PlanOptions,
  QueryPlan,
} from './types.js'

export interface ConversationTurn {
  readonly role: 'user' | 'assistant' | 'system'
  readonly text: string
  readonly timestamp?: string
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface ConversationPlannerInput {
  readonly query: string
  readonly history?: readonly ConversationTurn[]
  readonly kinds?: readonly SearchKind[]
  readonly filters?: SearchFilters
  readonly locale?: string
}

export interface ConversationPlan extends QueryPlan {
  readonly originalQuery: string
  readonly rewrittenQuery: string
  readonly historyUsed: boolean
  readonly historyTurnsUsed: number
  readonly topic?: string
}

export interface ConversationQueryPlannerOptions {
  readonly deterministic?: DeterministicPlannerOptions
  readonly llm?: OpenAICompatiblePlannerOptions
  readonly maxHistoryTurns?: number
  readonly maxHistoryChars?: number
}

interface RewriteResult {
  readonly query: string
  readonly topic?: string
  readonly changed: boolean
  readonly historyTurnsUsed: number
  readonly diagnostics: ProviderDiagnostic[]
}

const ENGLISH_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'but', 'by', 'can', 'could',
  'compare', 'describe', 'did', 'do', 'does', 'explain', 'for', 'from', 'had', 'has',
  'have', 'how', 'i', 'in', 'is', 'it', 'its', 'me', 'of', 'on', 'or', 'please',
  'should', 'tell', 'that', 'the', 'their', 'them', 'they', 'this', 'to', 'was',
  'were', 'what', 'when', 'where', 'which', 'who', 'why', 'with', 'would',
])

const CJK_FILLERS = new Set([
  '请问', '请', '介绍一下', '介绍', '说说', '告诉我', '什么', '哪些', '怎么', '如何',
  '为什么', '多少', '几个', '一下', '一个', '这个', '那个', '它的', '其',
])

const ENGLISH_ANAPHORA = /\b(?:it|its|they|them|this|that|these|those|the former|the latter)\b/gi
const CHINESE_ANAPHORA = /(?:上述|前述|刚才那个|这个|那个|它们|他们|她们|它|(?<!其)其(?!他))/g
const GENERIC_ENGLISH = /^(?:what|how)\s+about\s+(.+)$/i
const GENERIC_CHINESE = /^那(?:个|么)?(?:说)?\s*(.+)$/

function assertIntegerOption(name: string, value: number, minimum: number, maximum: number): void {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}`)
  }
}

function diagnostic(
  level: ProviderDiagnostic['level'],
  code: string,
  message: string,
  metadata?: Readonly<Record<string, unknown>>,
): ProviderDiagnostic {
  return {
    level,
    code,
    message,
    provider: 'planner',
    ...(metadata === undefined ? {} : { metadata }),
  }
}

function uniqueTerms(values: readonly string[], maximum: number): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of values) {
    const value = cleanQueryText(raw, 160)
    if (value.length < 2) continue
    const key = value.toLocaleLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(value)
    if (result.length >= maximum) break
  }
  return result
}

function extractTopic(history: readonly ConversationTurn[], maximumChars: number): { topic?: string; turnsUsed: number } {
  const users = history.filter(turn => turn.role === 'user' && turn.text.trim().length > 0)
  if (users.length === 0) return { turnsUsed: 0 }
  const latest = users[users.length - 1]
  if (latest === undefined) return { turnsUsed: 0 }
  const text = cleanQueryText(latest.text.slice(0, maximumChars), maximumChars)
  const candidates: string[] = []

  for (const pattern of [/["“]([^"”]+)["”]/g, /`([^`]+)`/g]) {
    for (const match of text.matchAll(pattern)) {
      const value = match[1]
      if (value !== undefined) candidates.push(value.trim())
    }
  }

  for (const match of text.matchAll(/[A-Za-z][A-Za-z0-9.+-]*(?:\/[A-Za-z0-9.+-]+)*/g)) {
    const value = match[0]
    if (!ENGLISH_STOPWORDS.has(value.toLocaleLowerCase())) candidates.push(value)
  }

  for (const match of text.matchAll(/[\u4e00-\u9fff]+/g)) {
    let value = match[0]
    value = value.replace(/^(?:请问|请|介绍一下|介绍|说说|告诉我)/, '')
    value = value.replace(/^的/, '')
    if (value.length >= 2 && !CJK_FILLERS.has(value)) candidates.push(value)
  }

  const terms = uniqueTerms(candidates, 4)
  if (terms.length > 0) return { topic: terms.join(' '), turnsUsed: 1 }

  const fallback = cleanQueryText(text, 120)
    .replace(/^(?:please\s+)?(?:tell me about|explain|describe|compare|what is|what are)\s+/i, '')
    .replace(/[?!。？]+$/g, '')
    .trim()
  return fallback.length >= 2 ? { topic: fallback, turnsUsed: 1 } : { turnsUsed: 1 }
}

function containsTopic(query: string, topic: string): boolean {
  return query.toLocaleLowerCase().includes(topic.toLocaleLowerCase())
}

function rewriteFollowUp(
  query: string,
  history: readonly ConversationTurn[],
  maximumHistoryChars: number,
): RewriteResult {
  const original = cleanQueryText(query, 512)
  const extracted = extractTopic(history, maximumHistoryChars)
  if (extracted.topic === undefined) {
    return { query: original, changed: false, historyTurnsUsed: 0, diagnostics: [] }
  }

  const topic = extracted.topic
  if (containsTopic(original, topic)) {
    return { query: original, topic, changed: false, historyTurnsUsed: extracted.turnsUsed, diagnostics: [] }
  }

  let rewritten = original.replace(ENGLISH_ANAPHORA, topic).replace(CHINESE_ANAPHORA, topic)
  const englishGeneric = GENERIC_ENGLISH.exec(rewritten)
  if (englishGeneric !== null) {
    rewritten = `${topic} ${englishGeneric[1] ?? ''}`.trim()
  } else {
    const chineseGeneric = GENERIC_CHINESE.exec(rewritten)
    if (chineseGeneric !== null) rewritten = `${topic} ${chineseGeneric[1] ?? ''}`.trim()
  }

  const shortQuestion = /^(?:why|when|where|how|what)\b/i.test(rewritten) && rewritten.split(/\s+/).length <= 4
  if (rewritten === original && (shortQuestion || /^(?:also|and)\b/i.test(rewritten))) {
    rewritten = `${topic} ${rewritten}`.trim()
  }

  const changed = rewritten !== original
  return {
    query: rewritten,
    topic,
    changed,
    historyTurnsUsed: extracted.turnsUsed,
    diagnostics: changed
      ? [diagnostic('info', 'conversation_rewrite', 'follow-up query rewritten using conversation history', {
        originalQuery: original,
        rewrittenQuery: rewritten,
        topic,
      })]
      : [],
  }
}

export class ConversationQueryPlanner {
  readonly #deterministic: DeterministicQueryPlanner
  readonly #llm: OpenAICompatibleQueryPlanner | undefined
  readonly #maxHistoryTurns: number
  readonly #maxHistoryChars: number

  constructor(options: ConversationQueryPlannerOptions = {}) {
    this.#maxHistoryTurns = options.maxHistoryTurns ?? 20
    this.#maxHistoryChars = options.maxHistoryChars ?? 2_000
    assertIntegerOption('maxHistoryTurns', this.#maxHistoryTurns, 1, 100)
    assertIntegerOption('maxHistoryChars', this.#maxHistoryChars, 100, 20_000)
    this.#deterministic = new DeterministicQueryPlanner(options.deterministic)
    this.#llm = options.llm === undefined ? undefined : new OpenAICompatibleQueryPlanner(options.llm)
  }

  async plan(input: ConversationPlannerInput, options: PlanOptions = {}): Promise<ConversationPlan> {
    if (typeof input.query !== 'string') throw new Error('conversation query must be a string')
    if (input.history !== undefined && !Array.isArray(input.history)) throw new Error('conversation history must be an array')

    const rawHistory = input.history ?? []
    const history = rawHistory.slice(-this.#maxHistoryTurns)
    const diagnostics: ProviderDiagnostic[] = []
    if (rawHistory.length > this.#maxHistoryTurns) {
      diagnostics.push(diagnostic('warn', 'conversation_history_truncated', 'conversation history was truncated to the planner limit', {
        limit: this.#maxHistoryTurns,
        observed: rawHistory.length,
      }))
    }

    const rewrite = rewriteFollowUp(input.query, history, this.#maxHistoryChars)
    const plannerInput = {
      text: rewrite.query,
      ...(input.kinds === undefined ? {} : { kinds: input.kinds }),
      ...(input.filters === undefined ? {} : { filters: input.filters }),
      ...(input.locale === undefined ? {} : { locale: input.locale }),
    }
    const plan = this.#llm === undefined
      ? await this.#deterministic.plan(plannerInput, options)
      : await this.#llm.plan(plannerInput, options)

    return {
      ...plan,
      originalQuery: input.query,
      rewrittenQuery: rewrite.query,
      historyUsed: rewrite.changed,
      historyTurnsUsed: rewrite.historyTurnsUsed,
      ...(rewrite.topic === undefined ? {} : { topic: rewrite.topic }),
      diagnostics: [...diagnostics, ...rewrite.diagnostics, ...plan.diagnostics],
    }
  }

  /** Adapt conversation-aware planning to the research loop's planner contract. */
  forResearch(history: readonly ConversationTurn[]): ResearchPlanner {
    const planner = this
    return {
      async plan(input) {
        return planner.plan({
          query: input.query.text,
          history,
          ...(input.query.kinds === undefined ? {} : { kinds: input.query.kinds }),
          ...(input.query.filters === undefined ? {} : { filters: input.query.filters }),
          ...(input.query.locale === undefined ? {} : { locale: input.query.locale }),
        }, { signal: input.context.signal })
      },
    }
  }
}
