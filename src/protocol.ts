// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
import type { Connection, ConnectionForm, QueryResult, TableRef } from './types'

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
    'table.preview': {
      input: { id: string; schema: string; table: string; limit?: number; offset?: number }
      output: QueryResult
    }
  }

  interface PluginPanelEvents {
    /** Saved connections changed in another panel. */
    'conn.changed': { count: number }
  }
}
