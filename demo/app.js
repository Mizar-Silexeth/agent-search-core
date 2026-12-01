const form = document.getElementById('search-form')
const queryInput = document.getElementById('query')
const kindInput = document.getElementById('kind')
const limitInput = document.getElementById('limit')
const submitButton = document.getElementById('submit-button')
const cancelButton = document.getElementById('cancel-button')
const formError = document.getElementById('form-error')
const resultsPanel = document.getElementById('results-panel')
const statusMessage = document.getElementById('status')
const statsGrid = document.getElementById('stats')
const researchPanel = document.getElementById('research-panel')
const roundList = document.getElementById('round-list')
const coverageBadge = document.getElementById('coverage-badge')
const stopReason = document.getElementById('stop-reason')
const answerPanel = document.getElementById('answer-panel')
const answerStrategy = document.getElementById('answer-strategy')
const answerFallback = document.getElementById('answer-fallback')
const answerSentences = document.getElementById('answer-sentences')
const answerSources = document.getElementById('answer-sources')
const evidenceList = document.getElementById('evidence-list')
const evidenceCount = document.getElementById('evidence-count')
const emptyState = document.getElementById('empty-state')
const diagnosticsSection = document.getElementById('diagnostics-section')
const diagnosticsList = document.getElementById('diagnostics-list')
const diagnosticsCount = document.getElementById('diagnostics-count')
const resultMode = document.getElementById('result-mode')
const exampleButtons = [...document.querySelectorAll('.example-button')]
const kindClasses = new Set(['docs', 'github', 'npm', 'arxiv', 'security', 'knowledge', 'news', 'web', 'site'])

let activeController = null
let loading = false

function byId(id) {
  return document.getElementById(id)
}

function selectedMode() {
  const mode = form.elements.mode.value
  return mode === 'research' || mode === 'answer' ? mode : 'search'
}

function setStatus(message, tone = 'neutral') {
  statusMessage.textContent = message
  statusMessage.dataset.tone = tone
}

function setLoading(next) {
  loading = next
  resultsPanel.setAttribute('aria-busy', String(next))
  submitButton.disabled = next
  cancelButton.hidden = !next
  queryInput.disabled = next
  kindInput.disabled = next
  limitInput.disabled = next
  for (const radio of form.querySelectorAll('input[name="mode"]')) radio.disabled = next
  for (const button of exampleButtons) button.disabled = next
  submitButton.textContent = next ? 'Working…' : selectedMode() === 'research' ? 'Run research' : selectedMode() === 'answer' ? 'Run answer' : 'Run search'
}

function showFormError(message) {
  formError.textContent = message
  formError.hidden = false
}

function clearFormError() {
  formError.textContent = ''
  formError.hidden = true
}

function formatDuration(value) {
  const milliseconds = Number.isFinite(value) ? Math.max(0, value) : 0
  return milliseconds < 1000 ? `${milliseconds} ms` : `${(milliseconds / 1000).toFixed(2)} s`
}

function safeHttpUrl(value) {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

function createElement(tag, className, text) {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text !== undefined) element.textContent = String(text)
  return element
}

function createStats(result) {
  const stats = result.stats ?? {}
  byId('stat-candidates').textContent = String(stats.candidates ?? result.items.length)
  byId('stat-returned').textContent = String(stats.returned ?? result.items.length)
  byId('stat-duration').textContent = formatDuration(stats.durationMs)
  const providers = new Set(result.items.map(item => item.provider).filter(Boolean))
  byId('stat-providers').textContent = String(providers.size)
  statsGrid.hidden = false
}

function createResearchTrace(result) {
  const rounds = Array.isArray(result.rounds) ? result.rounds : []
  if (rounds.length === 0) {
    researchPanel.hidden = true
    roundList.replaceChildren()
    return
  }

  researchPanel.hidden = false
  const coverage = Number.isFinite(result.coverage) ? Math.round(result.coverage * 100) : 0
  coverageBadge.textContent = `${coverage}%`
  stopReason.textContent = `Stop: ${result.stopReason ?? 'unknown'}${result.partial ? ' · partial result' : ''}${result.truncated ? ' · truncated' : ''}`

  const items = rounds.map((round, index) => {
    const item = createElement('li')
    const queries = Array.isArray(round.queries) ? round.queries : []
    const queryBlock = createElement('div', 'round-queries')
    queryBlock.append(
      createElement('strong', '', queries.length > 0 ? queries.join(' · ') : 'No queries'),
      createElement('span', '', `round ${index + 1} · ${round.newEvidence ?? 0} new · ${round.retrieved ?? 0} retrieved`),
    )
    const meta = createElement('div', 'round-meta')
    meta.append(
      createElement('span', '', `${Math.round((Number(round.coverage) || 0) * 100)}% coverage`),
      createElement('span', '', formatDuration(round.durationMs)),
    )
    item.append(queryBlock, meta)
    return item
  })
  roundList.replaceChildren(...items)
}

