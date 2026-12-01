export class HttpJsonError extends Error {
  readonly code: string
  readonly retryable: boolean
  readonly status: number | undefined

  constructor(code: string, message: string, retryable = false, status?: number) {
    super(message)
    this.name = 'HttpJsonError'
    this.code = code
    this.retryable = retryable
    this.status = status
  }
}

export interface JsonRequestOptions {
  readonly signal: AbortSignal
  readonly timeoutMs: number
  readonly maxResponseBytes: number
  readonly headers?: Readonly<Record<string, string>>
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

async function cancelBody(body: ReadableStream<Uint8Array> | null): Promise<void> {
  if (body === null) return
  try {
    await body.cancel()
  } catch {
    // The original HTTP error is more useful than a cleanup failure.
  }
}

export async function fetchJson(url: string, options: JsonRequestOptions): Promise<unknown> {
  let parsedUrl: URL
  try {
    parsedUrl = new URL(url)
  } catch {
    throw new HttpJsonError('invalid_url', `Invalid URL: ${url}`)
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new HttpJsonError('invalid_url', `Unsupported URL protocol: ${parsedUrl.protocol}`)
  }

  const controller = new AbortController()
  let timedOut = false
  const onAbort = (): void => controller.abort(options.signal.reason)
  if (options.signal.aborted) {
    throw new HttpJsonError('aborted', 'Request aborted by caller')
  }
  options.signal.addEventListener('abort', onAbort, { once: true })

  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error('Request timed out'))
  }, Math.max(1, options.timeoutMs))
  timer.unref?.()

  try {
    const response = await fetch(parsedUrl, {
      signal: controller.signal,
      headers: {
        accept: 'application/json',
        'user-agent': 'agent-search-core/security',
        ...options.headers,
      },
    })

    if (!response.ok) {
      await cancelBody(response.body)
      throw new HttpJsonError(
        'http_error',
        `Upstream returned HTTP ${response.status} ${response.statusText}`.trim(),
        isRetryableStatus(response.status),
        response.status,
      )
    }

    const reader = response.body?.getReader()
    if (reader === undefined) {
      throw new HttpJsonError('empty_response', 'Upstream returned an empty response body')
    }

    const chunks: Buffer[] = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > options.maxResponseBytes) {
        try {
          await reader.cancel()
        } catch {
          // The size-limit error is more useful than a cleanup failure.
        }
        throw new HttpJsonError(
          'response_too_large',
          `Upstream response exceeded ${options.maxResponseBytes} bytes`,
        )
      }
      chunks.push(Buffer.from(value))
    }

    if (total === 0) throw new HttpJsonError('empty_response', 'Upstream returned an empty response body')
    const text = new TextDecoder('utf-8').decode(Buffer.concat(chunks, total))
    try {
      return JSON.parse(text) as unknown
    } catch {
      throw new HttpJsonError('invalid_json', 'Upstream returned invalid JSON')
    }
  } catch (error) {
    if (error instanceof HttpJsonError) throw error
    if (timedOut) {
      throw new HttpJsonError('timeout', `Request timed out after ${options.timeoutMs}ms`, true)
    }
    if (options.signal.aborted) {
      throw new HttpJsonError('aborted', 'Request aborted by caller')
    }
    const message = error instanceof Error ? error.message : String(error)
    throw new HttpJsonError('network_error', `Request failed: ${message}`, true)
  } finally {
    clearTimeout(timer)
    options.signal.removeEventListener('abort', onAbort)
  }
}
