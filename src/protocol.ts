// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
import type { Connection, QueryResult, TableRef } from './types'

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
    /** Saves a connection; the URL goes to the plugin's encrypted secrets. */
    'conn.save': { input: { name: string; url: string }; output: Connection }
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