function claimClass(label) {
  return ['support', 'refute', 'neutral', 'unknown'].includes(label) ? label : 'unknown'
}

function createClaimBadge(claim) {
  const label = claimClass(claim?.label)
  const confidence = Number.isFinite(claim?.confidence) ? Math.round(claim.confidence * 100) : 0
  const method = typeof claim?.method === 'string' ? claim.method : 'unknown'
  const badge = createElement('span', `claim-badge claim-${label}`, `${label} · ${confidence}% · ${method}`)
  badge.setAttribute('aria-label', `Claim ${label}, ${confidence} percent confidence, method ${method}`)
  return badge
}

function createAnswerSentence(sentence, index, sourceIndexes) {
  const item = createElement('li', 'answer-sentence')
  const text = createElement('p', 'answer-sentence-text', sentence.text || '')
  const citationIndices = Array.isArray(sentence.citationIndices) ? sentence.citationIndices : []
  for (const citationIndex of citationIndices) {
    const marker = createElement('a', 'citation-marker', `[${citationIndex}]`)
    const evidenceIndex = sourceIndexes.get(citationIndex)
    marker.href = evidenceIndex === undefined ? `#answer-source-${citationIndex}` : `#evidence-title-${evidenceIndex + 1}`
    marker.setAttribute('aria-label', `View citation ${citationIndex}`)
    text.append(document.createTextNode(' '), marker)
  }
  item.append(text)

  if (sentence.claim) {
    const claimRow = createElement('div', 'claim-row')
    claimRow.append(createClaimBadge(sentence.claim))
    const reasons = Array.isArray(sentence.claim.reasons) ? sentence.claim.reasons : []
    if (reasons.length > 0) {
      const details = createElement('details', 'claim-details')
      details.append(createElement('summary', '', 'Why this claim?'))
      const list = createElement('ul')
      list.append(...reasons.map(reason => createElement('li', '', reason)))
      details.append(list)
      claimRow.append(details)
    }
    item.append(claimRow)
  }
  return item
}

function createAnswerSource(source) {
  const item = createElement('li', 'answer-source')
  item.id = `answer-source-${source.index}`
  const heading = createElement('div', 'answer-source-heading')
  const url = safeHttpUrl(source.url)
  if (url) {
    const link = createElement('a', '', `[${source.index}] ${source.title}`)
    link.href = url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.setAttribute('aria-label', `${source.title} (opens in a new tab)`)
    heading.append(link)
  } else {
    heading.textContent = `[${source.index}] ${source.title}`
  }
  heading.append(createElement('span', 'provider-label', `${source.provider} / ${source.kind}`))
  item.append(heading)
  const citations = Array.isArray(source.citations) ? source.citations : []
  if (citations.length > 0) {
    const quote = createElement('blockquote', 'answer-source-quote', citations[0].quote)
    item.append(quote)
  }
  return item
}

function renderAnswer(result, searchItems) {
  const isAnswer = Object.hasOwn(result, 'answer')
  answerPanel.hidden = !isAnswer
  if (!isAnswer) return

  answerStrategy.textContent = result.strategy === 'llm' ? 'llm + verified' : 'deterministic'
  const diagnostics = Array.isArray(result.diagnostics) ? result.diagnostics : []
  const fallback = diagnostics.find(item => item.code === 'answer_fallback')
  answerFallback.hidden = fallback === undefined
  answerFallback.textContent = fallback?.message ?? ''

  const sources = Array.isArray(result.sources) ? result.sources : []
  const sourceIndexes = new Map()
  for (const source of sources) {
    const evidenceIndex = searchItems.findIndex(item => item.id === source.evidenceId)
    if (evidenceIndex >= 0) sourceIndexes.set(source.index, evidenceIndex)
  }

  const sentences = Array.isArray(result.sentences) ? result.sentences : []
  if (sentences.length > 0) {
    answerSentences.replaceChildren(...sentences.map((sentence, index) => createAnswerSentence(sentence, index, sourceIndexes)))
  } else {
    answerSentences.replaceChildren(createElement('li', 'answer-empty', result.answer || 'No grounded answer was produced. Search evidence is shown below.'))
  }
  answerSources.replaceChildren(...sources.map(createAnswerSource))
  const sourcesBlock = answerPanel.querySelector('.answer-sources-block')
  if (sourcesBlock) sourcesBlock.hidden = sources.length === 0
}

