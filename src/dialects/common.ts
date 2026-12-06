// What every database dialect shares: turning driver values into grid cells, limits, and the
// contract each dialect module fulfils. Every call opens its own connection and closes it: the
// worker can stop between requests.
import type { Cell, QueryResult, RowEdit, TableRef, TableStructure, Target } from '../types'

export const DEFAULT_LIMIT = 200
export const MAX_LIMIT = 1000
const MAX_TEXT = 400
export const STATEMENT_TIMEOUT_MS = 60_000
export const CONNECT_TIMEOUT_MS = 8000

/** `full` keeps long text and binary whole, for export and the row detail; the grid clips them. */
export type RunOptions = { limit?: number; allowWrite?: boolean; full?: boolean }

export type PreviewOptions = {
  limit?: number
  offset?: number
  /** A WHERE condition the person typed; it runs in the same read-only transaction as any read. */
  where?: string
  orderBy?: { column: string; desc?: boolean }
  full?: boolean
}

/** Column names per table, keyed `table` in the default schema and `schema.table` elsewhere. */
export type ColumnMap = Record<string, string[]>

export interface Dialect {
  run(t: Target, sql: string, opts: RunOptions): Promise<QueryResult>
  tables(t: Target): Promise<TableRef[]>
  columns(t: Target): Promise<ColumnMap>
  preview(t: Target, schema: string, table: string, opts: PreviewOptions): Promise<QueryResult>
  /** A page of a SELECT's rows with whole values, for export. */
  queryPage(t: Target, sql: string, limit: number, offset: number): Promise<QueryResult>
  structure(t: Target, schema: string, table: string): Promise<TableStructure>
  /** Inserts rows in one transaction: all of them or none. */
  insert(t: Target, schema: string, table: string, columns: string[], rows: (string | null)[][]): Promise<{ inserted: number }>
  version(t: Target): Promise<string>
  /** Applies staged edits in one transaction, or with `dryRun` only writes them out as SQL. */
  apply(t: Target, schema: string, table: string, edits: RowEdit[], dryRun?: boolean): Promise<{ affected: number; sql: string }>
  /** Runs DDL statements, in one transaction where the database allows it. */
  ddl(t: Target, statements: string[]): Promise<{ ran: number }>
}

/** Names the statement that failed and how many ran before it, for DDL that cannot roll back. */
export function ddlFailure(error: unknown, ran: number, total: number, atomic: boolean): Error {
  const text = error instanceof Error ? error.message : String(error)
  if (atomic || ran === 0) return new Error(`${text} (nothing was changed)`)
  return new Error(`${text} (statement ${ran + 1} of ${total}; the ${ran} before it stayed applied, since this database commits DDL as it goes)`)
}

export function toCell(v: unknown, full = false): Cell {
  if (v === null || v === undefined) return null
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return Number.isFinite(v) ? v : String(v)
  if (typeof v === 'bigint') return v.toString()
  if (typeof v === 'string') return full ? v : clip(v)
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? String(v) : v.toISOString()
  if (v instanceof Uint8Array) {
    const shown = full ? v : v.subarray(0, 48)
    return `\\x${Buffer.from(shown).toString('hex')}${shown.length < v.length ? '…' : ''}`
  }
  return full ? JSON.stringify(v) : clip(JSON.stringify(v))
}

function clip(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text
}

export function clampLimit(limit: number | undefined): number {
  return Math.max(1, Math.min(MAX_LIMIT, Math.floor(limit ?? DEFAULT_LIMIT)))
}

export function clampOffset(offset: number | undefined): number {
  return Math.max(0, Math.floor(offset ?? 0))
}

export function stripSemicolons(sql: string): string {
  return sql.trim().replace(/;+\s*$/, '')
}

/** A statement whose rows can be paged by wrapping it, as export does. */
export function isSelect(sql: string): boolean {
  return /^\s*(select|with|values|table)\b/i.test(sql)
}

