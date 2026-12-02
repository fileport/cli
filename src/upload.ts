import { randomUUID } from 'node:crypto'
import { openAsBlob } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  AddedFiles,
  Client,
  FileAddress,
  FileportError,
  Product,
  StartedUpload,
  backoff,
  readError,
  unreachable,
} from './client.js'
import { LocalFile } from './files.js'
import { USER_AGENT } from './version.js'

// Each file goes to its address in parts of this size, the last one the rest, as ?part=1, ?part=2 and on
export const PART_SIZE = 100_000_000

// Parts on their way at once
const PUTS = 4

// Tries after the first for a part, which a dropped connection or a restarting upload server costs
const PART_RETRIES = 6

export type SendOptions = {
  // Bytes on their way, which never go down, as a part sent again counts once
  onProgress?: (sent: number, total: number) => void
  signal?: AbortSignal
  partSize?: number
}

export function startUpload(
  client: Client,
  files: Array<LocalFile>,
  params: { name?: string; product?: Product; region?: string },
  signal?: AbortSignal,
): Promise<StartedUpload> {
  // The key makes a call sent again after a lost answer get that answer, in place of a second upload
  return client.call<StartedUpload>('POST', '/uploads', {
    body: { ...params, files: files.map(fileParam) },
    headers: { 'idempotency-key': randomUUID() },
    retry: true,
    signal,
  })
}

export function addFiles(client: Client, id: string, files: Array<LocalFile>, signal?: AbortSignal) {
  return client.call<AddedFiles>('POST', `/uploads/${encodeURIComponent(id)}/files`, {
    body: { files: files.map(fileParam) },
    signal,
  })
}

function fileParam({ name, size, modified }: LocalFile) {
  return { name, size, modified }
}

// Sends each file to its address in parts, PUTS at once. A part that fails goes again unless a GET of its address
// shows it arrived, so a dropped connection costs that part alone. The first error that more tries can't fix stops
// every part
export async function sendFiles(files: Array<LocalFile>, addresses: Array<FileAddress>, options: SendOptions = {}) {
  const partSize = options.partSize ?? PART_SIZE
  const total = files.reduce((sum, file) => sum + file.size, 0)
  const stop = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal

  let sent = 0
  const counted = (bytes: number) => {
    sent += bytes
    options.onProgress?.(sent, total)
  }

  const parts: Array<() => Promise<void>> = []
  files.forEach((file, i) => {
    const address = addresses[i]
    let blob: Promise<Blob> | null = null
    for (let part = 1; part <= address.parts; part++) {
      parts.push(async () => {
        blob ??= openAsBlob(file.path)
        const start = (part - 1) * partSize
        const slice = (await blob).slice(start, Math.min(start + partSize, file.size))
        await sendPart(address.uploadUrl, part, slice, counted, signal)
      })
    }
  })

  let next = 0
  let failed: unknown = null
  const worker = async () => {
    while (next < parts.length && !failed) {
      const part = parts[next++]
      try {
        await part()
      } catch (err) {
        failed ??= err
        stop.abort()
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(PUTS, parts.length) }, worker))
  if (failed) throw options.signal?.aborted ? options.signal.reason : unreachable(failed)
}

async function sendPart(
  address: string,
  part: number,
  slice: Blob,
  counted: (bytes: number) => void,
  signal: AbortSignal,
) {
  // The most bytes of any try, so a try again counts once it passes the one before
  let best = 0

  for (let attempt = 1; ; attempt++) {
    let read = 0
    const body = slice.stream().pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          read += chunk.byteLength
          if (read > best) {
            counted(read - best)
            best = read
          }
          controller.enqueue(chunk)
        },
      }),
    )

    let error: FileportError | null = null
    try {
      const res = await fetch(`${address}?part=${part}`, {
        method: 'PUT',
        headers: { 'content-length': String(slice.size), 'user-agent': USER_AGENT },
        body,
        duplex: 'half',
        signal,
      })

      if (res.ok) {
        await res.body?.cancel()
        counted(slice.size - best)
        return
      }

      // Sent before, by a try whose answer got lost
      error = await readError(res)
      if (error.code === 'file.done') {
        counted(slice.size - best)
        return
      }

      if (!retries(res.status) || attempt > PART_RETRIES) throw error
    } catch (err) {
      if (err === error || signal.aborted || attempt > PART_RETRIES) throw err
    }

    await sleep(backoff(attempt), undefined, { signal })
    if (await partArrived(address, part, signal)) {
      counted(slice.size - best)
      return
    }
  }
}

// Upload servers restart and answer 5xx for a moment, while 507 means this one is full for good
function retries(status: number): boolean {
  return status === 429 || (status >= 500 && status !== 507)
}

// Whether the upload server holds the part, from a GET of the file's address
async function partArrived(address: string, part: number, signal: AbortSignal): Promise<boolean> {
  try {
    const res = await fetch(address, { headers: { 'user-agent': USER_AGENT }, signal })
    if (!res.ok) return false

    const held = <{ received?: Array<number>; done?: boolean }>await res.json()
    return held.done === true || !!held.received?.includes(part)
  } catch {
    return false
  }
}
