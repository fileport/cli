import { Client, FileAddress, FileportError } from '../client.js'
import { LocalFile, localFiles, totalSize } from '../files.js'
import { formatBytes, plural } from '../format.js'
import { addFiles, sendFiles, startUpload } from '../upload.js'
import { Values, print, printJson, warn } from './output.js'

// The link prints as soon as the upload starts, as it works from then on, and progress shows on a terminal alone
export async function send(client: Client, paths: Array<string>, values: Values) {
  const files = await readFiles(paths)
  const upload = await startUpload(client, files, {
    name: <string | undefined>values.name,
    product: values.photobook ? 'photobook' : 'send',
    region: <string | undefined>values.region,
  })
  if (!values.json) print(upload.link)

  await sendWithProgress(files, upload.files, 'Uploaded')
  if (values.json) printJson({ ...upload, files: upload.files.map(publicFile) })
}

export async function add(client: Client, [id, ...paths]: Array<string>, values: Values) {
  const files = await readFiles(paths)
  const added = await addFiles(client, id, files)

  await sendWithProgress(files, added.files, 'Added')
  if (values.json) printJson({ ...added, files: added.files.map(publicFile) })
}

async function readFiles(paths: Array<string>): Promise<Array<LocalFile>> {
  const { files, empty } = await localFiles(paths)
  if (empty.length) warn(`Left out ${plural(empty.length, 'empty file')}: ${listed(empty)}`)
  if (!files.length) throw new FileportError('No files to upload')
  return files
}

async function sendWithProgress(files: Array<LocalFile>, addresses: Array<FileAddress>, done: string) {
  const terminal = process.stderr.isTTY
  let drawn = 0
  const draw = (text: string) => process.stderr.write(`\r\x1b[K${text}`)

  try {
    await sendFiles(files, addresses, {
      onProgress: (sent, total) => {
        if (!terminal || Date.now() - drawn < 100) return
        drawn = Date.now()
        draw(`Uploading ${formatBytes(sent)} of ${formatBytes(total)}`)
      },
    })
  } finally {
    if (terminal) draw('')
  }

  if (terminal) warn(`${done} ${plural(files.length, 'file')}, ${formatBytes(totalSize(files))}`)
}

// Addresses are of no use once the files are in
function publicFile({ index, name, size }: FileAddress) {
  return { index, name, size }
}

function listed(names: Array<string>): string {
  const shown = names.slice(0, 5).join(', ')
  return names.length > 5 ? `${shown} and ${names.length - 5} more` : shown
}
