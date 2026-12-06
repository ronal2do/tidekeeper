// SQL Server (and Azure SQL) through the bundled `mssql`. SQL Server has no read-only
// transactions, so without "Allow writes" Tidekeeper runs only SELECT and WITH, inside a
// transaction it always rolls back, and refuses one that changed rows.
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
  isSelect,
  requireSelect,
  resultOf,
  STATEMENT_TIMEOUT_MS,
  stripSemicolons,
  type ColumnMap,
  type Dialect,
  type RunOptions
} from './common'

type Mssql = typeof import('mssql')
type Pool = InstanceType<Mssql['ConnectionPool']>
type Tx = InstanceType<Mssql['Transaction']>
let driver: Promise<Mssql> | null = null
const load = () => (driver ??= import('../../vendor/mssql.mjs').then((m) => m.mssql))

export const quote = (name: string) => `[${name.replace(/]/g, ']]')}]`

/**
 * Host-and-port fields from a SQL Server URL: `sqlserver://host:port;database=db;user=u;password=p;encrypt=true`
 * (Prisma's form) or `mssql://user:pass@host:port/db?encrypt=true`.
 */
export function parseSqlServerUrl(url: string): Pick<Target, 'host' | 'port' | 'user' | 'password' | 'database'> & { encrypt?: boolean; trust?: boolean } {
  if (/^mssql:/i.test(url)) {
    const u = new URL(url)
    const flag = (k: string) => (u.searchParams.has(k) ? /^(true|yes|1)$/i.test(u.searchParams.get(k) ?? '') : undefined)
    return {
      host: u.hostname,
      port: Number(u.port || 1433),
      user: decodeURIComponent(u.username),
      password: decodeURIComponent(u.password),
      database: decodeURIComponent(u.pathname.replace(/^\//, '')),
      encrypt: flag('encrypt'),
      trust: flag('trustServerCertificate')
    }
  }
  const [hostPart, ...pairs] = splitOutsideBraces(url.replace(/^sqlserver:\/\//i, ''))
  const kv = Object.fromEntries(
    pairs
      .filter(Boolean)
      .map((p) => {
        const i = p.indexOf('=')
        return [p.slice(0, i).trim().toLowerCase(), p.slice(i + 1).trim().replace(/^\{(.*)\}$/, '$1')]
      })
  )
  const [host, port] = hostPart.split(':')
  const bool = (v?: string) => (v === undefined ? undefined : /^(true|yes|1)$/i.test(v))
  return {
    host: host.split('\\')[0],
    port: Number(port || 1433),
    user: kv.user ?? kv.username ?? kv['user id'] ?? '',
    password: kv.password ?? kv.pwd ?? '',
    database: kv.database ?? kv['initial catalog'] ?? '',
    encrypt: bool(kv.encrypt),
    trust: bool(kv.trustservercertificate)
  }
}

/** Splits on `;` except inside `{…}`, which quotes values holding `;` (`password={a;b}`). */
function splitOutsideBraces(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}') depth = Math.max(0, depth - 1)
    else if (text[i] === ';' && depth === 0) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
  }
  parts.push(text.slice(start))
  return parts
}

function config(t: Target): Record<string, unknown> {
  const parsed = t.url ? parseSqlServerUrl(t.url) : null
  const host = parsed ?? t
  const encrypt = parsed?.encrypt ?? Boolean(t.ssl)
  const trust = parsed?.trust ?? (t.ssl ? !t.ssl.rejectUnauthorized : true)
  return {
    server: host.host,
    port: host.port,
    user: host.user,
    password: host.password,
    database: host.database || undefined,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    requestTimeout: STATEMENT_TIMEOUT_MS,
    pool: { max: 1, min: 0 },
    options: {
      encrypt,
      trustServerCertificate: trust,
      ...(t.servername ? { serverName: t.servername } : {}),
      ...(t.ssl?.ca ? { cryptoCredentialsDetails: { ca: readFileSync(t.ssl.ca, 'utf8') } } : {})
    }
  }
}

async function withPool<T>(t: Target, fn: (pool: Pool, sql: Mssql) => Promise<T>): Promise<T> {
  const sql = await load()
  const pool = new sql.ConnectionPool(config(t) as never)
  await pool.connect()
  try {
    return await fn(pool, sql)
  } finally {
    await pool.close().catch(() => {})
  }
}

/** Rows of a small catalog query, as arrays. */
async function rowsOf(pool: Pool, text: string, params: Record<string, unknown> = {}): Promise<unknown[][]> {
  const request = pool.request()
  for (const [k, v] of Object.entries(params)) request.input(k, v)
  ;(request as unknown as { arrayRowMode: boolean }).arrayRowMode = true
  const res = await request.query(text)
  return (res.recordset ?? []) as unknown as unknown[][]
}

type Streamed = { columns: string[]; rows: unknown[][]; affected: number; truncated: boolean }

/** Streams the last result set, skipping `skip` rows and stopping after `limit + 1`. */
function stream(tx: Tx, text: string, limit: number, skip = 0): Promise<Streamed> {
  return new Promise((resolve, reject) => {
    const request = tx.request() as unknown as {
      stream: boolean
      arrayRowMode: boolean
      query(text: string): void
      cancel(): void
      on(event: string, fn: (arg: never) => void): void
    }
    request.stream = true
    request.arrayRowMode = true
    let columns: string[] = []
    let rows: unknown[][] = []
    let seen = 0
    let affected = 0
    let settled = false
    const done = (value: Streamed) => {
      if (!settled) {
        settled = true
        resolve(value)
      }
    }
    request.on('recordset', (cols: unknown) => {
      columns = Array.isArray(cols) ? cols.map((c: { name: string }) => c.name) : Object.keys(cols as object)
      rows = []
      seen = 0
    })
    request.on('row', (row: unknown[]) => {
      if (settled || seen++ < skip) return
      rows.push(row)
      if (rows.length > limit) {
        request.cancel()
        done({ columns, rows, affected, truncated: true })
      }
    })
    request.on('rowsaffected', (n: number) => (affected += n))
    request.on('error', (err: Error & { code?: string }) => {
      if (settled || err.code === 'ECANCEL') return
      settled = true
      reject(err)
    })
    request.on('done', () => done({ columns, rows, affected, truncated: false }))
    request.query(text)
  })
}

async function run(t: Target, text: string, opts: RunOptions, skip = 0): Promise<QueryResult> {
  const limit = clampLimit(opts.limit)
  const statement = stripSemicolons(text)
  if (!opts.allowWrite && !isSelect(statement)) {
    throw new Error('SQL Server has no read-only transactions, so only SELECT and WITH run without "Allow writes" (turn it on to run this).')
  }
  const started = Date.now()
  return withPool(t, async (pool, sql) => {
    const tx = new sql.Transaction(pool)
    await tx.begin()
    try {
      const out = await stream(tx, statement, limit, skip)
      if (!opts.allowWrite) {
        await tx.rollback()
        if (out.affected > 0) throw new Error(`That statement changed ${out.affected} rows, so it was rolled back (turn on "Allow writes" to run it).`)
      } else await tx.commit()
      if (!out.columns.length) return resultOf([], [], limit, started, { command: statement.split(/\s+/)[0].toUpperCase(), rowCount: out.affected })
      return resultOf(out.columns, out.rows, limit, started, opts)
    } catch (error) {
      await tx.rollback().catch(() => {})
      throw error
    }
  })
}

export const mssql: Dialect = {
  run: (t, sql, opts) => run(t, sql, opts),

  tables: (t) =>
    withPool(t, async (pool) => {
      const rows = await rowsOf(pool, `SELECT TABLE_SCHEMA, TABLE_NAME, TABLE_TYPE FROM INFORMATION_SCHEMA.TABLES ORDER BY CASE WHEN TABLE_SCHEMA = SCHEMA_NAME() THEN 0 ELSE 1 END, TABLE_SCHEMA, TABLE_NAME`)
      return rows.map(([schema, name, type]) => ({ schema: String(schema), name: String(name), kind: type === 'VIEW' ? 'view' : 'table' }))
    }),

  columns: (t) =>
    withPool(t, async (pool) => {
      const [[def]] = await rowsOf(pool, 'SELECT SCHEMA_NAME()')
      const rows = await rowsOf(pool, 'SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION')
      const map: ColumnMap = {}
      for (const [s, table, c] of rows) addColumn(map, String(s), String(def ?? 'dbo'), String(table), String(c))
      return map
    }),

  preview: (t, schema, table, opts) => {
    const n = clampLimit(opts.limit)
    const condition = opts.where ? stripSemicolons(opts.where) : ''
    const where = condition ? ` WHERE (${condition})` : ''
    // OFFSET needs an ORDER BY; (SELECT NULL) keeps the table's own order.
    const order = opts.orderBy ? `${quote(opts.orderBy.column)} ${opts.orderBy.desc ? 'DESC' : 'ASC'}` : '(SELECT NULL)'
    return run(
      t,
      `SELECT * FROM ${quote(schema)}.${quote(table)}${where} ORDER BY ${order} OFFSET ${clampOffset(opts.offset)} ROWS FETCH NEXT ${n + 1} ROWS ONLY`,
      { limit: n, full: opts.full }
    )
  },

  // A derived table cannot keep an ORDER BY in SQL Server, so pages skip rows as they stream.
  queryPage: (t, sql, limit, offset) => run(t, requireSelect(sql), { limit: clampLimit(limit), full: true }, clampOffset(offset)),

  structure: (t, schema, table) => withPool(t, (pool) => structure(pool, schema, table)),

  insert: (t, schema, table, columns, rows) =>
    withPool(t, async (pool, sql) => {
      const tx = new sql.Transaction(pool)
      await tx.begin()
      try {
        // SQL Server takes at most 1000 rows in one VALUES and 2100 parameters in one statement.
        const per = Math.max(1, Math.min(1000, Math.floor(2000 / columns.length)))
        for (let i = 0; i < rows.length; i += per) {
          const batch = rows.slice(i, i + per)
          const request = tx.request()
          const values = batch
            .map((row, r) => {
              row.forEach((v, c) => request.input(`p${r * columns.length + c}`, v))
              return `(${columns.map((_, c) => `@p${r * columns.length + c}`).join(', ')})`
            })
            .join(', ')
          await request.query(`INSERT INTO ${quote(schema)}.${quote(table)} (${columns.map(quote).join(', ')}) VALUES ${values}`)
        }
        await tx.commit()
        return { inserted: rows.length }
      } catch (error) {
        await tx.rollback().catch(() => {})
        throw error
      }
    }),

  apply: async (t, schema, table, edits, dryRun) => {
    const target = `${quote(schema)}.${quote(table)}`
    if (dryRun) {
      const sql = editStatements(edits, target, quote, (_, v) => sqlLiteral(v, { booleans: 'digits', nPrefix: true })).map((s) => `${s.text};`).join('\n')
      return { affected: 0, sql }
    }
    const statements = editStatements(edits, target, quote, (n) => `@p${n}`)
    return withPool(t, async (pool, sql) => {
      const tx = new sql.Transaction(pool)
      await tx.begin()
      try {
        let affected = 0
        for (const [i, s] of statements.entries()) {
          const request = tx.request()
          s.params.forEach((v, n) => request.input(`p${n + 1}`, v))
          const res = await request.query(s.text)
          const touched = res.rowsAffected.reduce((a, b) => a + b, 0)
          checkTouched(s, touched, i)
          affected += touched
        }
        await tx.commit()
        return { affected, sql: '' }
      } catch (error) {
        await tx.rollback().catch(() => {})
        throw error
      }
    })
  },

  ddl: (t, statements) =>
    withPool(t, async (pool, sql) => {
      const tx = new sql.Transaction(pool)
      await tx.begin()
      let ran = 0
      try {
        for (const s of statements) {
          await tx.request().query(s)
          ran++
        }
        await tx.commit()
        return { ran }
      } catch (error) {
        await tx.rollback().catch(() => {})
        throw ddlFailure(error, ran, statements.length, true)
      }
    }),

  version: (t) =>
    withPool(t, async (pool) => {
      const [[v]] = await rowsOf(pool, 'SELECT @@VERSION')
      return String(v).split('\n')[0].replace(/\s*\(.*$/, '').trim()
    })
}

async function structure(pool: Pool, schema: string, table: string): Promise<TableStructure> {
  const p = { s: schema, t: table }
  const columns = await rowsOf(
    pool,
    `SELECT c.COLUMN_NAME,
            c.DATA_TYPE + CASE
              WHEN c.CHARACTER_MAXIMUM_LENGTH = -1 THEN '(max)'
              WHEN c.CHARACTER_MAXIMUM_LENGTH IS NOT NULL THEN '(' + CAST(c.CHARACTER_MAXIMUM_LENGTH AS varchar) + ')'
              WHEN c.DATA_TYPE IN ('decimal', 'numeric') THEN '(' + CAST(c.NUMERIC_PRECISION AS varchar) + ',' + CAST(c.NUMERIC_SCALE AS varchar) + ')'
              ELSE '' END,
            c.IS_NULLABLE, c.COLUMN_DEFAULT,
            CASE WHEN EXISTS (
              SELECT 1 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc
              JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE k ON k.CONSTRAINT_NAME = tc.CONSTRAINT_NAME AND k.TABLE_SCHEMA = tc.TABLE_SCHEMA
              WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY' AND tc.TABLE_SCHEMA = c.TABLE_SCHEMA AND tc.TABLE_NAME = c.TABLE_NAME AND k.COLUMN_NAME = c.COLUMN_NAME
            ) THEN 1 ELSE 0 END
       FROM INFORMATION_SCHEMA.COLUMNS c WHERE c.TABLE_SCHEMA = @s AND c.TABLE_NAME = @t ORDER BY c.ORDINAL_POSITION`,
    p
  )
  const indexes = await rowsOf(
    pool,
    `SELECT i.name, i.is_unique, i.is_primary_key, STRING_AGG(col.name, ', ') WITHIN GROUP (ORDER BY ic.key_ordinal)
       FROM sys.indexes i
       JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0
       JOIN sys.columns col ON col.object_id = ic.object_id AND col.column_id = ic.column_id
      WHERE i.object_id = OBJECT_ID(QUOTENAME(@s) + '.' + QUOTENAME(@t)) AND i.name IS NOT NULL
      GROUP BY i.name, i.is_unique, i.is_primary_key ORDER BY i.is_primary_key DESC, i.name`,
    p
  )
  const fks = await rowsOf(
    pool,
    `SELECT fk.name, STRING_AGG(pc.name, ', '), OBJECT_SCHEMA_NAME(fk.referenced_object_id), OBJECT_NAME(fk.referenced_object_id), STRING_AGG(rc.name, ', ')
       FROM sys.foreign_keys fk
       JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
       JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
       JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
      WHERE fk.parent_object_id = OBJECT_ID(QUOTENAME(@s) + '.' + QUOTENAME(@t))
      GROUP BY fk.name, fk.referenced_object_id ORDER BY fk.name`,
    p
  )
  const cols = columns.map(([name, type, nullable, dflt, pk]) => ({
    name: String(name),
    type: String(type),
    nullable: nullable === 'YES',
    default: dflt === null ? null : String(dflt),
    pk: Number(pk) === 1
  }))
  const idx = indexes.map(([name, unique, primary, list]) => ({ name: String(name), unique: Boolean(unique), primary: Boolean(primary), list: String(list) }))
  const foreignKeys = fks.map(([name, from, refSchema, refTable, to]) => ({
    name: String(name),
    definition: `FOREIGN KEY (${from}) REFERENCES ${refSchema}.${refTable}(${to})`,
    columns: String(from).split(', '),
    refSchema: String(refSchema),
    refTable: String(refTable),
    refColumns: String(to).split(', ')
  }))
  // SQL Server has no SHOW CREATE TABLE; rebuild it from the catalog.
  const pk = idx.find((i) => i.primary)
  const ddl = [
    `CREATE TABLE ${quote(schema)}.${quote(table)} (`,
    [
      ...cols.map((c) => `  ${quote(c.name)} ${c.type}${c.nullable ? ' NULL' : ' NOT NULL'}${c.default !== null ? ` DEFAULT ${c.default}` : ''}`),
      ...(pk ? [`  CONSTRAINT ${quote(pk.name)} PRIMARY KEY (${pk.list})`] : []),
      ...foreignKeys.map((k) => `  CONSTRAINT ${quote(k.name)} ${k.definition}`)
    ].join(',\n'),
    ');',
    ...idx.filter((i) => !i.primary).map((i) => `CREATE ${i.unique ? 'UNIQUE ' : ''}INDEX ${quote(i.name)} ON ${quote(schema)}.${quote(table)} (${i.list});`)
  ].join('\n')
  return {
    columns: cols,
    indexes: idx.map((i) => ({ name: i.name, unique: i.unique, definition: `(${i.list})` })),
    foreignKeys,
    ddl
  }
}
