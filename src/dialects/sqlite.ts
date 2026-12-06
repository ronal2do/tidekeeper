// SQLite files through Node's built-in `node:sqlite`.
import { sqlitePath } from '../discover'
import type { QueryResult, Target } from '../types'
import {
  addColumn,
  clampLimit,
  clampOffset,
  MAX_LIMIT,
  readOnlyHint,
  requireSelect,
  resultOf,
  stripSemicolons,
  type ColumnMap,
  type Dialect,
  type RunOptions
} from './common'

type Statement = {
  all(...params: unknown[]): unknown[]
  iterate?(...params: unknown[]): Iterable<unknown>
  run(...params: unknown[]): { changes: number | bigint }
  columns?(): { name: string }[]
  setReturnArrays?(enabled: boolean): void
}
type Db = { prepare(sql: string): Statement; close(): void }

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`

async function open(t: Target, readOnly: boolean): Promise<Db> {
  let mod: { DatabaseSync: new (path: string, options?: { readOnly?: boolean }) => Db }
  try {
    mod = (await import('node:sqlite')) as never
  } catch {
    throw new Error('This Orca runs a Node without node:sqlite, so SQLite files cannot be opened yet.')
  }
  return new mod.DatabaseSync(t.file ?? sqlitePath(t.url ?? '', process.cwd()), { readOnly })
}

async function run(t: Target, sql: string, opts: RunOptions, params: unknown[] = []): Promise<QueryResult> {
  const limit = clampLimit(opts.limit)
  const started = Date.now()
  const db = await open(t, !opts.allowWrite)
  try {
    const stmt = db.prepare(stripSemicolons(sql))
    const declared = stmt.columns?.()
    const reads = declared ? declared.length > 0 : /^\s*(select|with|pragma|values|explain)\b/i.test(sql)
    if (!reads) {
      const info = stmt.run(...params)
      return resultOf([], [], limit, started, { command: 'OK', rowCount: Number(info.changes) })
    }
    stmt.setReturnArrays?.(true)
    const fetched: unknown[] = []
    for (const row of stmt.iterate ? stmt.iterate(...params) : stmt.all(...params)) {
      fetched.push(row)
      if (fetched.length > limit) break
    }
    let columns = declared?.map((c) => c.name) ?? []
    const rows = fetched.map((row) => {
      if (Array.isArray(row)) return row
      const obj = row as Record<string, unknown>
      if (!columns.length) columns = Object.keys(obj)
      return columns.map((c) => obj[c])
    })
    return resultOf(columns, rows, limit, started, opts)
  } catch (error) {
    throw readOnlyHint(error)
  } finally {
    db.close()
  }
}

export const sqlite: Dialect = {
  run: (t, sql, opts) => run(t, sql, opts),

  tables: async (t) => {
    const res = await run(t, `SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name`, { limit: MAX_LIMIT })
    return res.rows.map(([name, type]) => ({ schema: 'main', name: String(name), kind: type === 'view' ? 'view' : 'table' }))
  },

  columns: async (t) => {
    const res = await run(
      t,
      `SELECT m.name, p.name FROM sqlite_master m JOIN pragma_table_info(m.name) p
        WHERE m.type IN ('table', 'view') AND m.name NOT LIKE 'sqlite_%' ORDER BY m.name, p.cid`,
      { limit: MAX_LIMIT }
    )
    const map: ColumnMap = {}
    for (const [table, column] of res.rows) addColumn(map, 'main', 'main', String(table), String(column))
    return map
  },

  preview: (t, _schema, table, opts) => {
    const n = clampLimit(opts.limit)
    const condition = opts.where ? stripSemicolons(opts.where) : ''
    const where = condition ? ` WHERE (${condition})` : ''
    const order = opts.orderBy ? ` ORDER BY ${quote(opts.orderBy.column)} ${opts.orderBy.desc ? 'DESC' : 'ASC'}` : ''
    return run(t, `SELECT * FROM ${quote(table)}${where}${order} LIMIT ? OFFSET ?`, { limit: n, full: opts.full }, [n + 1, clampOffset(opts.offset)])
  },

  queryPage: (t, sql, limit, offset) => {
    const n = clampLimit(limit)
    return run(t, `SELECT * FROM (${requireSelect(sql)}) AS tidekeeper_export LIMIT ${n + 1} OFFSET ${clampOffset(offset)}`, { limit: n, full: true })
  },

  structure: async (t, _schema, table) => {
    const db = await open(t, true)
    try {
      const all = (sql: string, ...params: unknown[]) => db.prepare(sql).all(...params) as Record<string, unknown>[]
      const columns = all('SELECT name, type, "notnull" AS nn, dflt_value AS dflt, pk FROM pragma_table_info(?)', table).map((c) => ({
        name: String(c.name),
        type: String(c.type || 'ANY'),
        nullable: !c.nn,
        default: c.dflt === null ? null : String(c.dflt),
        pk: Number(c.pk) > 0
      }))
      const indexes = all('SELECT name, "unique" AS u FROM pragma_index_list(?)', table).map((i) => {
        const cols = all('SELECT name FROM pragma_index_info(?)', i.name).map((c) => String(c.name))
        return { name: String(i.name), unique: Boolean(i.u), definition: `(${cols.join(', ')})` }
      })
      const foreignKeys = all('SELECT id, "from" AS f, "table" AS t, "to" AS c FROM pragma_foreign_key_list(?)', table).map((k) => ({
        name: `fk_${k.id}`,
        definition: `FOREIGN KEY (${k.f}) REFERENCES ${k.t}(${k.c ?? ''})`
      }))
      // SQLite keeps each object's original CREATE statement.
      const ddl = all("SELECT sql FROM sqlite_master WHERE tbl_name = ? AND sql IS NOT NULL ORDER BY type = 'table' DESC, name", table)
        .map((r) => `${r.sql};`)
        .join('\n')
      return { columns, indexes, foreignKeys, ddl }
    } finally {
      db.close()
    }
  },

  insert: async (t, _schema, table, columns, rows) => {
    const db = await open(t, false)
    try {
      db.prepare('BEGIN').run()
      try {
        const insert = db.prepare(`INSERT INTO ${quote(table)} (${columns.map(quote).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
        for (const row of rows) insert.run(...row)
        db.prepare('COMMIT').run()
        return { inserted: rows.length }
      } catch (error) {
        db.prepare('ROLLBACK').run()
        throw error
      }
    } finally {
      db.close()
    }
  },

  version: async (t) => {
    const res = await run(t, 'SELECT sqlite_version()', { limit: 1 })
    return `SQLite ${res.rows[0]?.[0] ?? ''}`
  }
}
