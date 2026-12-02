import { readFileSync } from 'node:fs'

// The package's version from its package.json, a folder up from src/ and two up from dist/src/
export const VERSION = packageVersion()

export const USER_AGENT = `fileport-cli/${VERSION}`

// The MCP server's calls, which Fileport counts apart from the CLI's
export const MCP_USER_AGENT = `${USER_AGENT} (mcp)`

function packageVersion(): string {
  for (const path of ['../package.json', '../../package.json']) {
    try {
      const pkg = JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
      if (pkg.name === '@fileport/cli') return pkg.version
    } catch {
      // Not this folder
    }
  }

  return '0.0.0'
}
