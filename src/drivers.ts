// Picks the dialect for a database and runs each call through its SSH tunnel when it has one.
// The dialect modules (and their bundled drivers) load on first use.
import type { Dialect, PreviewOptions, RunOptions } from './dialects/common'
import { withTunnel } from './tunnel'
import { ddlFor } from './ddl'
import type { DbKind, GraphTable, RowEdit, SchemaChange, Target } from './types'

export type { ColumnMap, PreviewOptions, RunOptions } from './dialects/common'

const dialects: Record<Exclude<DbKind, 'unknown'>, () => Promise<Dialect>> = {
  postgres: () => import('./dialects/postgres').then((m) => m.postgres),
  cockroach: () => import('./dialects/postgres').then((m) => m.postgres),
  mysql: () => import('./dialects/mysql').then((m) => m.mysql),
  mariadb: () => import('./dialects/mysql').then((m) => m.mysql),
  mssql: () => import('./dialects/mssql').then((m) => m.mssql),
  sqlite: () => import('./dialects/sqlite').then((m) => m.sqlite)
}

async function using<T>(t: Target, fn: (d: Dialect, t: Target) => Promise<T>): Promise<T> {
  if (t.kind === 'unknown') throw new Error('Tidekeeper does not recognise this kind of database.')
  const dialect = await dialects[t.kind]()
  return withTunnel(t, (tunneled) => fn(dialect, tunneled))
}

export const runQuery = (t: Target, sql: string, opts: RunOptions) => using(t, (d, x) => d.run(x, sql, opts))
export const listTables = (t: Target) => using(t, (d, x) => d.tables(x))
export const listColumns = (t: Target) => using(t, (d, x) => d.columns(x))
export const previewTable = (t: Target, schema: string, table: string, opts: PreviewOptions = {}) => using(t, (d, x) => d.preview(x, schema, table, opts))
export const queryPage = (t: Target, sql: string, limit: number, offset: number) => using(t, (d, x) => d.queryPage(x, sql, limit, offset))
export const tableStructure = (t: Target, schema: string, table: string) => using(t, (d, x) => d.structure(x, schema, table))
export const importRows = (t: Target, schema: string, table: string, columns: string[], rows: (string | null)[][]) => {
  if (!columns.length) throw new Error('Map at least one column.')
  if (rows.some((r) => r.length !== columns.length)) throw new Error('Every row needs one value per mapped column.')
  return using(t, (d, x) => d.insert(x, schema, table, columns, rows))
}
export const testConnection = (t: Target) => using(t, (d, x) => d.version(x))
export const applyEdits = (t: Target, schema: string, table: string, edits: RowEdit[], dryRun = false) => {
  if (!edits.length) throw new Error('There are no changes to apply.')
  // Writing SQL out needs no connection.
  if (dryRun) return dialects[t.kind as Exclude<DbKind, 'unknown'>]().then((d) => d.apply(t, schema, table, edits, true))
  return using(t, (d, x) => d.apply(x, schema, table, edits))
}

/** Schema changes as DDL; with `dryRun` only the statements, without connecting. */
export const changeSchema = async (t: Target, schema: string, table: string, changes: SchemaChange[], dryRun = false) => {
  if (t.kind === 'unknown') throw new Error('Tidekeeper does not recognise this kind of database.')
  const statements = ddlFor(t.kind, schema, table, changes)
  if (dryRun) return { statements, ran: 0 }
  const { ran } = await using(t, (d, x) => d.ddl(x, statements))
  return { statements, ran }
}

/** The ERD's tables, at most `max` of them, each read through the same tunnel, four at a time. */
export const schemaGraph = (t: Target, max = 80) =>
  using(t, async (d, x) => {
    const all = await d.tables(x)
    const picked = all.slice(0, max)
    const out: GraphTable[] = new Array(picked.length)
    let next = 0
    const worker = async () => {
      while (next < picked.length) {
        const i = next++
        const ref = picked[i]
        try {
          const s = await d.structure(x, ref.schema, ref.name)
          out[i] = {
            ...ref,
            columns: s.columns.map((c) => ({ name: c.name, type: c.type, pk: c.pk })),
            foreignKeys: s.foreignKeys.map(({ name, columns, refSchema, refTable, refColumns }) => ({ name, columns, refSchema, refTable, refColumns }))
          }
        } catch {
          // A table the account cannot describe still shows, without columns.
          out[i] = { ...ref, columns: [], foreignKeys: [] }
        }
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()])
    return { tables: out, truncated: all.length > picked.length, total: all.length }
  })
