import { setTimeout as sleep } from 'node:timers/promises'
import { USER_AGENT } from './version.js'

// An error the CLI prints as it is: the API's code and message, or one of the CLI's own, which has no status
export class FileportError extends Error {
  code: string
  status: number

  constructor(message: string, code = 'cli.failed', status = 0) {
    super(message)
    this.code = code
    this.status = status
  }
}

export type Product = 'send' | 'photobook'

// A file's address on an upload server, see upload.ts
export type FileAddress = { index: number; name: string; size: number; parts: number; uploadUrl: string }

export type StartedUpload = {
  id: string
  product: Product
  name: string
  link: string
  expiresAt: string | null
  files: Array<FileAddress>
}

export type AddedFiles = { id: string; files: Array<FileAddress> }

export type UploadFile = { index: number; name: string; size: number; finished: boolean }

export type AlbumSettings = {
  order?: 'name-asc' | 'name-desc' | 'date-asc' | 'date-desc'
  layout?: 'dense' | 'normal' | 'sparse'
  exif?: boolean
  chapters?: boolean
  picks?: boolean
  shared?: boolean
}

export type Upload = {
  id: string
  product: Product
  name: string
  description: string
  tags: string
  link: string
  size: number
  createdAt: string | null
  expiresAt: string | null
  expiry: string
  password: boolean
  finished: boolean
  downloads?: number
  views?: number
  expireAfterDownload?: boolean
  notifyAfterDownload?: boolean
  downloadUrl?: string | null
  downloadUrlExpiresAt?: string | null
  album?: AlbumSettings
  files: Array<UploadFile>
}

export type UploadListItem = {
  id: string
  product: Product
  name: string
  link: string
  size: number
  fileCount: number
  createdAt: string | null
  expiresAt: string | null
  downloads?: number
  views?: number
}

export type UploadList = { uploads: Array<UploadListItem>; next: string | null }

export type Account = {
  plan: string
  storage: { used: number; limit: number }
  maxUploadSize: number
  uploadsLeft: number
}

export type CallOptions = {
  body?: unknown
  query?: Record<string, string | number | undefined>
  headers?: Record<string, string>
  // Whether a call that fails on the way or on the server goes again. GET and PATCH do
  retry?: boolean
  signal?: AbortSignal
}

// Tries after the first, for calls that go again
const RETRIES = 5

// The longest a call waits for its key's limit to pass
const MAX_WAIT = 60_000

export class Client {
  key: string
  base: string
  agent: string

  constructor(key: string, base: string, agent = USER_AGENT) {
    this.key = key
    this.base = base
    this.agent = agent
  }

  async call<T>(method: string, path: string, options: CallOptions = {}): Promise<T> {
    const { body, query = {}, headers = {}, signal } = options
    const retry = options.retry ?? (method === 'GET' || method === 'PATCH')
    const url = new URL(this.base + path)
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(name, String(value))
    }

    for (let attempt = 1; ; attempt++) {
      let res: Response
      try {
        res = await fetch(url, {
          method,
          headers: {
            authorization: `Bearer ${this.key}`,
            accept: 'application/json',
            'user-agent': this.agent,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            ...headers,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal,
        })
      } catch (err) {
        if (signal?.aborted || !retry || attempt > RETRIES) throw unreachable(err)
        await sleep(backoff(attempt), undefined, { signal })
        continue
      }

      if (res.ok) return res.status === 204 ? <T>undefined : <T>await readJson(res)

      // Calls past the key's limit wait as long as Retry-After says. Uploads past the day's limit wait for tomorrow
      const error = await readError(res)
      const limited = error.code === 'api.ratelimited'
      if (attempt > RETRIES || !(limited || (retry && res.status >= 500))) throw error
      await sleep(limited ? retryAfter(res) : backoff(attempt), undefined, { signal })
    }
  }
}

export async function readError(res: Response): Promise<FileportError> {
  const body = <{ error?: { code?: unknown; message?: unknown } } | null>await res.json().catch(() => null)
  const { code, message } = body?.error || {}
  if (typeof code === 'string' && typeof message === 'string') return new FileportError(message, code, res.status)

  return new FileportError(`Fileport answered with status ${res.status}`, 'api.failed', res.status)
}

async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json()
  } catch {
    throw new FileportError(`Fileport answered with status ${res.status} and no JSON`, 'api.failed', res.status)
  }
}

export function unreachable(err: unknown): FileportError {
  if (err instanceof FileportError) return err

  const cause = err instanceof Error ? (<{ cause?: Error }>err).cause?.message || err.message : String(err)
  return new FileportError(`Couldn't reach Fileport: ${cause}`, 'cli.network')
}

// 1, 2, 4, 8 and 16 seconds
export function backoff(attempt: number): number {
  return Math.min(1000 * 2 ** (attempt - 1), 30_000)
}

function retryAfter(res: Response): number {
  const seconds = Number(res.headers.get('retry-after'))
  return Math.min(Math.max(Number.isFinite(seconds) ? seconds : 1, 1) * 1000, MAX_WAIT)
}
