// Turns the connection form into what the worker connects to and back. Pure: the worker and
// the tests use it, never the panel (whose runtime has no URL class guarantee).
import { parseSqlServerUrl } from './dialects/mssql'
import { kindOf, redact } from './discover'
import { colorOf, DEFAULT_PORTS, emptyForm } from './form-defaults'
import type { Connection, ConnectionForm, SshHop, Target } from './types'

export { emptyForm }

const LABELS: Record<ConnectionForm['kind'], string> = {
  postgres: 'Postgres',
  cockroach: 'CockroachDB',
  mysql: 'MySQL',
  mariadb: 'MariaDB',
  mssql: 'SQL Server',
  sqlite: 'SQLite'
}

/** URL schemes each kind accepts, the first being the one to suggest. */
const SCHEMES: Record<Exclude<ConnectionForm['kind'], 'sqlite'>, string[]> = {
  postgres: ['postgresql', 'postgres'],
  cockroach: ['postgresql', 'postgres', 'cockroachdb'],
  mysql: ['mysql'],
  mariadb: ['mariadb', 'mysql'],
  mssql: ['sqlserver', 'mssql']
}

/** A saved secret: a Target as JSON, or (connections saved before the form) a bare URL. */
export function parseSecret(secret: string): Target {
  if (secret.trimStart().startsWith('{')) return JSON.parse(secret) as Target
  return { kind: kindOf(secret), url: secret }
}

function port(text: string, fallback: string, what: string): number {
  const n = Number(text || fallback)
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`The ${what} port must be a number from 1 to 65535.`)
  return n
}

function hop(
  host: string,
  portText: string,
  user: string,
  auth: SshHop['auth'],
  password: string,
  keyPath: string,
  passphrase: string,
  previous: SshHop | undefined,
  what: string
): SshHop {
  if (!host.trim()) throw new Error(`Fill in the ${what} host.`)
  if (!user.trim()) throw new Error(`Fill in the ${what} user.`)
  if (auth === 'key' && !keyPath.trim()) throw new Error(`Choose the ${what} private key file.`)
  return {
    host: host.trim(),
    port: port(portText, '22', what),
    user: user.trim(),
    auth,
    ...(auth === 'password' ? { password: password || previous?.password || '' } : {}),
    ...(auth === 'key' ? { keyPath: keyPath.trim(), ...(passphrase || previous?.passphrase ? { passphrase: passphrase || previous?.passphrase } : {}) } : {})
  }
}

/**
 * What the form describes. Empty passwords keep `previous`'s, so editing a connection never
 * needs one typed again.
 */
export function targetFromForm(form: ConnectionForm, previous?: Target): Target {
  if (form.kind === 'sqlite') {
    const file = form.file.trim().replace(/^(file|sqlite3?):/i, '')
    if (!file) throw new Error('Choose the SQLite database file.')
    return { kind: 'sqlite', file }
  }
  const kind = form.kind
  if (form.mode === 'url') {
    if (form.ssh) throw new Error('SSH tunnels need the Host and port mode: import the URL to split it into fields.')
    const url = form.url.trim() || previous?.url || ''
    const scheme = url.slice(0, url.indexOf(':')).toLowerCase()
    if (!SCHEMES[kind].includes(scheme)) throw new Error(`Paste a ${LABELS[kind]} URL starting with ${SCHEMES[kind][0]}://`)
    return { kind, url }
  }
  if (!form.host.trim()) throw new Error('Fill in the host.')
  const ssh = form.ssh
    ? {
        ...hop(form.sshHost, form.sshPort, form.sshUser, form.sshAuth, form.sshPassword, form.sshKeyPath, form.sshPassphrase, previous?.ssh, 'SSH'),
        ...(form.bastion
          ? { bastion: hop(form.bastionHost, form.bastionPort, form.bastionUser, form.bastionAuth, form.bastionPassword, form.bastionKeyPath, '', previous?.ssh?.bastion, 'bastion') }
          : {})
      }
    : undefined
  return {
    kind,
    host: form.host.trim(),
    port: port(form.port, DEFAULT_PORTS[kind], 'database'),
    user: form.user.trim(),
    password: form.password || savedPassword(previous),
    database: form.database.trim() || (kind === 'postgres' ? 'postgres' : kind === 'cockroach' ? 'defaultdb' : ''),
    ...(form.ssl ? { ssl: { rejectUnauthorized: form.rejectUnauthorized, ...(form.ca.trim() ? { ca: form.ca.trim() } : {}) } } : {}),
    ...(ssh ? { ssh } : {})
  }
}

