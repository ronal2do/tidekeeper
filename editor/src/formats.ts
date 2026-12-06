// Reading files to import and writing results to export. Pure, so the tests run them in Node.
import type { Cell, QueryResult } from '../../src/types'

export type ExportFormat = 'csv' | 'json' | 'sql'
export type Parsed = { columns: string[]; rows: (string | null)[][] }

// ---- Copy ---------------------------------------------------------------------------------------

/** A Markdown table, pipes and line breaks escaped. */
export function toMarkdown(result: Pick<QueryResult, 'columns' | 'rows'>): string {
  const cell = (v: Cell) => (v === null ? 'NULL' : String(v)).replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
  return [
    `| ${result.columns.map((c) => cell(c)).join(' | ')} |`,
    `| ${result.columns.map(() => '---').join(' | ')} |`,
    ...result.rows.map((r) => `| ${r.map(cell).join(' | ')} |`)
  ].join('\n')
}

/** Tab-separated, which Excel, Numbers and Sheets paste as cells. */
export function toTsv(result: Pick<QueryResult, 'columns' | 'rows'>): string {
  const cell = (v: Cell) => {
    const s = v === null ? '' : String(v)
    return /[\t\n\r"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return [result.columns.map(cell), ...result.rows.map((r) => r.map(cell))].map((r) => r.join('\t')).join('\r\n')
}

// ---- Export -------------------------------------------------------------------------------------

function csvField(v: Cell): string {
  if (v === null) return ''
  const s = String(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function sqlLiteral(v: Cell): string {
  if (v === null) return 'NULL'
  if (typeof v === 'number') return String(v)
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  return `'${v.replace(/'/g, "''")}'`
}

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`

/** `table` names the INSERT target for SQL; it is `schema.table` or a bare name, already quoted. */
export function serialize(result: Pick<QueryResult, 'columns' | 'rows'>, format: ExportFormat, table = 'exported'): string {
  const { columns, rows } = result
  if (format === 'csv') return [columns.map(csvField), ...rows.map((r) => r.map(csvField))].map((r) => r.join(',')).join('\r\n') + '\r\n'
  if (format === 'json') {
    return JSON.stringify(
      rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]]))),
      null,
      2
    )
  }
  const cols = columns.map(ident).join(', ')
  return rows.map((r) => `INSERT INTO ${table} (${cols}) VALUES (${r.map(sqlLiteral).join(', ')});`).join('\n') + '\n'
}

export const MIME: Record<ExportFormat, string> = { csv: 'text/csv', json: 'application/json', sql: 'application/sql' }

// ---- Import -------------------------------------------------------------------------------------

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF; `,` or `;` (whichever the header uses more). */
export function parseCsv(text: string): Parsed {
  const src = text.replace(/^﻿/, '')
  const firstLine = src.slice(0, src.search(/\r?\n|$/))
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ','
  const records: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"'
        i++
      } else if (c === '"') quoted = false
      else field += c
    } else if (c === '"' && field === '') quoted = true
    else if (c === sep) {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      row.push(field)
      records.push(row)
      row = []
      field = ''
    } else field += c
  }
  if (field !== '' || row.length) {
    row.push(field)
    records.push(row)
  }
  const [header = [], ...body] = records.filter((r) => r.length > 1 || r[0] !== '')
  return { columns: header.map((h) => h.trim()), rows: body.map((r) => header.map((_, i) => r[i] ?? '')) }
}

/** A JSON array of objects (or `{ rows: [...] }`); nested values become JSON text. */
export function parseJsonRows(text: string): Parsed {
  const data = JSON.parse(text) as unknown
  const list = Array.isArray(data) ? data : (data as { rows?: unknown }).rows
  if (!Array.isArray(list) || !list.every((r) => r && typeof r === 'object' && !Array.isArray(r))) {
    throw new Error('Expected a JSON array of objects, one per row.')
  }
  const columns: string[] = []
  for (const r of list as Record<string, unknown>[]) for (const k of Object.keys(r)) if (!columns.includes(k)) columns.push(k)
  const rows = (list as Record<string, unknown>[]).map((r) =>
    columns.map((c) => {
      const v = r[c]
      if (v === null || v === undefined) return null
      return typeof v === 'object' ? JSON.stringify(v) : String(v)
    })
  )
  return { columns, rows }
}

/** Matches file columns to table columns by name, ignoring case, spaces, dashes and underscores. */
export function autoMap(fileColumns: string[], tableColumns: string[]): (string | null)[] {
  const norm = (s: string) => s.toLowerCase().replace(/[\s_-]/g, '')
  return fileColumns.map((f) => tableColumns.find((t) => norm(t) === norm(f)) ?? null)
}
