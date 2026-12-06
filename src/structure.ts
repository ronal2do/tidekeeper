// A table's structure: columns, indexes, foreign keys, and its DDL. Postgres has no
// SHOW CREATE TABLE, so its DDL is rebuilt from the catalog; SQLite keeps the original.
import { openSqlite, quoteIdent, withPg } from './drivers'
import type { TableStructure, Target } from './types'

export async function tableStructure(t: Target, schema: string, table: string): Promise<TableStructure> {
  if (t.kind === 'postgres') return pgStructure(t, schema, table)
  if (t.kind === 'sqlite') return sqliteStructure(t, table)
  throw new Error(`Tidekeeper cannot read ${t.kind} structure yet.`)
}

async function pgStructure(t: Target, schema: string, table: string): Promise<TableStructure> {
  return withPg(t, async (client) => {
    const rel = `${quoteIdent(schema)}.${quoteIdent(table)}`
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
    const foreignKeys = constraints.rows.filter((c) => c.type === 'f').map((c) => ({ name: c.name, definition: c.definition }))
    const ddl = [
      `CREATE TABLE ${rel} (`,
      [
        ...columns.rows.map(
          (c) => `  ${quoteIdent(c.name)} ${c.type}${c.nullable ? '' : ' NOT NULL'}${c.default !== null ? ` DEFAULT ${c.default}` : ''}`
        ),
        // Postgres 18 lists NOT NULL as constraints too; the column lines already say it.
        ...constraints.rows.filter((c) => c.type !== 'n').map((c) => `  CONSTRAINT ${quoteIdent(c.name)} ${c.definition}`)
      ].join(',\n'),
      ');',
      ...indexes.rows.filter((i) => !i.primary && !constraints.rows.some((c) => c.name === i.name)).map((i) => `${i.definition};`)
    ].join('\n')
    return {
      columns: columns.rows,
      indexes: indexes.rows.map((i) => ({ name: i.name, unique: i.unique, definition: i.definition })),
      foreignKeys,
      ddl
    }
  })
}

async function sqliteStructure(t: Target, table: string): Promise<TableStructure> {
  const db = await openSqlite(t, true)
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
    const ddl = all("SELECT sql FROM sqlite_master WHERE tbl_name = ? AND sql IS NOT NULL ORDER BY type = 'table' DESC, name", table)
      .map((r) => `${r.sql};`)
      .join('\n')
    return { columns, indexes, foreignKeys, ddl }
  } finally {
    db.close()
  }
}
