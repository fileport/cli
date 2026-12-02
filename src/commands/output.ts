// A command's options as parseArgs reads them
export type Values = Record<string, string | boolean | undefined>

// Answers go to stdout, so scripts can read them, and everything else to stderr
export function print(text: string) {
  process.stdout.write(`${text}\n`)
}

export function printJson(value: unknown) {
  print(JSON.stringify(value, null, 2))
}

export function warn(text: string) {
  process.stderr.write(`${text}\n`)
}

// Rows of columns, each as wide as its widest cell
export function printTable(rows: Array<Array<string>>) {
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((row) => row[i].length))) || []
  for (const row of rows) print(row.map((cell, i) => cell.padEnd(i < row.length - 1 ? widths[i] : 0)).join('  '))
}
