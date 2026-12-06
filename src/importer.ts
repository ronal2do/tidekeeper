// Inserts rows the panel parsed from a CSV or JSON file. Each call is one transaction: a batch
// lands whole or not at all. The panel sends batches and stops at the first that fails.
import { openSqlite, quoteIdent, withPg } from './drivers'
import type { Target } from './types'

/** Postgres takes at most 65535 parameters in one statement. */
const MAX_PARAMS = 60_000

export async function importRows(
  t: Target,
  schema: string,
  table: string,
  columns: string[],
  rows: (string | null)[][]
): Promise<{ inserted: number }> {
  if (!columns.length) throw new Error('Map at least one column.')
  if (rows.some((r) => r.length !== columns.length)) throw new Error('Every row needs one value per mapped column.')
  const cols = columns.map(quoteIdent).join(', ')
  if (t.kind === 'postgres') {
    const target = `${quoteIdent(schema)}.${quoteIdent(table)}`
    return withPg(t, async (client) => {
      await client.query('BEGIN')
      try {
        const per = Math.max(1, Math.floor(MAX_PARAMS / columns.length))
        for (let i = 0; i < rows.length; i += per) {
          const batch = rows.slice(i, i + per)
          const values = batch.map((_, r) => `(${columns.map((_, c) => `$${r * columns.length + c + 1}`).join(', ')})`).join(', ')
          await client.query(`INSERT INTO ${target} (${cols}) VALUES ${values}`, batch.flat())
        }
        await client.query('COMMIT')
        return { inserted: rows.length }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {})
        throw error
      }
    })
  }
  if (t.kind === 'sqlite') {
    const db = await openSqlite(t, false)
    try {
      db.prepare('BEGIN').run()
      try {
        const insert = db.prepare(`INSERT INTO ${quoteIdent(table)} (${cols}) VALUES (${columns.map(() => '?').join(', ')})`)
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
  }
  throw new Error(`Tidekeeper cannot import into ${t.kind} yet.`)
}
