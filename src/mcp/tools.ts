import { Account, Client, FileportError, Upload, UploadList } from '../client.js'
import { LocalFile, localFiles, totalSize } from '../files.js'
import { addFiles, sendFiles, startUpload } from '../upload.js'

export type ToolContext = {
  client: Client
  signal: AbortSignal
  onProgress: (sent: number, total: number) => void
}

type Schema = Record<string, unknown>

export type Tool = {
  name: string
  title: string
  description: string
  inputSchema: Schema
  outputSchema: Schema
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean }
  run: (args: Record<string, unknown>, context: ToolContext) => Promise<Record<string, unknown>>
}

// Lists answer this many uploads at a time, and an upload this many of its files, as a long answer costs the
// assistant its context
const LIST_PAGE = 25
const FILES_SHOWN = 100

const ID = { type: 'string', description: "The upload's id, the end of its link" }
const PATHS = {
  type: 'array',
  items: { type: 'string' },
  minItems: 1,
  description: 'Files and folders on this computer. A folder sends every file in it',
}
const TIME = { type: ['string', 'null'], format: 'date-time' }
const PRODUCT = { type: 'string', enum: ['send', 'photobook'] }

const SENT = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    link: { type: 'string', description: 'Anyone with it can download the files' },
    files: { type: 'integer' },
    size: { type: 'integer', description: 'Bytes' },
    emptyFilesLeftOut: { type: 'array', items: { type: 'string' }, description: "An upload can't have empty files" },
  },
  required: ['id', 'files', 'size', 'emptyFilesLeftOut'],
}

const ALBUM = {
  type: 'object',
  additionalProperties: false,
  properties: {
    order: { type: 'string', enum: ['name-asc', 'name-desc', 'date-asc', 'date-desc'] },
    layout: { type: 'string', enum: ['dense', 'normal', 'sparse'] },
    exif: { type: 'boolean', description: 'Whether visitors see what the camera recorded' },
    chapters: { type: 'boolean', description: 'Whether the album shows its folders, else its days, as chapters' },
    picks: { type: 'boolean', description: 'Whether visitors can heart photos and send them as their picks' },
    shared: { type: 'boolean', description: 'Whether anyone with the link can add their photos' },
  },
}

const UPLOAD = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    product: PRODUCT,
    name: { type: 'string' },
    description: { type: 'string' },
    tags: { type: 'string' },
    link: { type: 'string' },
    size: { type: 'integer', description: 'Bytes' },
    createdAt: TIME,
    expiresAt: TIME,
    expiry: { type: 'string' },
    password: { type: 'boolean' },
    finished: { type: 'boolean', description: 'Whether every file arrived' },
    downloads: { type: 'integer', description: 'Send uploads only' },
    views: { type: 'integer', description: 'Photobooks only' },
    expireAfterDownload: { type: 'boolean' },
    notifyAfterDownload: { type: 'boolean' },
    album: ALBUM,
    fileCount: { type: 'integer' },
    files: {
      type: 'array',
      description: `The first ${FILES_SHOWN} files`,
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer', description: 'The number remove_files takes' },
          name: { type: 'string' },
          size: { type: 'integer' },
          finished: { type: 'boolean' },
        },
        required: ['index', 'name', 'size', 'finished'],
      },
    },
  },
  required: ['id', 'product', 'name', 'link', 'size', 'expiresAt', 'finished', 'fileCount', 'files'],
}

const NO_PARAMS = { type: 'object', additionalProperties: false }

