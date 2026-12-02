import { createInterface } from 'node:readline'
import { Readable, Writable } from 'node:stream'
import { McpServer } from './protocol.js'

// MCP over stdio: one JSON-RPC message a line each way, so logs go to stderr alone. Ends when stdin does, as the
// client is gone then
export async function serveStdio(input: Readable = process.stdin, output: Writable = process.stdout) {
  const server = new McpServer((message) => output.write(`${JSON.stringify(message)}\n`))
  const calls = new Set<Promise<void>>()

  for await (const line of createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY })) {
    if (!line.trim()) continue

    const call = server.receive(line)
    calls.add(call)
    call.finally(() => calls.delete(call))
  }

  server.stop()
  await Promise.allSettled(calls)
}
