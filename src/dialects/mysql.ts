// MySQL and MariaDB through the bundled `mysql2`. Reads stream and stop at the row limit, since
// MySQL has no client cursor like Postgres's; read-only runs use START TRANSACTION READ ONLY.
import { readFileSync } from 'node:fs'
import type { QueryResult, TableStructure, Target } from '../types'
import {
  addColumn,
  checkTouched,
  ddlFailure,
  editStatements,
  sqlLiteral,
  clampLimit,
  clampOffset,
  CONNECT_TIMEOUT_MS,
  readOnlyHint,
  requireSelect,
  resultOf,
  STATEMENT_TIMEOUT_MS,
  stripSemicolons,
  type ColumnMap,
  type Dialect,
  type RunOptions
} from './common'

type Mysql = typeof import('mysql2')
type Conn = ReturnType<Mysql['createConnection']>
let driver: Promise<Mysql> | null = null
const load = () => (driver ??= import('../../vendor/mysql.mjs').then((m) => m.mysql))

export const quote = (name: string) => `\`${name.replace(/`/g, '``')}\``
const SYSTEM = `('mysql', 'information_schema', 'performance_schema', 'sys')`

function options(t: Target): Record<string, unknown> {
  const base = {
    connectTimeout: CONNECT_TIMEOUT_MS,
    // Keep dates, DECIMAL and BIGINT as the server wrote them, not shifted or rounded.
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    multipleStatements: false
  }
  const ssl = t.ssl ? { ssl: { rejectUnauthorized: t.ssl.rejectUnauthorized, ...(t.ssl.ca ? { ca: readFileSync(t.ssl.ca, 'utf8') } : {}) } } : {}
  if (t.url) return { ...base, ...ssl, uri: t.url.replace(/^mariadb:/i, 'mysql:') }
  return { ...base, ...ssl, host: t.host, port: t.port, user: t.user, password: t.password, database: t.database || undefined }
}

async function connect(t: Target): Promise<Conn> {
  const mysql = await load()
  const conn = mysql.createConnection(options(t) as never)
  // A connection that dies emits 'error' with nobody listening, which would end the worker;
  // the query that was running reports it instead.
  conn.on('error', () => {})
  await new Promise<void>((resolve, reject) => conn.connect((err) => (err ? reject(err) : resolve())))
  return conn
}

async function withConn<T>(t: Target, fn: (conn: Conn) => Promise<T>): Promise<T> {
  const conn = await connect(t)
  try {
    return await fn(conn)
  } finally {
    close(conn)
  }
}

/** Says goodbye to the server; destroys the socket if that fails. */
function close(conn: Conn): void {
  try {
    conn.end(() => {})
  } catch {
    conn.destroy()
  }
}

function exec(conn: Conn, sql: string, params: unknown[] = []): Promise<unknown[][]> {
  return new Promise((resolve, reject) =>
    conn.query({ sql, values: params, rowsAsArray: true, timeout: STATEMENT_TIMEOUT_MS }, (err, rows) => (err ? reject(err) : resolve(rows as unknown[][])))
  )
}

/** Runs an INSERT, UPDATE or DELETE and answers how many rows it matched. */
function execDml(conn: Conn, sql: string, params: unknown[]): Promise<number> {
  return new Promise((resolve, reject) =>
    conn.query({ sql, values: params, timeout: STATEMENT_TIMEOUT_MS }, (err, res) =>
      err ? reject(err) : resolve((res as { affectedRows?: number }).affectedRows ?? 0)
    )
  )
}

type Read = { columns: string[]; rows: unknown[][]; affected?: number; aborted: boolean }

/** Streams rows and stops after `limit + 1`; the caller destroys an aborted connection. */
function readLimited(conn: Conn, sql: string, limit: number, params: unknown[] = []): Promise<Read> {
  return new Promise((resolve, reject) => {
    const rows: unknown[][] = []
    let columns: string[] = []
    let affected: number | undefined
    let settled = false
    const query = conn.query({ sql, values: params, rowsAsArray: true, timeout: STATEMENT_TIMEOUT_MS })
    query.on('error', (err) => {
      if (!settled) {
        settled = true
        reject(err)
      }
    })
    // Statements without rows (CREATE, INSERT …) emit fields with nothing in it.
    query.on('fields', (fields) => (columns = ((fields as unknown as { name: string }[] | undefined) ?? []).map((f) => f.name)))
    query.on('result', (row) => {
      if (settled) return
      if (Array.isArray(row)) {
        rows.push(row)
        if (rows.length > limit) {
          settled = true
          conn.pause()
          resolve({ columns, rows, aborted: true })
        }
      } else affected = (row as { affectedRows?: number }).affectedRows
    })
    query.on('end', () => {
      if (!settled) {
        settled = true
        resolve({ columns, rows, affected, aborted: false })
      }
    })
  })
}