export const TOOLS: Array<Tool> = [
  {
    name: 'send_files',
    title: 'Send Files',
    description:
      'Uploads files and folders from this computer to Fileport and answers with a link anyone can download them ' +
      'from. Answers once every file is in.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        paths: PATHS,
        name: {
          type: 'string',
          maxLength: 250,
          description: "The upload's name. The file's or folder's when left out",
        },
        photobook: { type: 'boolean', description: 'Makes a photo album, which needs mostly photos and videos' },
      },
      required: ['paths'],
    },
    outputSchema: SENT,
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (args, { client, signal, onProgress }) => {
      const { files, empty } = await readFiles(args.paths)
      const name = optional(args, 'name', 'string')
      const product = optional(args, 'photobook', 'boolean') ? 'photobook' : 'send'
      const upload = await startUpload(client, files, { name, product }, signal)
      await sendFiles(files, upload.files, { signal, onProgress })
      return { id: upload.id, link: upload.link, ...sent(files, empty) }
    },
  },
  {
    name: 'add_files',
    title: 'Add Files',
    description: 'Adds files and folders from this computer to an upload. Its link stays the same.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { id: ID, paths: PATHS },
      required: ['id', 'paths'],
    },
    outputSchema: SENT,
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (args, { client, signal, onProgress }) => {
      const id = required(args, 'id')
      const { files, empty } = await readFiles(args.paths)
      const added = await addFiles(client, id, files, signal)
      await sendFiles(files, added.files, { signal, onProgress })
      return { id, ...sent(files, empty) }
    },
  },
  {
    name: 'list_uploads',
    title: 'List Uploads',
    description: `Lists the account's uploads, newest first, ${LIST_PAGE} at a time.`,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        product: { ...PRODUCT, description: 'Send uploads or photobooks alone. Both when left out' },
        cursor: { type: 'string', description: 'The next of the answer before, for the next uploads' },
      },
    },
    outputSchema: {
      type: 'object',
      properties: {
        uploads: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              product: PRODUCT,
              name: { type: 'string' },
              link: { type: 'string' },
              size: { type: 'integer', description: 'Bytes' },
              fileCount: { type: 'integer' },
              createdAt: TIME,
              expiresAt: TIME,
              downloads: { type: 'integer', description: 'Send uploads only' },
              views: { type: 'integer', description: 'Photobooks only' },
            },
            required: ['id', 'product', 'name', 'link', 'size', 'fileCount', 'expiresAt'],
          },
        },
        next: { type: ['string', 'null'], description: 'The cursor for the next uploads, null after the last' },
      },
      required: ['uploads', 'next'],
    },
    annotations: { readOnlyHint: true },
    run: async (args, { client, signal }) => {
      const query = {
        product: optional(args, 'product', 'string'),
        cursor: optional(args, 'cursor', 'string'),
        limit: LIST_PAGE,
      }
      return await client.call<UploadList>('GET', '/uploads', { query, signal })
    },
  },
  {
    name: 'get_upload',
    title: 'Get Upload',
    description: "An upload's link, size, files, expiry and downloads.",
    inputSchema: { type: 'object', additionalProperties: false, properties: { id: ID }, required: ['id'] },
    outputSchema: UPLOAD,
    annotations: { readOnlyHint: true },
    run: async (args, { client, signal }) => {
      const upload = await client.call<Upload>('GET', uploadPath(args), { signal })
      return shown(upload)
    },
  },
  {
    name: 'edit_upload',
    title: 'Edit Upload',
    description:
      "Changes an upload's name, description, tags, expiry, password and download settings, or a photobook's album " +
      'settings. Fields left out stay as they are.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: ID,
        name: { type: 'string', minLength: 1, maxLength: 250 },
        description: { type: 'string', maxLength: 250 },
        tags: { type: 'string', maxLength: 250 },
        expiry: { type: 'string', enum: ['1d', '7d', '30d', '3m', '6m', '1y', 'noexpire'] },
        password: { type: 'string', maxLength: 250, description: 'An empty one removes the password' },
        expireAfterDownload: { type: 'boolean', description: 'Send uploads only: deletes it after its first download' },
        notifyAfterDownload: { type: 'boolean', description: 'Send uploads only: emails the owner at each download' },
        album: { ...ALBUM, description: 'Photobooks only' },
      },
      required: ['id'],
    },
    outputSchema: UPLOAD,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    run: async (args, { client, signal }) => {
      const { id, ...body } = args
      const upload = await client.call<Upload>('PATCH', uploadPath({ id }), { body, signal })
      return shown(upload)
    },
  },
  {
    name: 'remove_files',
    title: 'Remove Files',
    description: 'Removes files from an upload by their index from get_upload. An upload keeps one file at least.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { id: ID, indices: { type: 'array', items: { type: 'integer', minimum: 0 }, minItems: 1 } },
      required: ['id', 'indices'],
    },
    outputSchema: UPLOAD,
    annotations: { readOnlyHint: false, destructiveHint: true },
    run: async (args, { client, signal }) => {
      const { indices } = args
      if (!Array.isArray(indices) || !indices.length || !indices.every((i) => Number.isSafeInteger(i) && i >= 0)) {
        throw new FileportError('indices is a list of file numbers from get_upload')
      }

      const upload = await client.call<Upload>('DELETE', `${uploadPath(args)}/files/${indices.join(',')}`, { signal })
      return shown(upload)
    },
  },
  {
    name: 'delete_upload',
    title: 'Delete Upload',
    description: 'Deletes an upload. Its link stops working.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { id: ID }, required: ['id'] },
    outputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, deleted: { type: 'boolean' } },
      required: ['id', 'deleted'],
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
    run: async (args, { client, signal }) => {
      await client.call('DELETE', uploadPath(args), { signal })
      return { id: required(args, 'id'), deleted: true }
    },
  },
  {
    name: 'get_account',
    title: 'Account',
    description: "The account's plan, storage, largest upload and uploads left today. Sizes are in bytes.",
    inputSchema: NO_PARAMS,
    outputSchema: {
      type: 'object',
      properties: {
        plan: { type: 'string' },
        storage: {
          type: 'object',
          properties: { used: { type: 'integer' }, limit: { type: 'integer' } },
          required: ['used', 'limit'],
        },
        maxUploadSize: { type: 'integer' },
        uploadsLeft: { type: 'integer', description: 'Uploads left today' },
      },
      required: ['plan', 'storage', 'maxUploadSize', 'uploadsLeft'],
    },
    annotations: { readOnlyHint: true },
    run: async (_, { client, signal }) => await client.call<Account>('GET', '/account', { signal }),
  },
]

