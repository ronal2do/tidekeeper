// Runs statements against Postgres (the bundled `pg`) and SQLite (Node's built-in `node:sqlite`).
// Every call opens its own connection and closes it: the worker can stop between requests.
import { readFileSync } from 'node:fs'
import { pg } from '../vendor/drivers.mjs'
import { sqlitePath } from './discover'
import type { Cell, QueryResult, TableRef, Target } from './types'

export const DEFAULT_LIMIT = 200
const MAX_LIMIT = 1000
const MAX_TEXT = 400
const STATEMENT_TIMEOUT_MS = 60_000

/** `full` keeps long text and binary whole, for export and the row detail; the grid clips them. */
export type RunOptions = { limit?: number; allowWrite?: boolean; full?: boolean }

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

function clampLimit(limit: number | undefined): number {
  return Math.max(1, Math.min(MAX_LIMIT, Math.floor(limit ?? DEFAULT_LIMIT)))
}

function stripSemicolons(sql: string): string {
  return sql.trim().replace(/;+\s*$/, '')
}

export function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`
}

// ---- Postgres --------------------------------------------------------------------------------

// `date` and `timestamp` (no zone) carry no instant: pg would read them as local midnight and
// toCell would shift them to UTC, so a 2026-09-27 date showed as 2026-09-26T22:00Z. Keep their text.
const PG_DATE = 1082
const PG_TIMESTAMP = 1114
const pgTypes = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
    oid === PG_DATE || oid === PG_TIMESTAMP ? (value: string) => value : pg.types.getTypeParser(oid, format)) as typeof pg.types.getTypeParser
}

/**
 * pg already treats sslmode prefer/require/verify-ca as verify-full and warns that v9 will
 * weaken them to libpq's meaning. Say verify-full outright: same check today, no warning, and
 * no silent downgrade later.
 */
export function strictSsl(url: string): string {
  return url.replace(/([?&]sslmode=)(prefer|require|verify-ca)(?=&|$)/i, '$1verify-full')
}

/** Client options for a URL, or for host and port with the connection's own SSL choices. */
export function pgOptions(t: Target): Record<string, unknown> {
  if (t.url) return { connectionString: strictSsl(t.url) }
  return {
    host: t.host,
    port: t.port,
    user: t.user,
    password: t.password,
    database: t.database,
    ssl: t.ssl
      ? { rejectUnauthorized: t.ssl.rejectUnauthorized, ...(t.ssl.ca ? { ca: readFileSync(t.ssl.ca, 'utf8') } : {}) }
      : false
  }
}

export async function withPg<T>(t: Target, fn: (client: InstanceType<typeof pg.Client>) => Promise<T>): Promise<T> {
  const client = new pg.Client({ ...pgOptions(t), connectionTimeoutMillis: 8000, types: pgTypes })
  await client.connect()
  try {
    return await fn(client)
  } finally {
    await client.end().catch(() => {})
  }
}

async function pgRun(t: Target, sql: string, opts: RunOptions): Promise<QueryResult> {
  const limit = clampLimit(opts.limit)
  const text = stripSemicolons(sql)
  // A cursor fetches only `limit` rows of a big read. DECLARE refuses data-modifying CTEs, so a
  // WITH runs plainly once writes are allowed.
  const cursorable = /^\s*(select|values|table)\b/i.test(text) || (!opts.allowWrite && /^\s*with\b/i.test(text))
  const started = Date.now()
  return withPg(t, async (client) => {
    await client.query(opts.allowWrite ? 'BEGIN' : 'BEGIN READ ONLY')
    try {
      await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`)
      let fields: { name: string }[]
      let rows: unknown[][]
      let rowCount: number
      let command: string
      if (cursorable) {
        await client.query(`DECLARE tidekeeper_cursor NO SCROLL CURSOR FOR ${text}`)
        const res = await client.query({ text: `FETCH ${limit + 1} FROM tidekeeper_cursor`, rowMode: 'array' })
        fields = res.fields
        rows = res.rows
        rowCount = Math.min(res.rows.length, limit)
        command = 'SELECT'
      } else {
        const raw = await client.query({ text, rowMode: 'array' })
        // Several statements answer with one result each; show the last.
        const res = Array.isArray(raw) ? raw[raw.length - 1] : raw
        fields = res.fields ?? []
        rows = res.rows ?? []
        rowCount = res.rowCount ?? rows.length
        command = res.command ?? ''
      }
      await client.query(opts.allowWrite ? 'COMMIT' : 'ROLLBACK')
      return {
        columns: fields.map((f) => f.name),
        rows: rows.slice(0, limit).map((r) => r.map((v) => toCell(v, opts.full))),
        rowCount,
        truncated: rows.length > limit,
        ms: Date.now() - started,
        command
      }
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw readOnlyHint(error)
    }
  })
}

