// Turns the connection form into what the worker connects to and back. Pure: the worker and
// the tests use it, never the panel (whose runtime has no URL class guarantee).
import { kindOf, redact } from './discover'
import { emptyForm } from './form-defaults'
import type { Connection, ConnectionForm, Target } from './types'

export { emptyForm }

/** A saved secret: a Target as JSON, or (connections saved before the form) a bare URL. */
export function parseSecret(secret: string): Target {
  if (secret.trimStart().startsWith('{')) return JSON.parse(secret) as Target
  return { kind: kindOf(secret), url: secret }
}

/**
 * What the form describes. An empty password keeps `previous`'s, so editing a connection never
 * needs the password typed again.
 */
export function targetFromForm(form: ConnectionForm, previous?: Target): Target {
  if (form.kind === 'sqlite') {
    const file = form.file.trim().replace(/^(file|sqlite3?):/i, '')
    if (!file) throw new Error('Choose the SQLite database file.')
    return { kind: 'sqlite', file }
  }
  if (form.mode === 'url') {
    let url = form.url.trim()
    if (!url && previous?.url) url = previous.url
    if (kindOf(url) !== 'postgres') throw new Error('Paste a URL starting with postgres:// or postgresql://')
    return { kind: 'postgres', url }
  }
  const port = Number(form.port || 5432)
  if (!form.host.trim()) throw new Error('Fill in the host.')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('The port must be a number from 1 to 65535.')
  return {
    kind: 'postgres',
    host: form.host.trim(),
    port,
    user: form.user.trim(),
    password: form.password || savedPassword(previous),
    database: form.database.trim() || 'postgres',
    ...(form.ssl ? { ssl: { rejectUnauthorized: form.rejectUnauthorized, ...(form.ca.trim() ? { ca: form.ca.trim() } : {}) } } : {})
  }
}

function savedPassword(t?: Target): string {
  if (!t) return ''
  if (t.password) return t.password
  try {
    return t.url ? decodeURIComponent(new URL(t.url).password) : ''
  } catch {
    return ''
  }
}

/** The form for an existing connection, password left out. */
export function formFromTarget(conn: Connection, t: Target): ConnectionForm {
  const form: ConnectionForm = { ...emptyForm(), name: conn.name, readOnly: Boolean(conn.readOnly), color: conn.color ?? 'none' }
  if (t.kind === 'sqlite') return { ...form, kind: 'sqlite', file: t.file ?? t.url ?? '' }
  // A URL opens split into fields; its password stays saved and is never sent to the panel.
  if (t.url) return { ...form, ...formFromUrl(t.url), password: '' }
  return {
    ...form,
    host: t.host ?? '',
    port: String(t.port ?? 5432),
    user: t.user ?? '',
    database: t.database ?? '',
    ssl: Boolean(t.ssl),
    rejectUnauthorized: t.ssl?.rejectUnauthorized ?? true,
    ca: t.ssl?.ca ?? ''
  }
}

/**
 * Splits a Postgres URL into the host-and-port fields, as Beekeeper's "Import from URL" does.
 * `sslmode` require and stricter turn SSL on, verifying the certificate; prefer/allow/disable
 * leave it off.
 */
export function formFromUrl(raw: string): Partial<ConnectionForm> {
  const url = raw.trim()
  const kind = kindOf(url)
  if (kind === 'sqlite') return { kind: 'sqlite', file: url.replace(/^(file|sqlite3?):(\/\/)?/i, '') }
  if (kind !== 'postgres') throw new Error('Tidekeeper imports postgres:// and file: URLs.')
  const u = new URL(url)
  const sslmode = u.searchParams.get('sslmode')?.toLowerCase()
  const ssl = Boolean(sslmode && !['disable', 'allow', 'prefer'].includes(sslmode))
  return {
    kind: 'postgres',
    mode: 'host',
    host: decodeURIComponent(u.hostname),
    port: u.port || '5432',
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: decodeURIComponent(u.pathname.replace(/^\//, '')),
    ssl,
    rejectUnauthorized: ssl
  }
}

/** Where a target points, never with its password. */
export function describe(t: Target): string {
  if (t.kind === 'sqlite') return t.file ?? t.url ?? ''
  if (t.url) return redact(t.url)
  return `${t.user ? `${t.user}@` : ''}${t.host}:${t.port}/${t.database}${t.ssl ? ' · SSL' : ''}`
}