async function readFiles(paths: unknown): Promise<{ files: Array<LocalFile>; empty: Array<string> }> {
  if (!Array.isArray(paths) || !paths.length || !paths.every((path) => typeof path === 'string' && path)) {
    throw new FileportError('paths is a list of files and folders on this computer')
  }

  const found = await localFiles(paths)
  if (!found.files.length) throw new FileportError('These paths have no files with bytes in them')
  return found
}

function sent(files: Array<LocalFile>, empty: Array<string>) {
  return { files: files.length, size: totalSize(files), emptyFilesLeftOut: empty }
}

// Without the owner's download link, which counts no downloads and is the owner's alone to use
function shown({ downloadUrl, downloadUrlExpiresAt, ...upload }: Upload): Record<string, unknown> {
  return { ...upload, fileCount: upload.files.length, files: upload.files.slice(0, FILES_SHOWN) }
}

function uploadPath(args: Record<string, unknown>): string {
  return `/uploads/${encodeURIComponent(required(args, 'id'))}`
}

function required(args: Record<string, unknown>, name: string): string {
  const value = args[name]
  if (typeof value !== 'string' || !value) throw new FileportError(`${name} is missing`)
  return value
}

function optional<T extends 'string' | 'boolean'>(
  args: Record<string, unknown>,
  name: string,
  type: T,
): (T extends 'string' ? string : boolean) | undefined {
  const value = args[name]
  if (value === undefined) return undefined
  if (typeof value !== type) throw new FileportError(`${name} is a ${type}`)
  return <never>value
}
