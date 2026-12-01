import { parseHttpUrl } from './allowlist.js'
import { assertUrlNetworkPolicy, SiteNetworkPolicyError } from './network.js'

export type SiteHttpErrorCode =
  | 'aborted'
  | 'timeout'
  | 'http_error'
  | 'network_error'
  | 'redirect_blocked'
  | 'too_many_redirects'
  | 'response_too_large'

export class SiteHttpError extends Error {
  readonly code: SiteHttpErrorCode
  readonly status?: number
  readonly url?: string
  readonly redirectTo?: string

  constructor(
    code: SiteHttpErrorCode,
    message: string,
    details: { readonly status?: number; readonly url?: string; readonly redirectTo?: string } = {},
  ) {
    super(message)
    this.name = 'SiteHttpError'
    this.code = code
    if (details.status !== undefined) this.status = details.status
    if (details.url !== undefined) this.url = details.url
    if (details.redirectTo !== undefined) this.redirectTo = details.redirectTo
  }
}

export interface FetchTextOptions {
  readonly signal: AbortSignal
  readonly timeoutMs: number
  readonly maxBytes: number
  readonly maxRedirects: number
  readonly userAgent: string
  readonly allowInsecureLocalhost: boolean
  readonly validateUrl: (url: URL) => boolean
}

export interface FetchedText {
  readonly url: string
  readonly body: string
  readonly contentType: string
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
    // The original status/error is more useful than a cancellation failure.
  }
}

export async function fetchText(initialUrl: string, options: FetchTextOptions): Promise<FetchedText> {
  const initial = parseHttpUrl(initialUrl)
  if (initial === undefined) {
    throw new SiteHttpError('redirect_blocked', 'URL must be HTTP(S) and must not contain credentials', { url: initialUrl })
  }
  if (!options.validateUrl(initial)) {
    throw new SiteHttpError('redirect_blocked', `URL is outside the configured site allowlist: ${initial.toString()}`, {
      url: initial.toString(),
    })
  }

  const timeout = AbortSignal.timeout(options.timeoutMs)
  const signal = AbortSignal.any([options.signal, timeout])
  const redirectChain: string[] = [initial.toString()]
  let current = initial.toString()

  try {
    try {
      await assertUrlNetworkPolicy(initial, options, signal)
    } catch (error) {
      if (error instanceof SiteNetworkPolicyError) {
        throw new SiteHttpError('redirect_blocked', error.message, { url: initial.toString() })
      }
      throw error
    }

    for (let redirects = 0; redirects <= options.maxRedirects; redirects += 1) {
      const response = await fetch(current, {
        signal,
        redirect: 'manual',
        headers: {
          accept: 'application/xml,text/xml,text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1',
          'user-agent': options.userAgent,
        },
      })

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        await cancelBody(response)
        if (location === null) {
          throw new SiteHttpError('http_error', `HTTP ${response.status} without Location`, {
            status: response.status,
            url: current,
          })
        }
        const next = parseHttpUrl(location, current)
        if (next === undefined) {
          throw new SiteHttpError('redirect_blocked', 'Redirect Location is not a valid HTTP(S) URL without credentials', {
            status: response.status,
            url: current,
          })
        }
        if (!options.validateUrl(next)) {
          throw new SiteHttpError('redirect_blocked', `Blocked redirect outside configured site scope: ${next.toString()}`, {
            status: response.status,
            url: current,
            redirectTo: next.toString(),
          })
        }
        try {
          await assertUrlNetworkPolicy(next, options, signal)
        } catch (error) {
          if (error instanceof SiteNetworkPolicyError) {
            throw new SiteHttpError('redirect_blocked', error.message, {
              status: response.status,
              url: current,
              redirectTo: next.toString(),
            })
          }
          throw error
        }
        if (redirects === options.maxRedirects) {
          throw new SiteHttpError('too_many_redirects', `Stopped after ${options.maxRedirects} redirects`, {
            status: response.status,
            url: current,
            redirectTo: next.toString(),
          })
        }
        current = next.toString()
        redirectChain.push(current)
        continue
      }

      if (!response.ok) {
        await cancelBody(response)
        throw new SiteHttpError('http_error', `HTTP ${response.status} ${response.statusText}`.trim(), {
          status: response.status,
          url: current,
        })
      }

      const declaredLength = Number(response.headers.get('content-length'))
      if (Number.isFinite(declaredLength) && declaredLength > options.maxBytes) {
        await cancelBody(response)
        throw new SiteHttpError('response_too_large', `Response exceeds ${options.maxBytes} bytes`, {
          status: response.status,
          url: current,
        })
      }

      const reader = response.body?.getReader()
      if (reader === undefined) {
        return {
          url: current,
          body: '',
          contentType: response.headers.get('content-type') ?? '',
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
            throw new SiteHttpError('response_too_large', `Response exceeds ${options.maxBytes} bytes`, {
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

      return {
        url: current,
        body: chunks.join(''),
        contentType: response.headers.get('content-type') ?? '',
        redirected: current !== initial.toString(),
        redirectChain,
      }
    }

    throw new SiteHttpError('too_many_redirects', `Stopped after ${options.maxRedirects} redirects`, { url: current })
  } catch (error) {
    if (options.signal.aborted) throw new SiteHttpError('aborted', abortMessage(options.signal), { url: current })
    if (timeout.aborted) throw new SiteHttpError('timeout', `Request timed out after ${options.timeoutMs}ms`, { url: current })
    if (error instanceof SiteHttpError) throw error
    throw new SiteHttpError('network_error', error instanceof Error ? error.message : String(error), { url: current })
  }
}
