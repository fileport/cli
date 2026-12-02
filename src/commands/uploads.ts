import { createInterface } from 'node:readline/promises'
import { AlbumSettings, Client, FileportError, Upload, UploadList } from '../client.js'
import { formatBytes, formatDate, plural } from '../format.js'
import { Values, print, printJson, printTable, warn } from './output.js'

export async function list(client: Client, _: Array<string>, values: Values) {
  const page = await client.call<UploadList>('GET', '/uploads', {
    query: { product: <string | undefined>values.product, cursor: <string | undefined>values.cursor },
  })
  if (values.json) return printJson(page)
  if (!page.uploads.length) return warn('No uploads')

  printTable([
    ['ID', 'Name', 'Size', 'Files', 'Expires', 'Link'],
    ...page.uploads.map((upload) => [
      upload.id,
      short(upload.name, 40),
      formatBytes(upload.size),
      upload.fileCount.toLocaleString('en-US'),
      formatDate(upload.expiresAt),
      upload.link,
    ]),
  ])
  if (page.next) warn(`More: fileport list --cursor ${page.next}`)
}

export async function get(client: Client, [id]: Array<string>, values: Values) {
  const upload = await client.call<Upload>('GET', `/uploads/${encodeURIComponent(id)}`)
  if (values.json) return printJson(upload)
  printUpload(upload)
}

// Album settings are a photobook's alone
const EDIT_TEXT = ['name', 'description', 'tags', 'expiry', 'password'] as const
const EDIT_SWITCHES = {
  'expire-after-download': 'expireAfterDownload',
  'notify-after-download': 'notifyAfterDownload',
} as const
const ALBUM_TEXT = ['order', 'layout'] as const
const ALBUM_SWITCHES = ['exif', 'chapters', 'picks', 'shared'] as const

export async function edit(client: Client, [id]: Array<string>, values: Values) {
  const body: Record<string, unknown> = {}
  const album: AlbumSettings = {}
  for (const field of EDIT_TEXT) if (values[field] !== undefined) body[field] = values[field]
  for (const [flag, field] of Object.entries(EDIT_SWITCHES)) {
    if (values[flag] !== undefined) body[field] = onOff(flag, values[flag])
  }
  for (const field of ALBUM_TEXT) if (values[field] !== undefined) album[field] = <never>values[field]
  for (const field of ALBUM_SWITCHES) if (values[field] !== undefined) album[field] = onOff(field, values[field])
  if (Object.keys(album).length) body.album = album
  if (!Object.keys(body).length) throw new FileportError('Nothing to change. Run fileport edit --help to see what can')

  const upload = await client.call<Upload>('PATCH', `/uploads/${encodeURIComponent(id)}`, { body })
  if (values.json) return printJson(upload)
  printUpload(upload)
}

export async function removeFiles(client: Client, [id, ...indices]: Array<string>, values: Values) {
  if (indices.some((index) => !/^\d+$/.test(index)))
    throw new FileportError('Name files by their numbers in fileport get')
  if (!(await confirm(`Remove ${plural(indices.length, 'file')} from ${id}?`, values))) return

  const upload = await client.call<Upload>('DELETE', `/uploads/${encodeURIComponent(id)}/files/${indices.join(',')}`)
  if (values.json) return printJson(upload)
  warn(`Removed ${plural(indices.length, 'file')}`)
}

export async function deleteUpload(client: Client, [id]: Array<string>, values: Values) {
  if (!(await confirm(`Delete ${id}? Its link stops working.`, values))) return

  await client.call('DELETE', `/uploads/${encodeURIComponent(id)}`)
  if (values.json) return printJson({ id, deleted: true })
  warn('Deleted')
}

function printUpload(upload: Upload) {
  const rows = [
    ['Link', upload.link],
    ['Size', `${formatBytes(upload.size)}, ${plural(upload.files.length, 'file')}`],
    ['Expires', formatDate(upload.expiresAt)],
    upload.product === 'photobook'
      ? ['Views', String(upload.views ?? 0)]
      : ['Downloads', String(upload.downloads ?? 0)],
    ['Password', upload.password ? 'Yes' : 'No'],
  ]
  if (!upload.finished) rows.push(['Status', 'Uploading'])
  if (upload.downloadUrl)
    rows.push(['Download', `${upload.downloadUrl} (till ${formatDate(upload.downloadUrlExpiresAt)})`])

  print(upload.name)
  printTable(rows)
  print('')
  printTable(upload.files.map((file) => [String(file.index), file.name, formatBytes(file.size)]))
}

function onOff(flag: string, value: string | boolean | undefined): boolean {
  if (value === 'on' || value === 'off') return value === 'on'
  throw new FileportError(`--${flag} is on or off`)
}

// Asks on a terminal, and goes ahead in scripts and with --yes
async function confirm(question: string, values: Values): Promise<boolean> {
  if (values.yes || !process.stdin.isTTY) return true

  const lines = createInterface({ input: process.stdin, output: process.stderr })
  const answer = await lines.question(`${question} [y/N] `)
  lines.close()
  return /^y(es)?$/i.test(answer.trim())
}

function short(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}
