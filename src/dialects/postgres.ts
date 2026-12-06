// Postgres, and CockroachDB, which speaks its protocol, through the bundled `pg`.
import { readFileSync } from 'node:fs'
import type { TableStructure, Target } from '../types'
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

type Pg = typeof import('pg')
type PgClient = InstanceType<Pg['Client']>
let driver: Promise<Pg> | null = null
const load = () => (driver ??= import('../../vendor/pg.mjs').then((m) => m.pg))

export const quote = (name: string) => `"${name.replace(/"/g, '""')}"`

// `date` and `timestamp` (no zone) carry no instant: pg would read them as local midnight and
// toCell would shift them to UTC, so a 2026-09-27 date showed as 2026-09-26T22:00Z. Keep their text.
const PG_DATE = 1082
const PG_TIMESTAMP = 1114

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
  if (t.url) return { connectionString: strictSsl(t.url.replace(/^cockroachdb:/i, 'postgresql:')) }
  return {
    host: t.host,
    port: t.port,
    user: t.user,
    password: t.password,
    database: t.database,
    ssl: t.ssl
      ? {
          rejectUnauthorized: t.ssl.rejectUnauthorized,
          ...(t.ssl.ca ? { ca: readFileSync(t.ssl.ca, 'utf8') } : {}),
          // Through an SSH tunnel the client dials 127.0.0.1; check the certificate against the real name.
          ...(t.servername ? { servername: t.servername } : {})
        }
      : false
  }
}

async function withPg<T>(t: Target, fn: (client: PgClient) => Promise<T>): Promise<T> {
  const pg = await load()
  const types = {
    getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
      oid === PG_DATE || oid === PG_TIMESTAMP ? (value: string) => value : pg.types.getTypeParser(oid, format)) as typeof pg.types.getTypeParser
  }
  const client = new pg.Client({ ...pgOptions(t), connectionTimeoutMillis: CONNECT_TIMEOUT_MS, types })
  await client.connect()
  try {
    return await fn(client)
  } finally {
    await client.end().catch(() => {})
  }
}

async function run(t: Target, sql: string, opts: RunOptions) {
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
      let result
      if (cursorable) {
        await client.query(`DECLARE tidekeeper_cursor NO SCROLL CURSOR FOR ${text}`)
        const res = await client.query({ text: `FETCH ${limit + 1} FROM tidekeeper_cursor`, rowMode: 'array' })
        result = resultOf(res.fields.map((f) => f.name), res.rows, limit, started, opts)
      } else {
        const raw = await client.query({ text, rowMode: 'array' })
        // Several statements answer with one result each; show the last.
        const res = Array.isArray(raw) ? raw[raw.length - 1] : raw
        const rows = res.rows ?? []
        result = resultOf((res.fields ?? []).map((f: { name: string }) => f.name), rows, limit, started, {
          ...opts,
          command: res.command ?? '',
          rowCount: res.rowCount ?? rows.length
        })
      }
      await client.query(opts.allowWrite ? 'COMMIT' : 'ROLLBACK')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw readOnlyHint(error)
    }
  })
}

const SYSTEM = `('pg_catalog', 'information_schema', 'crdb_internal', 'pg_extension')`

export const postgres: Dialect = {
  run,

  tables: (t) =>
    withPg(t, async (client) => {
      const res = await client.query<{ schema: string; name: string; type: string }>(
        `SELECT table_schema AS schema, table_name AS name, table_type AS type
           FROM information_schema.tables
          WHERE table_schema NOT IN ${SYSTEM}
          ORDER BY table_schema = 'public' DESC, table_schema, table_name`
      )
      return res.rows.map((r) => ({ schema: r.schema, name: r.name, kind: r.type === 'VIEW' ? 'view' : 'table' }))
    }),

  columns: (t) =>
    withPg(t, async (client) => {
      const res = await client.query<{ s: string; t: string; c: string }>(
        `SELECT table_schema AS s, table_name AS t, column_name AS c
           FROM information_schema.columns
          WHERE table_schema NOT IN ${SYSTEM}
          ORDER BY table_schema, table_name, ordinal_position`
      )
      const map: ColumnMap = {}
      for (const r of res.rows) addColumn(map, r.s, 'public', r.t, r.c)
      return map
    }),

  preview: (t, schema, table, opts) => {
    const condition = opts.where ? stripSemicolons(opts.where) : ''
    const where = condition ? ` WHERE (${condition})` : ''
    const order = opts.orderBy ? ` ORDER BY ${quote(opts.orderBy.column)} ${opts.orderBy.desc ? 'DESC' : 'ASC'}` : ''
    return run(t, `SELECT * FROM ${quote(schema)}.${quote(table)}${where}${order} OFFSET ${clampOffset(opts.offset)}`, {
      limit: clampLimit(opts.limit),
      full: opts.full
    })
  },

  queryPage: (t, sql, limit, offset) => {
    const n = clampLimit(limit)
    return run(t, `SELECT * FROM (${requireSelect(sql)}) AS tidekeeper_export LIMIT ${n + 1} OFFSET ${clampOffset(offset)}`, { limit: n, full: true })
  },

  structure: (t, schema, table) => withPg(t, (client) => structure(client, schema, table)),

  insert: (t, schema, table, columns, rows) =>
    withPg(t, async (client) => {
      await client.query('BEGIN')
      try {
        // Postgres takes at most 65535 parameters in one statement.
        const per = Math.max(1, Math.floor(60_000 / columns.length))
        for (let i = 0; i < rows.length; i += per) {
          const batch = rows.slice(i, i + per)
          const values = batch.map((_, r) => `(${columns.map((_, c) => `$${r * columns.length + c + 1}`).join(', ')})`).join(', ')
          await client.query(`INSERT INTO ${quote(schema)}.${quote(table)} (${columns.map(quote).join(', ')}) VALUES ${values}`, batch.flat())
        }
        await client.query('COMMIT')
        return { inserted: rows.length }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      }
    }),

  apply: (t, schema, table, edits, dryRun) => {
    const target = `${quote(schema)}.${quote(table)}`
    if (dryRun) {
      const sql = editStatements(edits, target, quote, (_, v) => sqlLiteral(v)).map((s) => `${s.text};`).join('\n')
      return Promise.resolve({ affected: 0, sql })
    }
    const statements = editStatements(edits, target, quote, (n) => `$${n}`)
    return withPg(t, async (client) => {
      await client.query('BEGIN')
      try {
        let affected = 0
        for (const [i, s] of statements.entries()) {
          const res = await client.query(s.text, s.params)
          checkTouched(s, res.rowCount ?? 0, i)
          affected += res.rowCount ?? 0
        }
        await client.query('COMMIT')
        return { affected, sql: '' }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      }
    })
  },

  ddl: (t, statements) =>
    withPg(t, async (client) => {
      await client.query('BEGIN')
      let ran = 0
      try {
        for (const s of statements) {
          await client.query(s)
          ran++
        }
        await client.query('COMMIT')
        return { ran }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw ddlFailure(error, ran, statements.length, true)
      }
    }),

  version: async (t) => {
    const res = await run(t, 'SELECT version()', { limit: 1 })
    const v = String(res.rows[0]?.[0] ?? '')
    // CockroachDB says "CockroachDB CCL v24.1.0 (x86_64-pc-linux-gnu, …)"; Postgres "PostgreSQL 18.7 on …".
    return v.startsWith('CockroachDB') ? v.split(' (')[0] : v.split(' on ')[0]
  }
}

