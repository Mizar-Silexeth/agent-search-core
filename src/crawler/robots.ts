interface RobotRule {
  readonly pattern: string
  readonly normalized: string
  readonly allow: boolean
  readonly regex: RegExp
}

interface RobotGroup {
  readonly agents: readonly string[]
  readonly rules: readonly RobotRule[]
  readonly crawlDelayMs?: number
}

export interface RobotsPolicy {
  isAllowed(url: URL): boolean
  readonly crawlDelayMs: number
}

function normalizeAgent(value: string): string {
  const trimmed = value.trim().toLowerCase()
  if (trimmed === '*') return '*'
  const token = trimmed.split('/')[0]?.match(/^[a-z_-]+/)?.[0]
  return token ?? ''
}

function normalizePath(value: string): string {
  const decodedUnreserved = value.replace(/%[0-9a-f]{2}/gi, match => {
    const code = Number.parseInt(match.slice(1), 16)
    const unreserved = (code >= 0x41 && code <= 0x5a)
      || (code >= 0x61 && code <= 0x7a)
      || (code >= 0x30 && code <= 0x39)
      || code === 0x2d
      || code === 0x2e
      || code === 0x5f
      || code === 0x7e
    return unreserved ? String.fromCharCode(code) : match.toUpperCase()
  })
  return decodedUnreserved.replace(/[^\x00-\x7F]|[\x00-\x20"<>\\^`{|}\x7F]/gu, char => encodeURIComponent(char).toUpperCase())
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function compileRule(pattern: string): RobotRule {
  const normalized = normalizePath(pattern)
  const hasEndAnchor = normalized.endsWith('$')
  const body = hasEndAnchor ? normalized.slice(0, -1) : normalized
  const regex = new RegExp(`^${body.split('*').map(escapeRegex).join('.*')}${hasEndAnchor ? '$' : ''}`)
  return { pattern, normalized, allow: false, regex }
}

function ruleFromLine(value: string, allow: boolean): RobotRule | undefined {
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  const rule = compileRule(trimmed)
  return { ...rule, allow }
}

export function parseRobots(contents: string, userAgent: string): RobotsPolicy {
  const groups: RobotGroup[] = []
  let agents: string[] = []
  let rules: RobotRule[] = []
  let crawlDelayMs = 0
  let sawRule = false

  const pushGroup = (): void => {
    if (agents.length === 0) return
    groups.push({
      agents: [...agents],
      rules: [...rules],
      ...(crawlDelayMs > 0 ? { crawlDelayMs } : {}),
    })
    agents = []
    rules = []
    crawlDelayMs = 0
    sawRule = false
  }

  const lines = contents.slice(0, 2 * 1024 * 1024).split(/\r\n|\r|\n/)
  for (const rawLine of lines) {
    const line = rawLine.split('#', 1)[0]?.trim()
    if (line === undefined || line.length === 0) continue
    const colon = line.indexOf(':')
    if (colon === -1) continue
    const key = line.slice(0, colon).trim().toLowerCase()
    const value = line.slice(colon + 1).trim()

    if (key === 'user-agent') {
      if (sawRule) pushGroup()
      const agent = normalizeAgent(value)
      if (agent.length > 0 && !agents.includes(agent)) agents.push(agent)
      continue
    }
    if (key === 'allow' || key === 'disallow') {
      if (agents.length === 0) continue
      sawRule = true
      const rule = ruleFromLine(value, key === 'allow')
      if (rule !== undefined) rules.push(rule)
      continue
    }
    if (key === 'crawl-delay' && agents.length > 0) {
      const seconds = Number(value)
      if (Number.isFinite(seconds) && seconds >= 0) crawlDelayMs = Math.max(crawlDelayMs, Math.floor(seconds * 1_000))
    }
  }
  pushGroup()

  const ua = userAgent.toLowerCase()
  const specific = groups.filter(group => group.agents.some(agent => agent !== '*' && ua.includes(agent)))
  const wildcard = groups.filter(group => group.agents.includes('*'))
  const matching = specific.length > 0 ? specific : wildcard
  const mergedRules = matching.flatMap(group => group.rules)
  const delay = matching.reduce((max, group) => Math.max(max, group.crawlDelayMs ?? 0), 0)

  return {
    crawlDelayMs: delay,
    isAllowed(url: URL): boolean {
      const path = normalizePath(url.pathname + url.search)
      let best: RobotRule | undefined
      for (const rule of mergedRules) {
        if (!rule.regex.test(path)) continue
        if (best === undefined || rule.normalized.length > best.normalized.length) {
          best = rule
        } else if (rule.normalized.length === best.normalized.length && rule.allow && !best.allow) {
          best = rule
        }
      }
      return best?.allow ?? true
    },
  }
}
