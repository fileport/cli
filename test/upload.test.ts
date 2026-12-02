import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Client } from '../src/client.js'
import { localFiles } from '../src/files.js'
import { sendFiles, startUpload } from '../src/upload.js'
import { fakeApi } from './fake-api.js'

const PART = 100_000

// A connection dropped in the middle of a part must cost that part alone: sending the whole file again wastes up to
// the file's size, and counting the part as sent leaves a hole in the file
test('an upload cut off mid-part sends that part again and no other', async () => {
  const api = await fakeApi({ partSize: PART, cut: { file: 0, part: 2, after: PART / 2 } })
  const folder = await mkdtemp(join(tmpdir(), 'fileport-cli-'))
  const bytes = randomBytes(PART * 2.5)
  await writeFile(join(folder, 'video.mov'), bytes)

  try {
    const { files } = await localFiles([join(folder, 'video.mov')])
    const upload = await startUpload(new Client('fpk_test', `${api.base}/v1`), files, {})
    const progress: Array<number> = []
    await sendFiles(files, upload.files, { partSize: PART, onProgress: (sent) => progress.push(sent) })

    assert.deepEqual(api.puts.map(({ part, whole }) => `${part}${whole ? '' : ' cut'}`).sort(), [
      '1',
      '2',
      '2 cut',
      '3',
    ])
    assert.ok(api.file(0).equals(bytes))
    // MCP clients need progress that never goes down
    assert.ok(progress.every((sent, i) => i === 0 || sent >= progress[i - 1]))
    assert.equal(progress.at(-1), bytes.length)
  } finally {
    await api.close()
    await rm(folder, { recursive: true })
  }
})
