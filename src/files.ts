import { readdir, stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { FileportError } from './client.js'

// A file on disk with the name its upload gives it, like build/assets/app.js
export type LocalFile = { path: string; name: string; size: number; modified: number }

// The files the paths name: a file under its own name, and a folder's files under the folder's name. Empty files go
// in empty, as an upload can't have them. Links inside a folder count when they lead to a file, so a link to a parent
// folder can't loop
export async function localFiles(paths: Array<string>): Promise<{ files: Array<LocalFile>; empty: Array<string> }> {
  const files: Array<LocalFile> = []
  const empty: Array<string> = []

  async function add(path: string, name: string) {
    const info = await stat(path)
    if (info.isDirectory()) {
      const entries = await readdir(path, { withFileTypes: true })
      entries.sort((a, b) => (a.name < b.name ? -1 : 1))
      for (const entry of entries) {
        const inner = join(path, entry.name)
        if (entry.isSymbolicLink() && !(await stat(inner).catch(() => null))?.isFile()) continue
        await add(inner, `${name}/${entry.name}`)
      }
      return
    }

    if (!info.isFile()) return
    if (!info.size) {
      empty.push(name)
      return
    }

    // Files dated 1970, as reproducible builds date them, would be refused at 0
    files.push({ path, name, size: info.size, modified: Math.max(Math.round(info.mtimeMs), 1) })
  }

  for (const path of paths) {
    const full = resolve(path)
    try {
      await add(full, basename(full))
    } catch (err) {
      throw new FileportError(readError(path, err))
    }
  }

  return { files, empty }
}

function readError(path: string, err: unknown): string {
  const code = (<{ code?: string }>err).code
  if (code === 'ENOENT') return `No file or folder at ${path}`
  if (code === 'EACCES' || code === 'EPERM') return `No permission to read ${path}`
  return `Couldn't read ${path}: ${err instanceof Error ? err.message : err}`
}

export function totalSize(files: Array<{ size: number }>): number {
  return files.reduce((sum, file) => sum + file.size, 0)
}