function readOnlyHint(error: unknown): unknown {
  if (error instanceof Error && /read-only transaction|readonly database/i.test(error.message)) {
    error.message += ' (turn on "Allow writes" to run it)'
  }
  return error
}

async function pgTables(t: Target): Promise<TableRef[]> {
  return withPg(t, async (client) => {
    const res = await client.query<{ schema: string; name: string; type: string }>(
      `SELECT table_schema AS schema, table_name AS name, table_type AS type
         FROM information_schema.tables
        WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
        ORDER BY table_schema = 'public' DESC, table_schema, table_name`
    )
    return res.rows.map((r) => ({ schema: r.schema, name: r.name, kind: r.type === 'VIEW' ? 'view' : 'table' }))
  })
}

/** Column names per table, keyed `table` in the default schema and `schema.table` elsewhere. */
export type ColumnMap = Record<string, string[]>

function addColumn(map: ColumnMap, schema: string, defaultSchema: string, table: string, column: string): void {
  const key = schema === defaultSchema ? table : `${schema}.${table}`
  ;(map[key] ??= []).push(column)
}

async function pgColumns(t: Target): Promise<ColumnMap> {
  return withPg(t, async (client) => {
    const res = await client.query<{ s: string; t: string; c: string }>(
      `SELECT table_schema AS s, table_name AS t, column_name AS c
         FROM information_schema.columns
        WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
        ORDER BY table_schema, table_name, ordinal_position`
    )
    const map: ColumnMap = {}
    for (const r of res.rows) addColumn(map, r.s, 'public', r.t, r.c)
    return map
  })
}

// ---- SQLite ----------------------------------------------------------------------------------

type SqliteStatement = {
  all(...params: unknown[]): unknown[]
  iterate?(...params: unknown[]): Iterable<unknown>
  run(...params: unknown[]): { changes: number | bigint }
  columns?(): { name: string }[]
  setReturnArrays?(enabled: boolean): void
}
type SqliteDb = { prepare(sql: string): SqliteStatement; close(): void }

export async function openSqlite(t: Target, readOnly: boolean): Promise<SqliteDb> {
  let mod: { DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => SqliteDb }
  try {
    mod = (await import('node:sqlite')) as never
  } catch {
    throw new Error('This Orca runs a Node without node:sqlite, so SQLite files cannot be opened yet.')
  }
  return new mod.DatabaseSync(t.file ?? sqlitePath(t.url ?? '', process.cwd()), { readOnly })
}

async function sqliteRun(t: Target, sql: string, opts: RunOptions, params: unknown[] = []): Promise<QueryResult> {
  const limit = clampLimit(opts.limit)
  const started = Date.now()
  const db = await openSqlite(t, !opts.allowWrite)
  try {
    const stmt = db.prepare(stripSemicolons(sql))
    const declared = stmt.columns?.()
    const reads = declared ? declared.length > 0 : /^\s*(select|with|pragma|values|explain)\b/i.test(sql)
    if (!reads) {
      const info = stmt.run(...params)
      return { columns: [], rows: [], rowCount: Number(info.changes), truncated: false, ms: Date.now() - started, command: 'OK' }
    }
    stmt.setReturnArrays?.(true)
    const fetched: unknown[] = []
    const source = stmt.iterate ? stmt.iterate(...params) : stmt.all(...params)
    for (const row of source) {
      fetched.push(row)
      if (fetched.length > limit) break
    }
    let columns = declared?.map((c) => c.name) ?? []
    const rows = fetched.slice(0, limit).map((row) => {
      if (Array.isArray(row)) return row.map((v) => toCell(v, opts.full))
      const obj = row as Record<string, unknown>
      if (!columns.length) columns = Object.keys(obj)
      return columns.map((c) => toCell(obj[c], opts.full))
    })
    return {
      columns,
      rows,
      rowCount: rows.length,
      truncated: fetched.length > limit,
      ms: Date.now() - started,
      command: 'SELECT'
    }
  } catch (error) {
    throw readOnlyHint(error)
  } finally {
    db.close()
  }
}

