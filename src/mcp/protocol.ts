import { Client, FileportError } from '../client.js'
import { KEYS_PAGE, apiUrl, findKey } from '../config.js'
import { formatBytes } from '../format.js'
import { MCP_USER_AGENT, VERSION } from '../version.js'
import { TOOLS } from './tools.js'

// MCP's JSON-RPC for both kinds of client. A 2026-07-28 client names its version in each request's _meta, with no
// handshake. An older one starts with initialize, and its requests carry no version
export const MODERN = '2026-07-28'
export const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const SUPPORTED = [MODERN, ...LEGACY]

const VERSION_META = 'io.modelcontextprotocol/protocolVersion'

const SERVER = { name: 'fileport', title: 'Fileport', version: VERSION, websiteUrl: 'https://fileport.io/api' }

const INSTRUCTIONS =
  'Fileport uploads files and folders from this computer and answers with a link anyone can download them from. Use send_files to send files, and share the link it answers with. Sizes are in bytes.'

const CAPABILITIES = { tools: { listChanged: false } }

// How long a client may use the tools list and the discovery answer before asking again, as they change with a new
// version alone
const CACHE = { ttlMs: 3_600_000, cacheScope: 'public' }

// A progress notification at most this often, as a large upload's bytes would send thousands
const PROGRESS_EVERY = 1000

type Id = string | number
type Params = Record<string, any>
type Request = { jsonrpc?: unknown; id?: Id | null; method?: unknown; params?: Params }
type Outgoing = Record<string, unknown>

export class McpServer {
  private send: (message: Outgoing) => void
  private running = new Map<Id, AbortController>()

  constructor(send: (message: Outgoing) => void) {
    this.send = send
  }

  // One message from the client. Never throws: a request gets its answer or error, and a notification nothing
  async receive(line: string) {
    let message: Request
    try {
      message = JSON.parse(line)
    } catch {
      return this.error(null, -32700, 'Parse error')
    }

    const { id, method, params = {} } = message ?? {}
    const request = id !== undefined && id !== null
    if (message?.jsonrpc !== '2.0' || typeof method !== 'string') {
      if (request) this.error(id, -32600, 'Invalid request')
      return
    }

    if (!request) return this.notification(method, params)

    try {
      await this.request(id, method, params)
    } catch (err) {
      this.error(id, -32603, err instanceof Error ? err.message : String(err))
    }
  }

  // Stops every call, once the client is gone
  stop() {
    for (const controller of this.running.values()) controller.abort()
  }

  private notification(method: string, params: Params) {
    if (method === 'notifications/cancelled') this.running.get(params.requestId)?.abort()
  }

  private async request(id: Id, method: string, params: Params) {
    if (method === 'initialize') {
      const asked = params.protocolVersion
      return this.result(id, {
        protocolVersion: LEGACY.includes(asked) ? asked : LEGACY[0],
        capabilities: CAPABILITIES,
        serverInfo: SERVER,
        instructions: INSTRUCTIONS,
      })
    }

    if (method === 'ping') return this.result(id, {})

    if (method === 'server/discover') {
      const { websiteUrl, ...info } = SERVER
      return this.result(id, {
        resultType: 'complete',
        supportedVersions: SUPPORTED,
        capabilities: CAPABILITIES,
        instructions: INSTRUCTIONS,
        ...CACHE,
        _meta: { 'io.modelcontextprotocol/serverInfo': info },
      })
    }

    const version = params._meta?.[VERSION_META]
    if (version !== undefined && !SUPPORTED.includes(version)) {
      return this.error(id, -32022, 'Unsupported protocol version', { supported: SUPPORTED, requested: version })
    }

    const modern = version === MODERN
    const complete = (result: Outgoing) => this.result(id, modern ? { resultType: 'complete', ...result } : result)

    if (method === 'tools/list') {
      const tools = TOOLS.map(({ run, ...tool }) => tool)
      return complete(modern ? { tools, ...CACHE } : { tools })
    }

    if (method === 'tools/call') {
      const tool = TOOLS.find((tool) => tool.name === params.name)
      if (!tool) return this.error(id, -32602, `Unknown tool: ${params.name}`)

      const result = await this.call(id, params, tool.run)
      if (result) complete(result)
      return
    }

    this.error(id, -32601, `Method not found: ${method}`)
  }

  // A tool's answer, or its error for the assistant to read. Null once the client cancelled it, which needs none
  private async call(id: Id, params: Params, run: (typeof TOOLS)[number]['run']): Promise<Outgoing | null> {
    const controller = new AbortController()
    this.running.set(id, controller)

    try {
      const key = await findKey()
      if (!key) throw new FileportError(`Set FILEPORT_API_KEY to an API key from ${KEYS_PAGE}`)

      const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {}
      const structured = await run(args, {
        client: new Client(key, apiUrl(), MCP_USER_AGENT),
        signal: controller.signal,
        onProgress: this.progress(params._meta?.progressToken),
      })
      return { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured }
    } catch (err) {
      if (controller.signal.aborted) return null
      return { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true }
    } finally {
      this.running.delete(id)
    }
  }

  // Bytes sent, for a client that asked for progress with a token
  private progress(token: unknown): (sent: number, total: number) => void {
    if (typeof token !== 'string' && typeof token !== 'number') return () => {}

    let last = 0
    let reported = -1
    return (sent, total) => {
      if (sent <= reported || (sent < total && Date.now() - last < PROGRESS_EVERY)) return
      last = Date.now()
      reported = sent
      const message = `${formatBytes(sent)} of ${formatBytes(total)}`
      this.send({
        jsonrpc: '2.0',
        method: 'notifications/progress',
        params: { progressToken: token, progress: sent, total, message },
      })
    }
  }

  private result(id: Id, result: Outgoing) {
    this.send({ jsonrpc: '2.0', id, result })
  }

  private error(id: Id | null, code: number, message: string, data?: unknown) {
    this.send({ jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } })
  }
}
