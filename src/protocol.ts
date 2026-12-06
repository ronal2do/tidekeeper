// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
import type { Connection, ConnectionForm, GraphTable, QueryResult, RowEdit, SchemaChange, TableRef, TableStructure } from './types'

declare module 'orca' {
  interface PluginRequests {
    /** Saved connections plus the ones found in the focused workspace's `.env` files and SQLite files. */
    'conn.list': {
      output: {
        saved: Connection[]
        detected: Connection[]
        workspace: { name: string; path: string } | null
      }
    }
    /** Saves a new connection, or updates `id`; where it points (password included) goes to encrypted secrets. */
    'conn.save': { input: { id?: string; form: ConnectionForm }; output: Connection }
    /** A saved connection's form for editing, password left out. */
    'conn.get': { input: { id: string }; output: { form: ConnectionForm; hasPassword: boolean } }
    /** Connects with the form as it stands; with `id`, a blank password means the saved one. */
    'conn.testForm': { input: { form: ConnectionForm; id?: string }; output: { ok: boolean; message: string; ms: number } }
    /** Splits a URL into form fields (Import from URL). */
    'conn.parseUrl': { input: { url: string }; output: { form: Partial<ConnectionForm> } }
    'conn.remove': { input: { id: string }; output: { ok: true } }
    'conn.test': { input: { id: string }; output: { ok: boolean; message: string; ms: number } }
    'schema.tables': { input: { id: string }; output: { tables: TableRef[] } }
    /** Column names per table (`table`, or `schema.table` outside the default schema), for autocomplete. */
    'schema.columns': { input: { id: string }; output: { columns: Record<string, string[]> } }
    /** Runs one statement. Reads run read-only unless `allowWrite`; a write without it is refused. */
    'query.run': {
      input: { id: string; sql: string; limit?: number; allowWrite?: boolean }
      output: QueryResult
    }
    /** A page of a table; `where` and `orderBy` filter and sort it, `full` keeps long values whole. */
    'table.preview': {
      input: {
        id: string
        schema: string
        table: string
        limit?: number
        offset?: number
        where?: string
        orderBy?: { column: string; desc?: boolean }
        full?: boolean
      }
      output: QueryResult
    }
    /** A page of a SELECT's result with whole values, for exporting it. */
    'query.page': { input: { id: string; sql: string; limit: number; offset: number }; output: QueryResult }
    /** Tables with their columns and foreign keys, for the ERD; at most 80. */
    'schema.graph': { input: { id: string }; output: { tables: GraphTable[]; truncated: boolean; total: number } }
    'table.structure': { input: { id: string; schema: string; table: string }; output: TableStructure }
    /** Applies staged edits in one transaction, or with `dryRun` only answers them as SQL. */
    'table.apply': {
      input: { id: string; schema: string; table: string; edits: RowEdit[]; dryRun?: boolean }
      output: { affected: number; sql: string }
    }
    /** Schema changes as DDL: with `dryRun` only the statements, else runs them. */
    'schema.change': {
      input: { id: string; schema: string; table: string; changes: SchemaChange[]; dryRun?: boolean }
      output: { statements: string[]; ran: number }
    }
    /** Inserts one batch in one transaction; refused on a read-only connection. */
    'table.import': {
      input: { id: string; schema: string; table: string; columns: string[]; rows: (string | null)[][] }
      output: { inserted: number }
    }
  }

  interface PluginPanelEvents {
    /** Saved connections changed in another panel. */
    'conn.changed': { count: number }
  }
}