async function sqliteTables(t: Target): Promise<TableRef[]> {
  const res = await sqliteRun(
    t,
    `SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name`,
    { limit: MAX_LIMIT }
  )
  return res.rows.map(([name, type]) => ({ schema: 'main', name: String(name), kind: type === 'view' ? 'view' : 'table' }))
}

async function sqliteColumns(t: Target): Promise<ColumnMap> {
  const res = await sqliteRun(
    t,
    `SELECT m.name, p.name FROM sqlite_master m JOIN pragma_table_info(m.name) p
      WHERE m.type IN ('table', 'view') AND m.name NOT LIKE 'sqlite_%' ORDER BY m.name, p.cid`,
    { limit: MAX_LIMIT }
  )
  const map: ColumnMap = {}
  for (const [t, c] of res.rows) addColumn(map, 'main', 'main', String(t), String(c))
  return map
}

// ---- Dispatch --------------------------------------------------------------------------------

function unsupported(t: Target): never {
  throw new Error(`Tidekeeper cannot open ${t.kind} databases yet.`)
}

export function runQuery(t: Target, sql: string, opts: RunOptions): Promise<QueryResult> {
  const kind = t.kind
  if (kind === 'postgres') return pgRun(t, sql, opts)
  if (kind === 'sqlite') return sqliteRun(t, sql, opts)
  return unsupported(t)
}

export function listTables(t: Target): Promise<TableRef[]> {
  const kind = t.kind
  if (kind === 'postgres') return pgTables(t)
  if (kind === 'sqlite') return sqliteTables(t)
  return unsupported(t)
}

export function listColumns(t: Target): Promise<ColumnMap> {
  const kind = t.kind
  if (kind === 'postgres') return pgColumns(t)
  if (kind === 'sqlite') return sqliteColumns(t)
  return unsupported(t)
}

export type PreviewOptions = {
  limit?: number
  offset?: number
  /** A WHERE condition the person typed; it runs in the same read-only transaction as any read. */
  where?: string
  orderBy?: { column: string; desc?: boolean }
  full?: boolean
}

/** A page of a table, optionally filtered and sorted. */
export function previewTable(t: Target, schema: string, table: string, opts: PreviewOptions = {}): Promise<QueryResult> {
  const n = clampLimit(opts.limit)
  const skip = Math.max(0, Math.floor(opts.offset ?? 0))
  const condition = opts.where ? stripSemicolons(opts.where) : ''
  const where = condition ? ` WHERE (${condition})` : ''
  const order = opts.orderBy ? ` ORDER BY ${quoteIdent(opts.orderBy.column)} ${opts.orderBy.desc ? 'DESC' : 'ASC'}` : ''
  const run = { limit: n, full: opts.full }
  if (t.kind === 'postgres') {
    return pgRun(t, `SELECT * FROM ${quoteIdent(schema)}.${quoteIdent(table)}${where}${order} OFFSET ${skip}`, run)
  }
  if (t.kind === 'sqlite') {
    return sqliteRun(t, `SELECT * FROM ${quoteIdent(table)}${where}${order} LIMIT ? OFFSET ?`, run, [n + 1, skip])
  }
  return unsupported(t)
}

/** A page of a SELECT's rows, whole values, for exporting a query's result. */
export function queryPage(t: Target, sql: string, limit: number, offset: number): Promise<QueryResult> {
  const inner = stripSemicolons(sql)
  if (!/^\s*(select|with|values|table)\b/i.test(inner)) throw new Error('Only a SELECT (or WITH … SELECT) can be exported.')
  const n = clampLimit(limit)
  const skip = Math.max(0, Math.floor(offset))
  return runQuery(t, `SELECT * FROM (${inner}) AS tidekeeper_export LIMIT ${n + 1} OFFSET ${skip}`, { limit: n, full: true })
}

export async function testConnection(t: Target): Promise<string> {
  const kind = t.kind
  const sql = kind === 'postgres' ? 'SELECT version()' : 'SELECT sqlite_version()'
  const res = await runQuery(t, sql, { limit: 1 })
  const version = String(res.rows[0]?.[0] ?? '')
  return kind === 'sqlite' ? `SQLite ${version}` : version.split(' on ')[0]
}
