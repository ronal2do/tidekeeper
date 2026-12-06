// Shapes the panel and the worker share.

/** A database the panel can open. Never carries a password: the worker resolves the URL. */
export interface Connection {
  /** `saved:<uuid>` for one the person added, `env:<file>#<key>` or `file:<path>` for one found in the workspace. */
  id: string
  name: string
  kind: 'postgres' | 'sqlite' | 'mysql' | 'unknown'
  /** Where it points, password removed: `user@host:5432/db` or a file path. */
  detail: string
  source: 'saved' | 'workspace'
  /** Why the panel can't open it yet, such as a driver Tidekeeper doesn't ship. */
  unsupported?: string
}

export interface TableRef {
  schema: string
  name: string
  kind: 'table' | 'view'
}

export type Cell = string | number | boolean | null

export interface QueryResult {
  columns: string[]
  rows: Cell[][]
  /** Rows the statement returned or changed; for a read, at most `limit` were fetched. */
  rowCount: number
  /** More rows exist past `limit`. */
  truncated: boolean
  ms: number
  command: string
}
