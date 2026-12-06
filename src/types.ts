// Shapes the panel and the worker share.

/** A database the panel can open. Never carries a password: the worker resolves the URL. */
export interface Connection {
  /** `saved:<uuid>` for one the person added, `env:<file>#<key>` or `file:<path>` for one found in the workspace. */
  id: string
  name: string
  kind: DbKind
  /** Where it points, password removed: `user@host:5432/db` or a file path. */
  detail: string
  source: 'saved' | 'workspace'
  /** Why the panel can't open it yet, such as a driver Tidekeeper doesn't ship. */
  unsupported?: string
  /** The worker refuses writes on it whatever "Allow writes" says. */
  readOnly?: boolean
  /** A colour label, such as red for production. */
  color?: ConnColor | LegacyTone
  /** An emoji the person picked; without one the panels draw the database kind. */
  icon?: string
}

/** Every database Tidekeeper can open; `unknown` is a URL it does not recognise. */
export type DbKind = 'postgres' | 'cockroach' | 'mysql' | 'mariadb' | 'mssql' | 'sqlite' | 'unknown'

export interface ForeignKey {
  name: string
  definition: string
  columns: string[]
  refSchema: string
  refTable: string
  refColumns: string[]
}

/** One staged change to a table's rows; `key` holds the primary key's values as they were read. */
export type RowEdit =
  | { op: 'update'; key: Record<string, Cell>; set: Record<string, Cell> }
  | { op: 'delete'; key: Record<string, Cell> }
  | { op: 'insert'; values: Record<string, Cell> }

/** A column as the structure editor describes it; `default` is a SQL expression, such as 'x' or now(). */
export interface ColumnDef {
  name: string
  type: string
  nullable: boolean
  default: string | null
  pk?: boolean
  autoIncrement?: boolean
}

/** One change the structure editor or the table creator asks for. */
export type SchemaChange =
  | { op: 'createTable'; columns: ColumnDef[] }
  | { op: 'addColumn'; column: ColumnDef }
  | { op: 'dropColumn'; name: string }
  | { op: 'renameColumn'; from: string; to: string }
  | { op: 'alterColumn'; current: ColumnDef; type?: string; nullable?: boolean; default?: string | null }
  | { op: 'addIndex'; name: string; columns: string[]; unique: boolean }
  | { op: 'dropIndex'; name: string }
  | { op: 'addForeignKey'; name: string; columns: string[]; refSchema: string; refTable: string; refColumns: string[]; onDelete?: string }
  | { op: 'dropForeignKey'; name: string }
  | { op: 'renameTable'; to: string }
  | { op: 'truncate' }
  | { op: 'dropTable' }

/** One table in the ERD: its columns (key first) and the keys pointing elsewhere. */
export interface GraphTable {
  schema: string
  name: string
  kind: 'table' | 'view'
  columns: { name: string; type: string; pk: boolean }[]
  foreignKeys: Pick<ForeignKey, 'name' | 'columns' | 'refSchema' | 'refTable' | 'refColumns'>[]
}

export interface TableStructure {
  columns: { name: string; type: string; nullable: boolean; default: string | null; pk: boolean }[]
  indexes: { name: string; unique: boolean; definition: string }[]
  foreignKeys: ForeignKey[]
  ddl: string
}

/** Connection colours. */
export type ConnColor = 'red' | 'orange' | 'amber' | 'green' | 'teal' | 'blue' | 'indigo' | 'purple' | 'pink' | 'gray'
/** The colours saved before there were ten: accent, success, warning, danger. */
export type LegacyTone = Exclude<Tone, 'neutral'>

export type Tone ='neutral' | 'accent' | 'success' | 'warning' | 'danger'

export interface SslOptions {
  /** Refuse a server certificate no trusted CA signed. */
  rejectUnauthorized: boolean
  /** Path to a CA certificate (PEM) to trust as well. */
  ca?: string
}

/** What the worker connects to; kept whole (password included) in the plugin's encrypted secrets. */
export interface Target {
  kind: Connection['kind']
  url?: string
  host?: string
  port?: number
  user?: string
  password?: string
  database?: string
  /** Host and port only; a URL says its SSL with `sslmode`. */
  ssl?: SslOptions
  /** SQLite: the database file. */
  file?: string
  /** Reach the database through SSH (Host and port mode). */
  ssh?: SshHop & { bastion?: SshHop }
  /** Set by the tunnel: the database's own name, for TLS, while the driver connects to 127.0.0.1. */
  servername?: string
}

/** One SSH server: the tunnel's, or the bastion it hops through. */
export interface SshHop {
  host: string
  port?: number
  user: string
  /** `auto` tries the running SSH agent, then ~/.ssh/id_ed25519, id_ecdsa and id_rsa. */
  auth: 'auto' | 'password' | 'key'
  password?: string
  keyPath?: string
  passphrase?: string
}

/** The connection form, as the panel edits it. */
export interface ConnectionForm {
  name: string
  kind: Exclude<DbKind, 'unknown'>
  mode: 'host' | 'url'
  host: string
  port: string
  user: string
  /** Empty while editing means "keep the saved password". */
  password: string
  database: string
  url: string
  file: string
  ssl: boolean
  rejectUnauthorized: boolean
  ca: string
  readOnly: boolean
  color: ConnColor | 'none'
  icon: string
  ssh: boolean
  sshHost: string
  sshPort: string
  sshUser: string
  sshAuth: SshHop['auth']
  /** Empty while editing means "keep the saved one", as for the database password. */
  sshPassword: string
  sshKeyPath: string
  sshPassphrase: string
  bastion: boolean
  bastionHost: string
  bastionPort: string
  bastionUser: string
  bastionAuth: SshHop['auth']
  bastionPassword: string
  bastionKeyPath: string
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
