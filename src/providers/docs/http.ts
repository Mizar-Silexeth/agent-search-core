export class DocsHttpError extends Error {
  readonly code: 'aborted' | 'timeout' | 'http_error' | 'network_error' | 'redirect_blocked' | 'too_many_redirects' | 'response_too_large'
  readonly status?: number

  constructor(
    code: DocsHttpError['code'],
    message: string,
    status?: number,
  ) {
    super(message)
    this.name = 'DocsHttpError'
    this.code = code
    if (status !== undefined) this.status = status
  }
}

export interface FetchTextOptions {
  readonly signal: AbortSignal
  readonly timeoutMs: number
  readonly maxBytes: number
  readonly userAgent: string
  readonly validateRedirect: (url: URL) => boolean
}

function abortMessage(signal: AbortSignal): string {
  return signal.reason instanceof Error ? signal.reason.message : 'The operation was aborted'
}

export async function fetchText(url: string, options: FetchTextOptions): Promise<string> {
  const timeout = AbortSignal.timeout(options.timeoutMs)
  const signal = AbortSignal.any([options.signal, timeout])
  let current = url

  try {
    for (let redirects = 0; redirects <= 3; redirects += 1) {
      const response = await fetch(current, {
        signal,
        redirect: 'manual',
        headers: {
          accept: 'application/xml,text/xml,text/html,text/plain;q=0.9,*/*;q=0.1',
          'user-agent': options.userAgent,
        },
      })

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        await response.body?.cancel()
        if (location === null) throw new DocsHttpError('http_error', `HTTP ${response.status} without Location`, response.status)
        let next: URL
        try {
          next = new URL(location, current)
        } catch {
          throw new DocsHttpError('redirect_blocked', 'Redirect Location is not a valid URL', response.status)
        }
        if (next.protocol !== 'http:' && next.protocol !== 'https:') {
          throw new DocsHttpError('redirect_blocked', `Blocked redirect protocol: ${next.protocol}`, response.status)
        }
        if (next.username !== '' || next.password !== '') {
          throw new DocsHttpError('redirect_blocked', 'Blocked redirect containing credentials', response.status)
        }
        if (!options.validateRedirect(next)) {
          throw new DocsHttpError('redirect_blocked', `Blocked redirect outside configured scope: ${next.toString()}`, response.status)
        }
        if (redirects === 3) throw new DocsHttpError('too_many_redirects', 'Too many redirects', response.status)
        current = next.toString()
        continue
      }

      if (!response.ok) {
        await response.body?.cancel()
        throw new DocsHttpError('http_error', `HTTP ${response.status} ${response.statusText}`.trim(), response.status)
      }

      const declaredLength = Number(response.headers.get('content-length'))
      if (Number.isFinite(declaredLength) && declaredLength > options.maxBytes) {
        await response.body?.cancel()
        throw new DocsHttpError('response_too_large', `Response exceeds ${options.maxBytes} bytes`, response.status)
      }

      const reader = response.body?.getReader()
      if (reader === undefined) return ''

      const decoder = new TextDecoder()
      const chunks: string[] = []
      let received = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          received += value.byteLength
          if (received > options.maxBytes) {
            await reader.cancel()
            throw new DocsHttpError('response_too_large', `Response exceeds ${options.maxBytes} bytes`, response.status)
          }
          chunks.push(decoder.decode(value, { stream: true }))
        }
        chunks.push(decoder.decode())
      } finally {
        reader.releaseLock()
      }
      return chunks.join('')
    }
    throw new DocsHttpError('too_many_redirects', 'Too many redirects')
  } catch (error) {
    if (options.signal.aborted) throw new DocsHttpError('aborted', abortMessage(options.signal))
    if (timeout.aborted) throw new DocsHttpError('timeout', `Request timed out after ${options.timeoutMs}ms`)
    if (error instanceof DocsHttpError) throw error
    throw new DocsHttpError('network_error', error instanceof Error ? error.message : String(error))
  }
}