/** Postgres has no SHOW CREATE TABLE, so the DDL is rebuilt from the catalog. */
async function structure(client: PgClient, schema: string, table: string): Promise<TableStructure> {
  const rel = `${quote(schema)}.${quote(table)}`
  const columns = await client.query<{ name: string; type: string; nullable: boolean; default: string | null; pk: boolean }>(
    `SELECT a.attname AS name,
            format_type(a.atttypid, a.atttypmod) AS type,
            NOT a.attnotnull AS nullable,
            pg_get_expr(d.adbin, d.adrelid) AS default,
            EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisprimary AND a.attnum = ANY (i.indkey)) AS pk
       FROM pg_attribute a
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attnum`,
    [rel]
  )
  const indexes = await client.query<{ name: string; definition: string; unique: boolean; primary: boolean }>(
    `SELECT c.relname AS name, pg_get_indexdef(i.indexrelid) AS definition, i.indisunique AS unique, i.indisprimary AS primary
       FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
      WHERE i.indrelid = $1::regclass
      ORDER BY i.indisprimary DESC, c.relname`,
    [rel]
  )
  const constraints = await client.query<{ name: string; type: string; definition: string }>(
    `SELECT conname AS name, contype AS type, pg_get_constraintdef(oid) AS definition
       FROM pg_constraint WHERE conrelid = $1::regclass
      ORDER BY contype = 'p' DESC, conname`,
    [rel]
  )
  const fks = await client.query<{ name: string; definition: string; cols: string[]; ref_schema: string; ref_table: string; ref_cols: string[] }>(
    `SELECT c.conname AS name, pg_get_constraintdef(c.oid) AS definition,
            ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(n, o)
                  JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY k.o) AS cols,
            nr.nspname::text AS ref_schema, r.relname::text AS ref_table,
            ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(n, o)
                  JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n ORDER BY k.o) AS ref_cols
       FROM pg_constraint c
       JOIN pg_class r ON r.oid = c.confrelid
       JOIN pg_namespace nr ON nr.oid = r.relnamespace
      WHERE c.conrelid = $1::regclass AND c.contype = 'f'
      ORDER BY c.conname`,
    [rel]
  )
  const ddl = [
    `CREATE TABLE ${rel} (`,
    [
      ...columns.rows.map((c) => `  ${quote(c.name)} ${c.type}${c.nullable ? '' : ' NOT NULL'}${c.default !== null ? ` DEFAULT ${c.default}` : ''}`),
      // Postgres 18 lists NOT NULL as constraints too; the column lines already say it.
      ...constraints.rows.filter((c) => c.type !== 'n').map((c) => `  CONSTRAINT ${quote(c.name)} ${c.definition}`)
    ].join(',\n'),
    ');',
    ...indexes.rows.filter((i) => !i.primary && !constraints.rows.some((c) => c.name === i.name)).map((i) => `${i.definition};`)
  ].join('\n')
  return {
    columns: columns.rows,
    indexes: indexes.rows.map((i) => ({ name: i.name, unique: i.unique, definition: i.definition })),
    foreignKeys: fks.rows.map((k) => ({
      name: k.name,
      definition: k.definition,
      columns: k.cols,
      refSchema: k.ref_schema,
      refTable: k.ref_table,
      refColumns: k.ref_cols
    })),
    ddl
  }
}