function savedPassword(t?: Target): string {
  if (!t) return ''
  if (t.password) return t.password
  if (!t.url) return ''
  try {
    return t.kind === 'mssql' ? parseSqlServerUrl(t.url).password ?? '' : decodeURIComponent(new URL(t.url).password)
  } catch {
    return ''
  }
}

/** The form for an existing connection, passwords left out. */
export function formFromTarget(conn: Connection, t: Target): ConnectionForm {
  const form: ConnectionForm = { ...emptyForm(), name: conn.name, readOnly: Boolean(conn.readOnly), color: conn.color ? colorOf(conn.color) : 'none', icon: conn.icon ?? '' }
  if (t.kind === 'sqlite') return { ...form, kind: 'sqlite', file: t.file ?? t.url ?? '' }
  if (t.kind === 'unknown') return form
  // A URL opens split into fields; its password stays saved and is never sent to the panel.
  if (t.url) return { ...form, ...formFromUrl(t.url), kind: t.kind, password: '' }
  const ssh = t.ssh
  const bastion = ssh?.bastion
  return {
    ...form,
    kind: t.kind,
    host: t.host ?? '',
    port: String(t.port ?? DEFAULT_PORTS[t.kind]),
    user: t.user ?? '',
    database: t.database ?? '',
    ssl: Boolean(t.ssl),
    rejectUnauthorized: t.ssl?.rejectUnauthorized ?? true,
    ca: t.ssl?.ca ?? '',
    ...(ssh
      ? { ssh: true, sshHost: ssh.host, sshPort: String(ssh.port ?? 22), sshUser: ssh.user, sshAuth: ssh.auth, sshKeyPath: ssh.keyPath ?? '' }
      : {}),
    ...(bastion
      ? { bastion: true, bastionHost: bastion.host, bastionPort: String(bastion.port ?? 22), bastionUser: bastion.user, bastionAuth: bastion.auth, bastionKeyPath: bastion.keyPath ?? '' }
      : {})
  }
}

/**
 * Splits a URL into the host-and-port fields, as Beekeeper's "Import from URL" does. Postgres's
 * sslmode require and stricter, MySQL's ssl-mode REQUIRED and stricter, and SQL Server's
 * encrypt=true turn SSL on.
 */
export function formFromUrl(raw: string): Partial<ConnectionForm> {
  const url = raw.trim()
  const kind = kindOf(url)
  if (kind === 'sqlite') return { kind: 'sqlite', file: url.replace(/^(file|sqlite3?):(\/\/)?/i, '') }
  if (kind === 'unknown') throw new Error('Tidekeeper imports postgres://, mysql://, mariadb://, sqlserver:// and file: URLs.')
  if (kind === 'mssql') {
    const p = parseSqlServerUrl(url)
    return {
      kind,
      mode: 'host',
      host: p.host ?? '',
      port: String(p.port ?? 1433),
      user: p.user ?? '',
      password: p.password ?? '',
      database: p.database ?? '',
      ssl: Boolean(p.encrypt),
      rejectUnauthorized: !p.trust
    }
  }
  const u = new URL(url.replace(/^cockroachdb:/i, 'postgresql:'))
  const mode = (u.searchParams.get('sslmode') ?? u.searchParams.get('ssl-mode') ?? '').toLowerCase()
  const ssl = Boolean(mode && !['disable', 'disabled', 'allow', 'prefer', 'preferred'].includes(mode)) || u.searchParams.has('ssl')
  return {
    kind,
    mode: 'host',
    host: decodeURIComponent(u.hostname),
    port: u.port || DEFAULT_PORTS[kind],
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')),
    ssl,
    // pg treats sslmode=require as verify-full; MySQL's REQUIRED only encrypts, VERIFY_* checks.
    rejectUnauthorized: kind === 'mysql' || kind === 'mariadb' ? mode.startsWith('verify') : ssl
  }
}

/** Where a target points, never with a password. */
export function describe(t: Target): string {
  if (t.kind === 'sqlite') return t.file ?? t.url ?? ''
  if (t.url) return redact(t.url)
  const via = t.ssh ? ` · via ${t.ssh.bastion ? `${t.ssh.bastion.host} → ` : ''}${t.ssh.host}` : ''
  return `${t.user ? `${t.user}@` : ''}${t.host}:${t.port}/${t.database}${t.ssl ? ' · SSL' : ''}${via}`
}
