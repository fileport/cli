import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { Account, Client, FileportError } from '../client.js'
import { KEYS_PAGE, apiUrl, configPath, removeKey, saveKey } from '../config.js'
import { formatBytes } from '../format.js'
import { Values, print, printJson, printTable, warn } from './output.js'

export async function account(client: Client, _: Array<string>, values: Values) {
  const account = await client.call<Account>('GET', '/account')
  if (values.json) return printJson(account)

  printTable([
    ['Plan', planName(account.plan)],
    ['Storage', `${formatBytes(account.storage.used)} of ${formatBytes(account.storage.limit)}`],
    ['Upload size', `Up to ${formatBytes(account.maxUploadSize)}`],
    ['Uploads left', `${account.uploadsLeft.toLocaleString('en-US')} today`],
  ])
}

// The key from a prompt that hides it, or from stdin, as with echo $KEY | fileport login. It's saved once it works
export async function login() {
  const key = process.stdin.isTTY ? await askKey() : (await readStdin()).trim()
  if (!key) throw new FileportError(`No key. Create one at ${KEYS_PAGE}`)

  const account = await new Client(key, apiUrl()).call<Account>('GET', '/account')
  await saveKey(key)
  print(`Saved the key of your ${planName(account.plan)} account in ${configPath()}`)
}

export async function logout() {
  warn((await removeKey()) ? 'Removed the saved key' : 'No key was saved')
}

async function askKey(): Promise<string> {
  warn(`Create a key at ${KEYS_PAGE}`)
  let hidden = false
  const output = new Writable({
    write(chunk, _, done) {
      if (!hidden) process.stderr.write(chunk)
      done()
    },
  })

  const lines = createInterface({ input: process.stdin, output, terminal: true })
  const answer = lines.question('API key: ')
  hidden = true
  const key = await answer
  lines.close()
  process.stderr.write('\n')
  return key.trim()
}

async function readStdin(): Promise<string> {
  let text = ''
  for await (const chunk of process.stdin) text += chunk
  return text
}

function planName(plan: string): string {
  return plan.charAt(0).toUpperCase() + plan.slice(1)
}
