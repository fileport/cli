#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { Client, FileportError } from './client.js'
import { KEYS_PAGE, apiUrl, findKey } from './config.js'
import { account, login, logout } from './commands/account.js'
import { Values, print } from './commands/output.js'
import { add, send } from './commands/send.js'
import { deleteUpload, edit, get, list, removeFiles } from './commands/uploads.js'
import { serveStdio } from './mcp/stdio.js'
import { VERSION } from './version.js'

type Option = { type: 'string' | 'boolean'; about: string; value?: string }

type Command = {
  args: string
  about: string
  options?: Record<string, Option>
  // The fewest arguments it runs with
  needs?: number
  // Commands that call the API get a client with the key, and the others run alone
  run?: (client: Client, args: Array<string>, values: Values) => Promise<void>
  local?: () => Promise<void>
}

const YES: Option = { type: 'boolean', about: "Don't ask first" }
const ON_OFF = 'on|off'

const COMMANDS: Record<string, Command> = {
  send: {
    args: '<paths...>',
    about: 'Upload files and folders, and print the link',
    needs: 1,
    options: {
      name: { type: 'string', value: 'name', about: "The upload's name. The file's or folder's when left out" },
      photobook: { type: 'boolean', about: 'Make a photo album in place of a Send upload' },
      region: { type: 'string', value: 'region', about: 'Where the upload server is, like eu-central or us-east' },
    },
    run: send,
  },
  add: { args: '<id> <paths...>', about: 'Add files and folders to an upload', needs: 2, run: add },
  list: {
    args: '',
    about: 'List your uploads, newest first',
    options: {
      product: { type: 'string', value: 'send|photobook', about: 'Send uploads or photobooks alone' },
      cursor: { type: 'string', value: 'cursor', about: 'The next uploads, from the line after the list' },
    },
    run: list,
  },
  get: { args: '<id>', about: "Show an upload's details and files", needs: 1, run: get },
  edit: {
    args: '<id>',
    about: "Change an upload's name, expiry, password and more",
    needs: 1,
    options: {
      name: { type: 'string', value: 'name', about: "The upload's name" },
      description: { type: 'string', value: 'text', about: 'Its description' },
      tags: { type: 'string', value: 'tags', about: 'Its tags' },
      expiry: { type: 'string', value: '1d|7d|30d|3m|6m|1y|noexpire', about: 'When it expires' },
      password: { type: 'string', value: 'password', about: 'A password to open it, "" to remove it' },
      'expire-after-download': { type: 'string', value: ON_OFF, about: 'Delete it after its first download' },
      'notify-after-download': { type: 'string', value: ON_OFF, about: 'Email you at each download' },
      order: { type: 'string', value: 'name-asc|name-desc|date-asc|date-desc', about: "A photobook's order" },
      layout: { type: 'string', value: 'dense|normal|sparse', about: "A photobook's layout" },
      exif: { type: 'string', value: ON_OFF, about: 'Show visitors what the camera recorded' },
      chapters: { type: 'string', value: ON_OFF, about: "Show the album's folders, else its days, as chapters" },
      picks: { type: 'string', value: ON_OFF, about: 'Let visitors heart photos and send them as their picks' },
      shared: { type: 'string', value: ON_OFF, about: 'Let anyone with the link add their photos' },
    },
    run: edit,
  },
  remove: {
    args: '<id> <numbers...>',
    about: 'Remove files from an upload by their numbers in get',
    needs: 2,
    options: { yes: YES },
    run: removeFiles,
  },
  delete: { args: '<id>', about: 'Delete an upload', needs: 1, options: { yes: YES }, run: deleteUpload },
  account: { args: '', about: 'Show your plan, storage and uploads left today', run: account },
  login: { args: '', about: 'Save your API key on this computer', local: login },
  logout: { args: '', about: 'Remove the saved key', local: logout },
  mcp: { args: '', about: 'Run the MCP server for AI assistants', local: mcp },
}

const HELP = `Fileport ${VERSION}: upload large files and get a link that works at once

Usage: fileport <command> [options]

Commands:
${Object.entries(COMMANDS)
  .map(([name, command]) => `  ${`${name} ${command.args}`.padEnd(26)}${command.about}`)
  .join('\n')}

Options:
  --json                    Print the answer as JSON
  --help                    Show a command's options
  --version                 Show the version

The API key comes from FILEPORT_API_KEY, or from fileport login. Create one at ${KEYS_PAGE}`

async function main(argv: Array<string>) {
  const [name, ...rest] = argv
  if (!name || name === 'help' || name === '--help' || name === '-h') return print(HELP)
  if (name === '--version' || name === '-v') return print(VERSION)

  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : null
  if (!command) throw new FileportError(`No command ${name}. Run fileport help to see them`)

  const options = Object.fromEntries(Object.entries(command.options || {}).map(([flag, { type }]) => [flag, { type }]))
  const { values, positionals } = parseArgs({
    args: rest,
    options: { ...options, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
    allowPositionals: true,
  })
  if (values.help) return print(commandHelp(name, command))
  if (positionals.length < (command.needs || 0)) throw new FileportError(`Usage: fileport ${name} ${command.args}`)

  if (command.local) return await command.local()

  const key = await findKey()
  if (!key)
    throw new FileportError(`No API key. Set FILEPORT_API_KEY, or run fileport login. Create one at ${KEYS_PAGE}`)
  await command.run?.(new Client(key, apiUrl()), positionals, values)
}

// Ends once the client closes stdin, with nothing left to answer
async function mcp() {
  await serveStdio()
  process.exit()
}

function commandHelp(name: string, command: Command): string {
  const options = Object.entries(command.options || {}).map(([flag, option]) => {
    const usage = option.value ? `--${flag} <${option.value}>` : `--${flag}`
    return usage.length < 40 ? `  ${usage.padEnd(40)}${option.about}` : `  ${usage}\n  ${''.padEnd(40)}${option.about}`
  })

  return [
    `Usage: fileport ${name} ${command.args}`.trimEnd(),
    '',
    command.about,
    '',
    'Options:',
    ...options,
    '  --json'.padEnd(42) + 'Print the answer as JSON',
  ].join('\n')
}

// A reader that stops early, as head does, ends the output and the command with it
process.stdout.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EPIPE') process.exit()
  throw err
})

main(process.argv.slice(2)).catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : err}\n`)
  process.exitCode = 1
})
