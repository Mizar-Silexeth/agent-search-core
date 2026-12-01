import { assertUrlNetworkPolicy, CrawlerNetworkPolicyError } from './network.js'
import { parseHttpUrl } from './url.js'

export type CrawlerHttpErrorCode =
  | 'aborted'
  | 'timeout'
  | 'http_error'
  | 'network_error'
  | 'redirect_blocked'
  | 'too_many_redirects'
  | 'response_too_large'
  | 'robots_blocked'

export class CrawlerHttpError extends Error {
  readonly code: CrawlerHttpErrorCode
  readonly status?: number
  readonly url?: string
  readonly redirectTo?: string

  constructor(
    code: CrawlerHttpErrorCode,
    message: string,
    details: { readonly status?: number; readonly url?: string; readonly redirectTo?: string } = {},
  ) {
    super(message)
    this.name = 'CrawlerHttpError'
    this.code = code
    if (details.status !== undefined) this.status = details.status
    if (details.url !== undefined) this.url = details.url
    if (details.redirectTo !== undefined) this.redirectTo = details.redirectTo
  }
}

export interface FetchResourceOptions {
  readonly signal: AbortSignal
  readonly timeoutMs: number
  readonly maxBytes: number
  readonly maxRedirects: number
  readonly userAgent: string
  readonly allowInsecureLocalhost: boolean
  readonly fetchImpl?: typeof fetch | undefined
  readonly accept?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly beforeRequest?: (url: URL, signal: AbortSignal) => Promise<void>
}

export interface FetchedResource {
  readonly url: string
  readonly status: number
  readonly body: string
  readonly contentType: string
  readonly etag?: string
  readonly lastModified?: string
  readonly redirected: boolean
  readonly redirectChain: readonly string[]
}

function abortMessage(signal: AbortSignal): string {
  return signal.reason instanceof Error ? signal.reason.message : 'The operation was aborted'
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch {
    // Preserve the original status/error.
  }
}

async function validateRequest(
  url: URL,
  options: FetchResourceOptions,
  signal: AbortSignal,
): Promise<void> {
  try {
    await assertUrlNetworkPolicy(url, options, signal)
  } catch (error) {
    if (error instanceof CrawlerNetworkPolicyError) {
      throw new CrawlerHttpError('redirect_blocked', error.message, { url: url.toString() })
    }
    throw error
  }
  if (options.beforeRequest !== undefined) await options.beforeRequest(url, signal)
}

export async function fetchResource(initialUrl: string, options: FetchResourceOptions): Promise<FetchedResource> {
  const initial = parseHttpUrl(initialUrl)
  if (initial === undefined) {
    throw new CrawlerHttpError('redirect_blocked', 'URL must be HTTP(S) and must not contain credentials', { url: initialUrl })
  }

  const timeout = AbortSignal.timeout(options.timeoutMs)
  const signal = AbortSignal.any([options.signal, timeout])
  const redirectChain: string[] = [initial.toString()]
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  let current = initial.toString()

  try {
    await validateRequest(initial, options, signal)

    for (let redirects = 0; redirects <= options.maxRedirects; redirects += 1) {
      const response = await fetchImpl(current, {
        signal,
        redirect: 'manual',
        headers: {
          accept: options.accept ?? 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1',
          'user-agent': options.userAgent,
          ...options.headers,
        },
      })

      if (response.status >= 300 && response.status < 400 && response.status !== 304) {
        const location = response.headers.get('location')
        await cancelBody(response)
        if (location === null) {
          throw new CrawlerHttpError('http_error', `HTTP ${response.status} without Location`, {
            status: response.status,
            url: current,
          })
        }
        const next = parseHttpUrl(location, current)
        if (next === undefined) {
          throw new CrawlerHttpError('redirect_blocked', 'Redirect Location is not a valid HTTP(S) URL without credentials', {
            status: response.status,
            url: current,
          })
        }
        if (redirects === options.maxRedirects) {
          throw new CrawlerHttpError('too_many_redirects', `Stopped after ${options.maxRedirects} redirects`, {
            status: response.status,
            url: current,
            redirectTo: next.toString(),
          })
        }
        await validateRequest(next, options, signal)
        current = next.toString()
        redirectChain.push(current)
        continue
      }

      if (response.status === 304) {
        await cancelBody(response)
        return {
          url: current,
          status: 304,
          body: '',
          contentType: response.headers.get('content-type') ?? '',
          ...(response.headers.get('etag') === null ? {} : { etag: response.headers.get('etag') as string }),
          ...(response.headers.get('last-modified') === null ? {} : { lastModified: response.headers.get('last-modified') as string }),
          redirected: current !== initial.toString(),
          redirectChain,
        }
      }

      if (!response.ok) {
        await cancelBody(response)
        throw new CrawlerHttpError('http_error', `HTTP ${response.status} ${response.statusText}`.trim(), {
          status: response.status,
          url: current,
        })
      }

      const declaredLength = Number(response.headers.get('content-length'))
      if (Number.isFinite(declaredLength) && declaredLength > options.maxBytes) {
        await cancelBody(response)
        throw new CrawlerHttpError('response_too_large', `Response exceeds ${options.maxBytes} bytes`, {
          status: response.status,
          url: current,
        })
      }

      const reader = response.body?.getReader()
      if (reader === undefined) {
        return {
          url: current,
          status: response.status,
          body: '',
          contentType: response.headers.get('content-type') ?? '',
          ...(response.headers.get('etag') === null ? {} : { etag: response.headers.get('etag') as string }),
          ...(response.headers.get('last-modified') === null ? {} : { lastModified: response.headers.get('last-modified') as string }),
          redirected: current !== initial.toString(),
          redirectChain,
        }
      }

      const decoder = new TextDecoder()
      const chunks: string[] = []
      let received = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          received += value.byteLength
          if (received > options.maxBytes) {
            try {
              await reader.cancel()
            } catch {
              // Preserve the size-limit error.
            }
            throw new CrawlerHttpError('response_too_large', `Response exceeds ${options.maxBytes} bytes`, {
              status: response.status,
              url: current,
            })
          }
          chunks.push(decoder.decode(value, { stream: true }))
        }
        chunks.push(decoder.decode())
      } finally {
        reader.releaseLock()
      }

      const etag = response.headers.get('etag')
      const lastModified = response.headers.get('last-modified')
      return {
        url: current,
        status: response.status,
        body: chunks.join(''),
        contentType: response.headers.get('content-type') ?? '',
        ...(etag === null ? {} : { etag }),
        ...(lastModified === null ? {} : { lastModified }),
        redirected: current !== initial.toString(),
        redirectChain,
      }
    }

    throw new CrawlerHttpError('too_many_redirects', `Stopped after ${options.maxRedirects} redirects`, { url: current })
  } catch (error) {
    if (options.signal.aborted) throw new CrawlerHttpError('aborted', abortMessage(options.signal), { url: current })
    if (timeout.aborted) throw new CrawlerHttpError('timeout', `Request timed out after ${options.timeoutMs}ms`, { url: current })
    if (error instanceof CrawlerHttpError) throw error
    throw new CrawlerHttpError('network_error', error instanceof Error ? error.message : String(error), { url: current })
  }
}
