import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const KEYS_PAGE = 'https://fileport.io/account/api'

// FILEPORT_API_URL points the CLI at another Fileport, such as a test one
export function apiUrl(): string {
  return (process.env.FILEPORT_API_URL || 'https://api.fileport.io/v1').replace(/\/+$/, '')
}

// Where fileport login saves the key
export function configPath(): string {
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'fileport', 'config.json')
}

// The key in FILEPORT_API_KEY, else the one fileport login saved. Null for none
export async function findKey(): Promise<string | null> {
  const env = process.env.FILEPORT_API_KEY?.trim()
  if (env) return env

  try {
    const saved = JSON.parse(await readFile(configPath(), 'utf8'))
    return typeof saved?.apiKey === 'string' && saved.apiKey ? saved.apiKey : null
  } catch {
    return null
  }
}

// Readable by its owner alone
export async function saveKey(key: string) {
  const path = configPath()
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeFile(path, `${JSON.stringify({ apiKey: key }, null, 2)}\n`, { mode: 0o600 })
  // writeFile sets the mode of a new file alone
  await chmod(path, 0o600)
}

// Whether there was a saved key
export async function removeKey(): Promise<boolean> {
  try {
    await rm(configPath())
    return true
  } catch {
    return false
  }
}
