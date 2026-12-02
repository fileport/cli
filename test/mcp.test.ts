import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { serveStdio } from '../src/mcp/stdio.js'
import { fakeApi } from './fake-api.js'

type Message = { id?: number; result?: any; error?: any; method?: string; params?: any }

// The server on two pipes, as a client starts it, with each answer by its request's id
function connect() {
  const input = new PassThrough()
  const output = new PassThrough()
  const done = serveStdio(input, output)
  const waiting = new Map<number, (message: Message) => void>()
  const notifications: Array<Message> = []
  let buffered = ''

  output.on('data', (chunk) => {
    buffered += chunk
    let end = buffered.indexOf('\n')
    while (end >= 0) {
      const message = <Message>JSON.parse(buffered.slice(0, end))
      buffered = buffered.slice(end + 1)
      if (message.id === undefined) notifications.push(message)
      else waiting.get(message.id)?.(message)
      end = buffered.indexOf('\n')
    }
  })

  let next = 1
  return {
    notifications,
    request(method: string, params: object = {}): Promise<Message> {
      const id = next++
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      return new Promise((resolve) => waiting.set(id, resolve))
    },
    notify(method: string, params: object = {}) {
      input.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
    },
    close() {
      input.end()
      return done
    },
  }
}

const MODERN_META = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
}

// Clients on the 2025-11-25 spec start with initialize, and 2026-07-28 ones never do: a server that serves one kind
// alone shows no tools in half of the assistants
test('MCP answers a 2025-11-25 handshake and a 2026-07-28 request without one', async () => {
  const legacy = connect()
  const started = await legacy.request('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  })
  assert.equal(started.result.protocolVersion, '2025-11-25')
  assert.deepEqual(started.result.capabilities, { tools: { listChanged: false } })
  legacy.notify('notifications/initialized')

  const legacyTools = await legacy.request('tools/list')
  assert.ok(legacyTools.result.tools.some((tool: { name: string }) => tool.name === 'send_files'))
  assert.equal(legacyTools.result.resultType, undefined)
  await legacy.close()

  const modern = connect()
  const tools = await modern.request('tools/list', { _meta: MODERN_META })
  assert.equal(tools.result.resultType, 'complete')
  assert.ok(tools.result.tools.some((tool: { name: string }) => tool.name === 'send_files'))
  assert.equal(typeof tools.result.ttlMs, 'number')

  const unknown = await modern.request('tools/list', {
    _meta: { ...MODERN_META, 'io.modelcontextprotocol/protocolVersion': '2099-01-01' },
  })
  assert.equal(unknown.error.code, -32022)
  assert.ok(unknown.error.data.supported.includes('2026-07-28'))
  await modern.close()
})

// The assistant reads the link from the answer, and from its text where the client ignores structuredContent
test('send_files uploads a file and answers with its link', async () => {
  const api = await fakeApi()
  const folder = await mkdtemp(join(tmpdir(), 'fileport-mcp-'))
  await writeFile(join(folder, 'notes.txt'), 'Fileport')
  await writeFile(join(folder, 'empty.txt'), '')
  process.env.FILEPORT_API_KEY = 'fpk_test'
  process.env.FILEPORT_API_URL = `${api.base}/v1`

  const modern = connect()
  try {
    const answer = await modern.request('tools/call', {
      name: 'send_files',
      arguments: { paths: [folder] },
      _meta: { ...MODERN_META, progressToken: 'p1' },
    })

    assert.equal(answer.result.resultType, 'complete')
    assert.equal(answer.result.isError, undefined)
    assert.equal(answer.result.structuredContent.link, 'https://fileport.io/abc')
    assert.deepEqual(JSON.parse(answer.result.content[0].text), answer.result.structuredContent)
    assert.equal(answer.result.structuredContent.emptyFilesLeftOut.length, 1)
    assert.equal(api.file(0).toString(), 'Fileport')
  } finally {
    await modern.close()
    await api.close()
    await rm(folder, { recursive: true })
    delete process.env.FILEPORT_API_KEY
    delete process.env.FILEPORT_API_URL
  }
})