async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Fall through to the selection-based fallback.
    }
  }
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.className = 'copy-fallback'
  document.body.append(textarea)
  textarea.select()
  let copied = false
  try {
    copied = document.execCommand('copy')
  } catch {
    copied = false
  }
  textarea.remove()
  return copied
}

function createCitation(citation, index) {
  const figure = createElement('figure', 'citation')
  const quote = typeof citation.quote === 'string' ? citation.quote : ''
  const locator = typeof citation.locator === 'string' && citation.locator.length > 0 ? citation.locator : 'Source text'
  const offsets = Number.isInteger(citation.start) && Number.isInteger(citation.end) ? `chars ${citation.start}–${citation.end}` : 'verbatim quote'
  const blockquote = createElement('blockquote', '', quote)
  const figcaption = createElement('figcaption')
  const captionText = createElement('span', '', `${locator} · ${offsets}`)
  const copyButton = createElement('button', 'copy-button', 'Copy citation')
  copyButton.type = 'button'
  copyButton.setAttribute('aria-label', `Copy citation ${index + 1}`)
  copyButton.addEventListener('click', async () => {
    const copied = await copyText(`${quote}\n— ${locator}`)
    copyButton.textContent = copied ? 'Copied' : 'Copy failed'
    window.setTimeout(() => { copyButton.textContent = 'Copy citation' }, 1600)
  })
  figcaption.append(captionText, copyButton)
  figure.append(blockquote, figcaption)
  return figure
}

function createEvidenceCard(item, index) {
  const article = createElement('article', 'evidence-card')
  article.setAttribute('aria-labelledby', `evidence-title-${index + 1}`)

  const topline = createElement('div', 'card-topline')
  topline.append(createElement('span', 'card-number', `Evidence ${String(index + 1).padStart(2, '0')}`))
  const kind = kindClasses.has(item.kind) ? item.kind : 'web'
  topline.append(createElement('span', `kind-badge kind-${kind}`, item.kind))
  topline.append(createElement('span', 'provider-label', item.provider))
  article.append(topline)

  const heading = createElement('h4')
  heading.id = `evidence-title-${index + 1}`
  const url = safeHttpUrl(item.url)
  if (url) {
    const link = createElement('a', '', item.title || url)
    link.href = url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.setAttribute('aria-label', `${item.title || 'Open source'} (opens in a new tab)`)
    heading.append(link)
  } else {
    heading.textContent = item.title || 'Untitled evidence'
  }
  article.append(heading)
  article.append(createElement('p', 'card-snippet', item.snippet || 'No snippet provided.'))

  const score = Number.isFinite(item.score) ? Math.max(0, Math.min(1, item.score)) : 0
  const scoreBlock = createElement('div', 'card-score')
  const progress = document.createElement('progress')
  progress.max = 1
  progress.value = score
  progress.setAttribute('aria-label', `Relevance score ${score.toFixed(2)} out of 1`)
  scoreBlock.append(
    createElement('span', 'score-label', 'Relevance'),
    progress,
    createElement('span', 'score-value', score.toFixed(2)),
  )
  article.append(scoreBlock)

  const citations = Array.isArray(item.citations) ? item.citations : []
  if (citations.length > 0) {
    const list = createElement('div', 'citation-list')
    const figures = citations.map(createCitation)
    list.append(...figures)
    article.append(list)
  }

  const footer = createElement('div', 'card-footer')
  footer.append(
    createElement('span', '', `id: ${item.id}`),
    createElement('span', '', item.content ? 'content attached' : 'sitemap-level evidence'),
    createElement('span', '', item.metadata?.fixture === true ? 'deterministic fixture' : 'source record'),
  )
  article.append(footer)
  return article
}

function createDiagnostic(diagnostic) {
  const level = ['info', 'warn', 'error'].includes(diagnostic.level) ? diagnostic.level : 'info'
  const item = createElement('li', 'diagnostic-item')
  const body = createElement('div')
  body.append(
    createElement('span', 'diagnostic-code', diagnostic.code),
    createElement('span', 'diagnostic-message', diagnostic.message),
    createElement('span', 'diagnostic-provider', `provider: ${diagnostic.provider}`),
  )
  item.append(createElement('span', `diagnostic-level level-${level}`, level), body)
  return item
}

