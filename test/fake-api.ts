import { IncomingMessage, Server, ServerResponse, createServer } from 'node:http'
import { AddressInfo } from 'node:net'

// Fileport's API and an upload server on localhost, as their answers look. Upload answers one upload, abc
export type FakeApi = {
  base: string
  // Every PUT: its file, part and whether its body came whole
  puts: Array<{ file: number; part: number; whole: boolean }>
  // The bytes of each file as its parts left them
  file: (index: number) => Buffer
  close: () => Promise<void>
}

export type FakeOptions = {
  partSize?: number
  // Drops the connection once this many bytes of the part's first PUT arrived
  cut?: { file: number; part: number; after: number }
}

export async function fakeApi({ partSize = 100_000_000, cut }: FakeOptions = {}): Promise<FakeApi> {
  const puts: FakeApi['puts'] = []
  const sizes: Array<number> = []
  const parts = new Map<string, Buffer>()
  let base = ''

  const partsOf = (size: number) => Math.max(1, Math.ceil(size / partSize))
  const received = (index: number) =>
    Array.from({ length: partsOf(sizes[index]) }, (_, i) => i + 1).filter((part) => parts.has(`${index}-${part}`))

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', base)
    const fileMatch = url.pathname.match(/^\/v1\/files\/abc\/(\d+)$/)

    if (req.method === 'POST' && url.pathname === '/v1/uploads') {
      const body = JSON.parse((await read(req)).toString())
      const files = <Array<{ name: string; size: number }>>body.files
      sizes.push(...files.map((file) => file.size))
      return answer(res, 201, {
        id: 'abc',
        product: body.product || 'send',
        name: body.name || files[0].name,
        link: 'https://fileport.io/abc',
        expiresAt: null,
        files: files.map((file, index) => ({
          index,
          name: file.name,
          size: file.size,
          parts: partsOf(file.size),
          uploadUrl: `${base}/v1/files/abc/${index}`,
        })),
      })
    }

    if (req.method === 'GET' && url.pathname === '/v1/account') {
      return answer(res, 200, { plan: 'pro', storage: { used: 0, limit: 1e12 }, maxUploadSize: 25e10, uploadsLeft: 50 })
    }

    if (fileMatch && req.method === 'PUT') {
      const file = Number(fileMatch[1])
      const part = Number(url.searchParams.get('part') || 1)
      const cutHere =
        cut && cut.file === file && cut.part === part && !puts.some((put) => put.file === file && put.part === part)
      const body = await read(req, cutHere ? cut.after : undefined)
      const whole = body.length === Number(req.headers['content-length'])
      puts.push({ file, part, whole })
      if (!whole) return req.socket.destroy()

      parts.set(`${file}-${part}`, body)
      const count = partsOf(sizes[file])
      return answer(res, 200, { part, parts: count, done: received(file).length === count })
    }

    if (fileMatch && req.method === 'GET') {
      const file = Number(fileMatch[1])
      const held = received(file)
      return answer(res, 200, {
        size: sizes[file],
        parts: partsOf(sizes[file]),
        received: held,
        done: held.length === partsOf(sizes[file]),
      })
    }

    answer(res, 404, { error: { code: 'api.notfound', message: 'No such call' } })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(<AddressInfo>server.address()).port}`

  return {
    base,
    puts,
    file: (index) => Buffer.concat(received(index).map((part) => <Buffer>parts.get(`${index}-${part}`))),
    close: () => {
      server.closeAllConnections()
      return new Promise((resolve) => server.close(() => resolve()))
    },
  }
}

// The body, or its first bytes up to stop, after which the rest is left unread
function read(req: IncomingMessage, stop?: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Array<Buffer> = []
    let length = 0
    req.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
      length += chunk.length
      if (stop !== undefined && length >= stop) {
        req.pause()
        resolve(Buffer.concat(chunks).subarray(0, stop))
      }
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function answer(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}
