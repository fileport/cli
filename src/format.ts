// Sizes as Fileport shows them: 1.2 GB, 48 MB, 900 KB
export function formatBytes(bytes: number): string {
  const [divider, unit] =
    bytes < 1e6 ? [1e3, 'KB'] : bytes < 1e9 ? [1e6, 'MB'] : bytes < 1e12 ? [1e9, 'GB'] : [1e12, 'TB']
  const ratio = bytes / divider
  const out = Math.trunc(ratio) >= 10 ? String(Math.round(ratio)) : ratio.toFixed(1)
  return `${out.endsWith('.0') ? out.slice(0, -2) : out} ${unit}`
}

// 1 file, 3 files
export function plural(count: number, word: string): string {
  return `${count.toLocaleString('en-US')} ${word}${count === 1 ? '' : 's'}`
}

// Dec 17, 2026, or Never for none
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return 'Never'
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}
