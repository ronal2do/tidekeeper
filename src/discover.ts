// Finds databases a workspace already points at: URL-valued keys in its .env files, and SQLite
// files in the usual folders. Runs in the worker (Node), on workspaces local to this machine.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import type { Connection } from './types'

const ENV_FILES = ['.env', '.env.local', '.env.development', '.env.development.local']
const SQLITE_DIRS = ['.', 'prisma', 'db', 'data', 'database']
const SQLITE_EXT = /\.(sqlite3?|db3?)$/i
const URL_KEY = /(URL|URI|DSN)$/

export type ConnKind = Connection['kind']

export function kindOf(url: string): ConnKind {
  const scheme = url.slice(0, url.indexOf(':')).toLowerCase()
  if (scheme === 'postgres' || scheme === 'postgresql') return 'postgres'
  if (scheme === 'cockroachdb') return 'cockroach'
  if (scheme === 'mysql') return 'mysql'
  if (scheme === 'mariadb') return 'mariadb'
  if (scheme === 'sqlserver' || scheme === 'mssql') return 'mssql'
  if (scheme === 'file' || scheme === 'sqlite' || scheme === 'sqlite3') return 'sqlite'
  return 'unknown'
}

/** `user@host:5432/db` for a server URL; the path for SQLite. Never includes a password. */
export function redact(url: string): string {
  if (kindOf(url) === 'sqlite') return url
  // Prisma's SQL Server form: sqlserver://host:port;database=…;user=…;password=…
  if (/^sqlserver:/i.test(url)) {
    const [host, ...pairs] = url.replace(/^sqlserver:\/\//i, '').split(';')
    const get = (k: string) => pairs.find((p) => p.toLowerCase().startsWith(`${k}=`))?.split('=')[1]
    const user = get('user') ?? get('username')
    return `${user ? `${user}@` : ''}${host}/${get('database') ?? ''}`
  }
  try {
    const u = new URL(url)
    const user = u.username ? `${decodeURIComponent(u.username)}@` : ''
    return `${user}${u.host}${u.pathname}`
  } catch {
    return url.replace(/\/\/[^@/]*@/, '//***@')
  }
}

export function unsupportedReason(kind: ConnKind): string | undefined {
  if (kind === 'unknown') return 'Tidekeeper does not recognise this URL scheme.'
  return undefined
}

/** Reads `KEY=value` lines: `export`, quotes and trailing ` # comments` handled; `${VAR}` is not expanded. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(.*)$/.exec(line)
    if (!m) continue
    let value = m[2]
    const quote = value[0]
    if ((quote === '"' || quote === "'" || quote === '`') && value.indexOf(quote, 1) > 0) {
      value = value.slice(1, value.indexOf(quote, 1))
    } else {
      value = value.replace(/\s+#.*$/, '').trim()
    }
    out[m[1]] = value
  }
  return out
}

/**
 * The file a SQLite URL names. Relative paths resolve from the workspace root, then from
 * `prisma/` (Prisma resolves `file:./dev.db` next to its schema).
 */
export function sqlitePath(url: string, root: string): string {
  let p = url.replace(/^(file|sqlite3?):/i, '').replace(/\?.*$/, '')
  if (p.startsWith('///')) p = p.slice(2)
  else if (p.startsWith('//')) p = p.slice(2)
  if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1)
  if (isAbsolute(p)) return p
  const fromRoot = resolve(root, p)
  const fromPrisma = resolve(root, 'prisma', p)
  return existsSync(fromRoot) || !existsSync(fromPrisma) ? fromRoot : fromPrisma
}

/** Resolves a workspace connection id to its URL by reading the file again. */
export function resolveWorkspaceUrl(id: string): string | null {
  if (id.startsWith('file:')) {
    const path = id.slice('file:'.length)
    return existsSync(path) ? `file:${path}` : null
  }
  if (id.startsWith('env:')) {
    const hash = id.lastIndexOf('#')
    const file = id.slice('env:'.length, hash)
    const key = id.slice(hash + 1)
    if (!existsSync(file)) return null
    const value = parseEnv(readFileSync(file, 'utf8'))[key]
    if (!value) return null
    // SQLite URLs are relative to the folder holding the .env file.
    return kindOf(value) === 'sqlite' ? `file:${sqlitePath(value, resolve(file, '..'))}` : value
  }
  return null
}

export function discover(root: string): Connection[] {
  const found: Connection[] = []
  const seenFiles = new Set<string>()

  for (const name of ENV_FILES) {
    const file = join(root, name)
    if (!existsSync(file)) continue
    let vars: Record<string, string>
    try {
      vars = parseEnv(readFileSync(file, 'utf8'))
    } catch {
      continue
    }
    for (const [key, value] of Object.entries(vars)) {
      if (!URL_KEY.test(key) || !/^[a-z][a-z0-9+.-]*:/i.test(value)) continue
      const kind = kindOf(value)
      if (kind === 'unknown') continue
      const detail = kind === 'sqlite' ? sqlitePath(value, root) : redact(value)
      if (kind === 'sqlite') seenFiles.add(detail.toLowerCase())
      found.push({
        id: `env:${file}#${key}`,
        name: `${key} (${name})`,
        kind,
        detail: kind === 'sqlite' ? relative(root, detail) || detail : detail,
        source: 'workspace',
        ...withReason(kind)
      })
    }
  }

  for (const dir of SQLITE_DIRS) {
    const abs = join(root, dir)
    let entries: string[]
    try {
      entries = readdirSync(abs)
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!SQLITE_EXT.test(entry)) continue
      const path = join(abs, entry)
      if (seenFiles.has(path.toLowerCase())) continue
      try {
        if (!statSync(path).isFile()) continue
      } catch {
        continue
      }
      found.push({
        id: `file:${path}`,
        name: basename(path),
        kind: 'sqlite',
        detail: relative(root, path),
        source: 'workspace'
      })
    }
  }
  return found
}

/** `{ unsupported }` when the kind can't be opened, else nothing: storage takes JSON, never undefined. */
export function withReason(kind: ConnKind): { unsupported?: string } {
  const reason = unsupportedReason(kind)
  return reason ? { unsupported: reason } : {}
}
