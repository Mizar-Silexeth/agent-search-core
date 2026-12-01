import type { BrowserRenderRequest, BrowserRenderResult, BrowserRenderer } from './types.js'

export interface PlaywrightRendererOptions {
  readonly headless?: boolean
  readonly channel?: string
  readonly executablePath?: string
  readonly args?: readonly string[]
  readonly idleTimeoutMs?: number
  readonly maxConcurrency?: number
  readonly launchTimeoutMs?: number
}

interface PlaywrightModule {
  readonly chromium: {
    launch(options: Record<string, unknown>): Promise<unknown>
  }
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('The operation was aborted')
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError(signal))
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      signal.removeEventListener('abort', onAbort)
      reject(abortError(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      error => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

export function createPlaywrightRenderer(options: PlaywrightRendererOptions = {}): BrowserRenderer {
  const idleTimeoutMs = options.idleTimeoutMs ?? 30_000
  const maxConcurrency = Math.max(1, Math.floor(options.maxConcurrency ?? 2))
  const launchTimeoutMs = Math.max(1, Math.floor(options.launchTimeoutMs ?? 30_000))
  let browser: any | undefined
  let launchPromise: Promise<unknown> | undefined
  let idleTimer: NodeJS.Timeout | undefined
  let active = 0
  const waiters: Array<() => void> = []

  const launch = async (): Promise<unknown> => {
    const specifier = 'playwright'
    const playwright = await import(specifier) as PlaywrightModule
    return playwright.chromium.launch({
      headless: options.headless ?? true,
      ...(options.channel === undefined ? {} : { channel: options.channel }),
      ...(options.executablePath === undefined ? {} : { executablePath: options.executablePath }),
      args: [...(options.args ?? []), '--disable-dev-shm-usage'],
    })
  }

  const getBrowser = async (): Promise<unknown> => {
    if (browser !== undefined) return browser
    if (launchPromise === undefined) {
      launchPromise = raceWithSignal(launch(), AbortSignal.timeout(launchTimeoutMs))
    }
    try {
      browser = await launchPromise
      return browser
    } finally {
      launchPromise = undefined
    }
  }

  const scheduleIdleClose = (): void => {
    if (idleTimer !== undefined) clearTimeout(idleTimer)
    if (idleTimeoutMs <= 0) return
    idleTimer = setTimeout(() => {
      idleTimer = undefined
      if (active === 0 && browser !== undefined) {
        void Promise.resolve(browser.close()).catch(() => undefined).finally(() => {
          browser = undefined
        })
      }
    }, idleTimeoutMs)
    idleTimer.unref()
  }

  const acquire = async (signal: AbortSignal): Promise<void> => {
    if (signal.aborted) throw abortError(signal)
    if (active < maxConcurrency) {
      active += 1
      return
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        const index = waiters.indexOf(waiter)
        if (index !== -1) waiters.splice(index, 1)
        signal.removeEventListener('abort', onAbort)
        reject(abortError(signal))
      }
      const waiter = (): void => {
        active += 1
        signal.removeEventListener('abort', onAbort)
        resolve()
      }
      waiters.push(waiter)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  const release = (): void => {
    active = Math.max(0, active - 1)
    const waiter = waiters.shift()
    if (waiter !== undefined) waiter()
  }

  const render = async (request: BrowserRenderRequest): Promise<BrowserRenderResult> => {
    await acquire(request.signal)
    try {
      const timeout = AbortSignal.timeout(request.timeoutMs)
      const signal = AbortSignal.any([request.signal, timeout])
      const instance = await getBrowser() as {
        newContext(options: Record<string, unknown>): Promise<{
          route(pattern: string, handler: (route: any) => Promise<void>): Promise<void>
          newPage(): Promise<any>
          close(): Promise<void>
        }>
      }
      const context = await instance.newContext({
        userAgent: request.userAgent,
        serviceWorkers: 'block',
      })
      try {
        const page = await context.newPage()
        const validated = new Set<string>()
        const validate = async (value: string): Promise<void> => {
          const url = new URL(value)
          const key = url.toString()
          if (validated.has(key)) return
          await request.validateUrl(url)
          validated.add(key)
        }
        await context.route('**/*', async route => {
          try {
            await validate(route.request().url())
            await route.continue()
          } catch {
            await route.abort('blockedbyclient').catch(() => undefined)
          }
        })

        const navigation = await raceWithSignal(page.goto(request.url, {
          waitUntil: 'domcontentloaded',
          timeout: request.timeoutMs,
        }), signal) as { status?: () => number } | null
        await raceWithSignal(page.waitForLoadState('load', { timeout: Math.min(2_000, request.timeoutMs) }).catch(() => undefined), signal)
        await raceWithSignal(page.waitForTimeout(100), signal)
        const finalUrl = page.url()
        await validate(finalUrl)
        const html = await raceWithSignal(page.content(), signal) as string
        if (Buffer.byteLength(html, 'utf8') > request.maxBytes) {
          throw new Error(`Rendered HTML exceeds ${request.maxBytes} bytes`)
        }
        const title = await raceWithSignal(page.title(), signal) as string
        return {
          html,
          finalUrl,
          status: navigation?.status?.() ?? 200,
          ...(title.length > 0 ? { title } : {}),
        }
      } finally {
        await context.close().catch(() => undefined)
      }
    } finally {
      release()
      scheduleIdleClose()
    }
  }

  return {
    render,
    close: async (): Promise<void> => {
      if (idleTimer !== undefined) clearTimeout(idleTimer)
      idleTimer = undefined
      const instance = browser
      browser = undefined
      if (instance !== undefined) await instance.close()
    },
  }
}