async function run(t: Target, sql: string, opts: RunOptions, params: unknown[] = []): Promise<QueryResult> {
  const limit = clampLimit(opts.limit)
  const text = stripSemicolons(sql)
  const started = Date.now()
  const conn = await connect(t)
  let aborted = false
  try {
    await exec(conn, opts.allowWrite ? 'START TRANSACTION' : 'START TRANSACTION READ ONLY')
    const read = await readLimited(conn, text, limit, params)
    aborted = read.aborted
    // An aborted read leaves rows on the wire; dropping the connection rolls its transaction back.
    if (!aborted) await exec(conn, opts.allowWrite ? 'COMMIT' : 'ROLLBACK')
    if (read.affected !== undefined && !read.columns.length) {
      return resultOf([], [], limit, started, { command: text.split(/\s+/)[0].toUpperCase(), rowCount: read.affected })
    }
    return resultOf(read.columns, read.rows, limit, started, opts)
  } catch (error) {
    await exec(conn, 'ROLLBACK').catch(() => {})
    throw readOnlyHint(error)
  } finally {
    if (aborted) conn.destroy()
    else close(conn)
  }
}

/** The connection's database, which plays Postgres's `public`. */
async function current(conn: Conn): Promise<string | null> {
  const [[db]] = await exec(conn, 'SELECT DATABASE()')
  return (db as string | null) ?? null
}

export const mysql: Dialect = {
  run: (t, sql, opts) => run(t, sql, opts),

  tables: (t) =>
    withConn(t, async (conn) => {
      const db = await current(conn)
      const rows = await exec(
        conn,
        `SELECT table_schema, table_name, table_type FROM information_schema.tables
          WHERE ${db ? 'table_schema = ?' : `table_schema NOT IN ${SYSTEM}`} ORDER BY table_schema, table_name`,
        db ? [db] : []
      )
      return rows.map(([schema, name, type]) => ({ schema: String(schema), name: String(name), kind: type === 'VIEW' ? 'view' : 'table' }))
    }),

  columns: (t) =>
    withConn(t, async (conn) => {
      const db = await current(conn)
      const rows = await exec(
        conn,
        `SELECT table_schema, table_name, column_name FROM information_schema.columns
          WHERE ${db ? 'table_schema = ?' : `table_schema NOT IN ${SYSTEM}`} ORDER BY table_schema, table_name, ordinal_position`,
        db ? [db] : []
      )
      const map: ColumnMap = {}
      for (const [s, table, c] of rows) addColumn(map, String(s), db ?? '', String(table), String(c))
      return map
    }),

  preview: (t, schema, table, opts) => {
    const n = clampLimit(opts.limit)
    const condition = opts.where ? stripSemicolons(opts.where) : ''
    const where = condition ? ` WHERE (${condition})` : ''
    const order = opts.orderBy ? ` ORDER BY ${quote(opts.orderBy.column)} ${opts.orderBy.desc ? 'DESC' : 'ASC'}` : ''
    return run(t, `SELECT * FROM ${quote(schema)}.${quote(table)}${where}${order} LIMIT ${n + 1} OFFSET ${clampOffset(opts.offset)}`, { limit: n, full: opts.full })
  },

  queryPage: (t, sql, limit, offset) => {
    const n = clampLimit(limit)
    return run(t, `SELECT * FROM (${requireSelect(sql)}) AS tidekeeper_export LIMIT ${n + 1} OFFSET ${clampOffset(offset)}`, { limit: n, full: true })
  },

  structure: (t, schema, table) => withConn(t, (conn) => structure(conn, schema, table)),

  insert: (t, schema, table, columns, rows) =>
    withConn(t, async (conn) => {
      await exec(conn, 'START TRANSACTION')
      try {
        const per = Math.max(1, Math.floor(60_000 / columns.length))
        for (let i = 0; i < rows.length; i += per) {
          const batch = rows.slice(i, i + per)
          const values = batch.map(() => `(${columns.map(() => '?').join(', ')})`).join(', ')
          await exec(conn, `INSERT INTO ${quote(schema)}.${quote(table)} (${columns.map(quote).join(', ')}) VALUES ${values}`, batch.flat())
        }
        await exec(conn, 'COMMIT')
        return { inserted: rows.length }
      } catch (error) {
        await exec(conn, 'ROLLBACK').catch(() => {})
        throw error
      }
    }),

  apply: async (t, schema, table, edits, dryRun) => {
    const target = `${quote(schema)}.${quote(table)}`
    if (dryRun) {
      const sql = editStatements(edits, target, quote, (_, v) => sqlLiteral(v), '() VALUES ()').map((s) => `${s.text};`).join('\n')
      return { affected: 0, sql }
    }
    const statements = editStatements(edits, target, quote, () => '?', '() VALUES ()')
    return withConn(t, async (conn) => {
      await exec(conn, 'START TRANSACTION')
      try {
        let affected = 0
        for (const [i, s] of statements.entries()) {
          const touched = await execDml(conn, s.text, s.params)
          checkTouched(s, touched, i)
          affected += touched
        }
        await exec(conn, 'COMMIT')
        return { affected, sql: '' }
      } catch (error) {
        await exec(conn, 'ROLLBACK').catch(() => {})
        throw error
      }
    })
  },

  // MySQL commits each DDL statement on its own, so a failure leaves the earlier ones applied.
  ddl: (t, statements) =>
    withConn(t, async (conn) => {
      let ran = 0
      try {
        for (const s of statements) {
          await exec(conn, s)
          ran++
        }
        return { ran }
      } catch (error) {
        throw ddlFailure(error, ran, statements.length, false)
      }
    }),

  version: (t) =>
    withConn(t, async (conn) => {
      const [[v]] = await exec(conn, 'SELECT VERSION()')
      const text = String(v)
      return /mariadb/i.test(text) ? `MariaDB ${text.split('-')[0]}` : `MySQL ${text}`
    })
}