function renderResult(result) {
  const search = result.search ?? result
  const items = Array.isArray(search.items) ? search.items : []
  const diagnostics = Array.isArray(result.diagnostics) ? result.diagnostics : Array.isArray(search.diagnostics) ? search.diagnostics : []
  resultMode.textContent = selectedMode()
  createStats(search)
  createResearchTrace(result)
  renderAnswer(result, items)

  evidenceCount.textContent = `${items.length} ${items.length === 1 ? 'item' : 'items'}`
  emptyState.hidden = items.length > 0
  evidenceList.replaceChildren(...items.map(createEvidenceCard))

  diagnosticsCount.textContent = `${diagnostics.length} ${diagnostics.length === 1 ? 'signal' : 'signals'}`
  diagnosticsSection.hidden = diagnostics.length === 0
  diagnosticsList.replaceChildren(...diagnostics.map(createDiagnostic))

  if (selectedMode() === 'answer') {
    if (diagnostics.some(item => item.code === 'answer_fallback')) {
      setStatus('Answer generation failed. Search evidence is shown below.', 'error')
    } else if (typeof result.answer === 'string' && result.answer.length > 0) {
      setStatus(`Grounded answer ready with ${Array.isArray(result.sources) ? result.sources.length : 0} cited sources.`, 'success')
    } else {
      setStatus('No grounded answer was produced. Search evidence is shown below.', 'neutral')
    }
  } else if (items.length === 0) {
    setStatus('No matching evidence. Try a broader query or another source kind.', 'neutral')
  } else {
    setStatus(`${items.length} evidence ${items.length === 1 ? 'item' : 'items'} ready for inspection.`, 'success')
  }
}

function updateShareUrl(query, mode, kind, limit) {
  const url = new URL(window.location.href)
  url.searchParams.set('q', query)
  url.searchParams.set('mode', mode)
  if (kind !== 'all') url.searchParams.set('kind', kind)
  else url.searchParams.delete('kind')
  url.searchParams.set('limit', limit)
  window.history.replaceState(null, '', url)
}

async function runSearch(event) {
  event.preventDefault()
  if (loading) return
  clearFormError()

  const query = queryInput.value.trim()
  if (query.length === 0) {
    showFormError('Enter a question or at least one keyword.')
    queryInput.focus()
    return
  }

  const mode = selectedMode()
  const kind = kindInput.value
  const limit = Number(limitInput.value)
  activeController = new AbortController()
  const controller = activeController
  setLoading(true)
  setStatus(mode === 'research' ? 'Planning and retrieving research rounds…' : mode === 'answer' ? 'Retrieving evidence and composing a grounded answer…' : 'Searching the fixture ledger…', 'loading')

  try {
    const response = await fetch(`/api/${mode}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        query,
        limit,
        ...(kind === 'all' ? {} : { kinds: [kind] }),
      }),
      signal: controller.signal,
    })
    const payload = await response.json().catch(() => null)
    if (!response.ok) {
      const message = payload?.error?.message || `Request failed with HTTP ${response.status}`
      throw new Error(message)
    }
    const resultItems = payload?.search?.items ?? payload?.items
    if (!payload || !Array.isArray(resultItems)) throw new Error('The demo server returned an invalid response.')
    renderResult(payload)
    updateShareUrl(query, mode, kind, String(limit))
  } catch (error) {
    if (error.name === 'AbortError') {
      setStatus('Request stopped. The previous result is still on the desk.', 'neutral')
    } else {
      const message = error instanceof Error ? error.message : String(error)
      showFormError(message)
      setStatus(message, 'error')
    }
  } finally {
    if (activeController === controller) activeController = null
    setLoading(false)
  }
}

form.addEventListener('submit', runSearch)
cancelButton.addEventListener('click', () => activeController?.abort())

for (const radio of form.querySelectorAll('input[name="mode"]')) {
  radio.addEventListener('change', () => {
    if (!loading) submitButton.textContent = selectedMode() === 'research' ? 'Run research' : selectedMode() === 'answer' ? 'Run answer' : 'Run search'
  })
}

for (const button of exampleButtons) {
  button.addEventListener('click', () => {
    if (loading) return
    queryInput.value = button.dataset.query || ''
    form.requestSubmit()
  })
}

const initial = new URLSearchParams(window.location.search)
const initialQuery = initial.get('q')
if (initialQuery) queryInput.value = initialQuery.slice(0, 500)
const initialMode = initial.get('mode')
if (initialMode === 'search' || initialMode === 'research' || initialMode === 'answer') {
  byId(`mode-${initialMode}`).checked = true
}
const initialKind = initial.get('kind')
if (initialKind && [...kindInput.options].some(option => option.value === initialKind)) kindInput.value = initialKind
const initialLimit = initial.get('limit')
if (initialLimit && [...limitInput.options].some(option => option.value === initialLimit)) limitInput.value = initialLimit
submitButton.textContent = selectedMode() === 'research' ? 'Run research' : selectedMode() === 'answer' ? 'Run answer' : 'Run search'

if (initialQuery) form.requestSubmit()
document.documentElement.dataset.demoReady = 'true'