export function requireSelect(sql: string): string {
  const inner = stripSemicolons(sql)
  if (!isSelect(inner)) throw new Error('Only a SELECT (or WITH … SELECT) can be exported.')
  return inner
}

export function readOnlyHint(error: unknown): unknown {
  if (error instanceof Error && /read-only transaction|readonly database|READ ONLY transaction|read only mode/i.test(error.message)) {
    error.message += ' (turn on "Allow writes" to run it)'
  }
  return error
}

export function addColumn(map: ColumnMap, schema: string, defaultSchema: string, table: string, column: string): void {
  const key = schema === defaultSchema ? table : `${schema}.${table}`
  ;(map[key] ??= []).push(column)
}

/** The grid's answer for rows a driver fetched, `limit` of them shown. */
export function resultOf(
  columns: string[],
  rows: unknown[][],
  limit: number,
  started: number,
  opts: { full?: boolean; command?: string; rowCount?: number }
): QueryResult {
  return {
    columns,
    rows: rows.slice(0, limit).map((r) => r.map((v) => toCell(v, opts.full))),
    rowCount: opts.rowCount ?? Math.min(rows.length, limit),
    truncated: rows.length > limit,
    ms: Date.now() - started,
    command: opts.command ?? 'SELECT'
  }
}

// ---- Staged edits ------------------------------------------------------------------------------

export type Statement = { text: string; params: Cell[]; /** Rows it must touch: 1 for a keyed update or delete. */ expect?: number }

/**
 * Statements for staged edits. `placeholder` writes the n-th parameter (`$1`, `?`, `@p1`) or,
 * for Copy as SQL, the value itself as a literal.
 */
export function editStatements(
  edits: RowEdit[],
  target: string,
  quote: (name: string) => string,
  placeholder: (n: number, value: Cell) => string,
  defaultValues = 'DEFAULT VALUES'
): Statement[] {
  return edits.map((e) => {
    const params: Cell[] = []
    const p = (v: Cell) => {
      params.push(v)
      return placeholder(params.length, v)
    }
    const where = (key: Record<string, Cell>) =>
      Object.entries(key)
        .map(([c, v]) => (v === null ? `${quote(c)} IS NULL` : `${quote(c)} = ${p(v)}`))
        .join(' AND ')
    if (e.op === 'update') {
      const set = Object.entries(e.set).map(([c, v]) => `${quote(c)} = ${p(v)}`)
      return { text: `UPDATE ${target} SET ${set.join(', ')} WHERE ${where(e.key)}`, params, expect: 1 }
    }
    if (e.op === 'delete') return { text: `DELETE FROM ${target} WHERE ${where(e.key)}`, params, expect: 1 }
    const cols = Object.keys(e.values)
    if (!cols.length) return { text: `INSERT INTO ${target} ${defaultValues}`, params }
    return { text: `INSERT INTO ${target} (${cols.map(quote).join(', ')}) VALUES (${cols.map((c) => p(e.values[c])).join(', ')})`, params }
  })
}

/** A value written into SQL text, for Copy as SQL. */
export function sqlLiteral(v: Cell, opts: { booleans?: 'words' | 'digits'; nPrefix?: boolean } = {}): string {
  if (v === null) return 'NULL'
  if (typeof v === 'number') return String(v)
  if (typeof v === 'boolean') return opts.booleans === 'digits' ? (v ? '1' : '0') : v ? 'TRUE' : 'FALSE'
  return `${opts.nPrefix ? 'N' : ''}'${v.replace(/'/g, "''")}'`
}

/** Says which staged edit no longer matched one row, so the transaction rolls back with a reason. */
export function checkTouched(s: Statement, touched: number, index: number): void {
  if (s.expect !== undefined && touched !== s.expect) {
    throw new Error(
      `Change ${index + 1} touched ${touched} rows instead of 1 (${s.text.split(' WHERE ')[0]}…): the row changed or is gone. Nothing was applied.`
    )
  }
}