async function structure(conn: Conn, schema: string, table: string): Promise<TableStructure> {
  const columns = await exec(
    conn,
    `SELECT column_name, column_type, is_nullable, column_default, column_key FROM information_schema.columns
      WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position`,
    [schema, table]
  )
  const indexes = await exec(
    conn,
    `SELECT index_name, MIN(non_unique), GROUP_CONCAT(column_name ORDER BY seq_in_index SEPARATOR ', ')
       FROM information_schema.statistics WHERE table_schema = ? AND table_name = ?
      GROUP BY index_name ORDER BY index_name = 'PRIMARY' DESC, index_name`,
    [schema, table]
  )
  const fks = await exec(
    conn,
    `SELECT constraint_name, GROUP_CONCAT(column_name ORDER BY ordinal_position SEPARATOR ', '), referenced_table_schema, referenced_table_name,
            GROUP_CONCAT(referenced_column_name ORDER BY ordinal_position SEPARATOR ', ')
       FROM information_schema.key_column_usage
      WHERE table_schema = ? AND table_name = ? AND referenced_table_name IS NOT NULL
      GROUP BY constraint_name, referenced_table_schema, referenced_table_name ORDER BY constraint_name`,
    [schema, table]
  )
  const [[, ddl]] = await exec(conn, `SHOW CREATE TABLE ${quote(schema)}.${quote(table)}`)
  return {
    columns: columns.map(([name, type, nullable, dflt, key]) => ({
      name: String(name),
      type: String(type),
      nullable: nullable === 'YES',
      // MariaDB reports "no default" as the text NULL.
      default: dflt === null || dflt === 'NULL' ? null : String(dflt),
      pk: key === 'PRI'
    })),
    indexes: indexes.map(([name, nonUnique, cols]) => ({ name: String(name), unique: Number(nonUnique) === 0, definition: `(${cols})` })),
    foreignKeys: fks.map(([name, cols, refSchema, refTable, refCols]) => ({
      name: String(name),
      definition: `FOREIGN KEY (${cols}) REFERENCES ${refTable}(${refCols})`,
      columns: String(cols).split(', '),
      refSchema: String(refSchema),
      refTable: String(refTable),
      refColumns: String(refCols).split(', ')
    })),
    ddl: `${ddl};`
  }
}
