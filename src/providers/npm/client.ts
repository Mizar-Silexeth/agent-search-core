import { ProviderError } from '../../types.js'

export interface NpmJsonRequestOptions {
  readonly signal: AbortSignal
  readonly timeoutMs: number
  readonly maxResponseBytes: number
  readonly userAgent: string
}

export async function fetchNpmJson(
  input: string,
  options: NpmJsonRequestOptions,
): Promise<unknown> {
  if (options.signal.aborted) {
    throw new ProviderError('npm', 'npm_aborted', 'npm request was aborted before it started')
  }

  const controller = new AbortController()
  let timedOut = false
  const forwardAbort = (): void => controller.abort(options.signal.reason)
  options.signal.addEventListener('abort', forwardAbort, { once: true })

  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, options.timeoutMs)
  timer.unref()

  try {
    const response = await fetch(input, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        'user-agent': options.userAgent,
      },
      redirect: 'error',
      signal: controller.signal,
    })

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      const retryable = response.status === 429 || response.status >= 500
      throw new ProviderError(
        'npm',
        'npm_http_error',
        `npm registry returned HTTP ${response.status}`,
        retryable,
      )
    }

    const body = await readLimitedBody(response, options.maxResponseBytes)
    try {
      return JSON.parse(body) as unknown
    } catch {
      throw new ProviderError('npm', 'npm_invalid_json', 'npm registry returned invalid JSON')
    }
  } catch (error) {
    if (timedOut) {
      throw new ProviderError('npm', 'npm_timeout', `npm request timed out after ${options.timeoutMs}ms`, true)
    }
    if (options.signal.aborted) {
      throw new ProviderError('npm', 'npm_aborted', 'npm request was aborted')
    }
    if (error instanceof ProviderError) throw error
    const message = error instanceof Error ? error.message : String(error)
    throw new ProviderError('npm', 'npm_network_error', `npm request failed: ${message}`, true)
  } finally {
    clearTimeout(timer)
    options.signal.removeEventListener('abort', forwardAbort)
  }
}

async function readLimitedBody(response: Response, maxBytes: number): Promise<string> {
  if (response.body === null) return ''

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let bytes = 0
  let text = ''

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new ProviderError(
          'npm',
          'npm_response_too_large',
          `npm registry response exceeded ${maxBytes} bytes`,
        )
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    return text
  } finally {
    reader.releaseLock()
  }
}
