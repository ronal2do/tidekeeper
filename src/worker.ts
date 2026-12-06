// The plugin's worker: owns every database connection, since panels have no network. Saved
// connections keep their metadata in orca.storage and where they point (password included) in
// orca.secrets; workspace connections are found again from the files on each request.
import { randomUUID } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import { discover, resolveWorkspaceUrl, withReason, kindOf } from './discover'
import { applyEdits, changeSchema, importRows, schemaGraph, listColumns, listTables, previewTable, queryPage, runQuery, tableStructure, testConnection } from './drivers'
import { describe, formFromTarget, formFromUrl, parseSecret, targetFromForm } from './forms'
import type { Connection, ConnectionForm, Target } from './types'

const SAVED = 'connections'
// Secret keys allow letters, digits, '-' and '_' only.
const secretKey = (id: string) => `url-${id.replace(/[^A-Za-z0-9_-]/g, '-')}`

async function savedConnections(orca: OrcaWorkerApi): Promise<Connection[]> {
  const value = await orca.storage.get(SAVED)
  return Array.isArray(value) ? (value as unknown as Connection[]) : []
}

/** The focused workspace's folder on this machine, or null (none focused, or on another host). */
async function focusedWorkspace(orca: OrcaWorkerApi): Promise<{ name: string; path: string } | null> {
  const ctx = await orca.host.call('workspace.readContext')
  if (!ctx) return null
  const { workspaces } = await orca.host.call('workspace.list')
  const match =
    workspaces.find((w) => w.id === ctx.workspaceId) ??
    workspaces.find((w) => w.branch === ctx.branch && w.name === ctx.displayName)
  if (!match || (match.hostId && match.hostId !== 'local')) return null
  if (/^(\\\\|\/\/)wsl/i.test(match.path)) return null
  // A main checkout is named after its branch; the project name says more.
  const name = match.project && match.project !== match.name ? `${match.project} · ${match.name}` : match.name
  return { name, path: match.path }
}

async function savedTarget(orca: OrcaWorkerApi, id: string): Promise<Target | undefined> {
  const secret = await orca.secrets.get(secretKey(id))
  return secret ? parseSecret(secret) : undefined
}

/** Where a connection points, and its saved metadata when it has some. */
async function resolve(orca: OrcaWorkerApi, id: string): Promise<{ target: Target; conn?: Connection }> {
  if (id.startsWith('saved:')) {
    const target = await savedTarget(orca, id)
    if (!target) throw new Error('That saved connection is gone.')
    return { target, conn: (await savedConnections(orca)).find((c) => c.id === id) }
  }
  const url = resolveWorkspaceUrl(id)
  if (!url) throw new Error('That connection is gone: its file no longer names it.')
  return { target: { kind: kindOf(url), url } }
}

async function targetFor(orca: OrcaWorkerApi, id: string): Promise<Target> {
  return (await resolve(orca, id)).target
}

async function timedTest(target: Target): Promise<{ ok: boolean; message: string; ms: number }> {
  const started = Date.now()
  try {
    return { ok: true, message: await testConnection(target), ms: Date.now() - started }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error), ms: Date.now() - started }
  }
}

async function storeConnections(orca: OrcaWorkerApi, saved: Connection[]): Promise<void> {
  await orca.storage.set(SAVED, saved as never)
  orca.panels.post('conn.changed', { count: saved.length })
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('conn.list', async () => {
    const workspace = await focusedWorkspace(orca)
    return {
      saved: await savedConnections(orca),
      detected: workspace ? discover(workspace.path) : [],
      workspace
    }
  })

  orca.panels.handle('conn.save', async ({ id, form }) => {
    const previous = id ? await savedTarget(orca, id) : undefined
    const target = targetFromForm(form, previous)
    const conn: Connection = {
      id: id ?? `saved:${randomUUID()}`,
      name: form.name.trim() || describe(target),
      kind: target.kind,
      detail: describe(target),
      source: 'saved',
      ...withReason(target.kind),
      ...(form.readOnly ? { readOnly: true } : {}),
      ...(form.color !== 'none' ? { color: form.color } : {}),
      ...(form.icon ? { icon: form.icon } : {})
    }
    await orca.secrets.set(secretKey(conn.id), JSON.stringify(target))
    const others = (await savedConnections(orca)).filter((c) => c.id !== conn.id)
    const before = (await savedConnections(orca)).findIndex((c) => c.id === conn.id)
    const saved = before < 0 ? [...others, conn] : [...others.slice(0, before), conn, ...others.slice(before)]
    await storeConnections(orca, saved)
    return conn
  })

  orca.panels.handle('conn.get', async ({ id }) => {
    const { target, conn } = await resolve(orca, id)
    if (!conn) throw new Error('Only saved connections can be edited.')
    const form: ConnectionForm = formFromTarget(conn, target)
    return { form, hasPassword: Boolean(target.password || (target.url && /:[^/@]+@/.test(target.url))) }
  })

  orca.panels.handle('conn.testForm', async ({ form, id }) => {
    try {
      return await timedTest(targetFromForm(form, id ? await savedTarget(orca, id) : undefined))
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error), ms: 0 }
    }
  })

  orca.panels.handle('conn.parseUrl', async ({ url }) => ({ form: formFromUrl(url) }))

  orca.panels.handle('conn.remove', async ({ id }) => {
    await orca.secrets.delete(secretKey(id))
    await storeConnections(orca, (await savedConnections(orca)).filter((c) => c.id !== id))
    return { ok: true as const }
  })

  orca.panels.handle('conn.test', async ({ id }) => timedTest(await targetFor(orca, id)))

  orca.panels.handle('schema.tables', async ({ id }) => ({ tables: await listTables(await targetFor(orca, id)) }))

  orca.panels.handle('schema.columns', async ({ id }) => ({ columns: await listColumns(await targetFor(orca, id)) }))

  orca.panels.handle('query.run', async ({ id, sql, limit, allowWrite }) => {
    const { target, conn } = await resolve(orca, id)
    if (allowWrite && conn?.readOnly) {
      throw new Error(`${conn.name} is in read-only mode; edit the connection to allow writes.`)
    }
    return runQuery(target, sql, { limit, allowWrite })
  })

  orca.panels.handle('table.preview', async ({ id, schema, table, ...opts }) =>
    previewTable(await targetFor(orca, id), schema, table, opts)
  )

  orca.panels.handle('query.page', async ({ id, sql, limit, offset }) => queryPage(await targetFor(orca, id), sql, limit, offset))

  orca.panels.handle('schema.graph', async ({ id }) => schemaGraph(await targetFor(orca, id)))

  orca.panels.handle('table.structure', async ({ id, schema, table }) => tableStructure(await targetFor(orca, id), schema, table))

  orca.panels.handle('table.apply', async ({ id, schema, table, edits, dryRun }) => {
    const { target, conn } = await resolve(orca, id)
    if (!dryRun && conn?.readOnly) throw new Error(`${conn.name} is in read-only mode; edit the connection to change data.`)
    return applyEdits(target, schema, table, edits, dryRun)
  })

  orca.panels.handle('schema.change', async ({ id, schema, table, changes, dryRun }) => {
    const { target, conn } = await resolve(orca, id)
    if (!dryRun && conn?.readOnly) throw new Error(`${conn.name} is in read-only mode; edit the connection to change its schema.`)
    return changeSchema(target, schema, table, changes, dryRun)
  })

  orca.panels.handle('table.import', async ({ id, schema, table, columns, rows }) => {
    const { target, conn } = await resolve(orca, id)
    if (conn?.readOnly) throw new Error(`${conn.name} is in read-only mode; edit the connection to import into it.`)
    return importRows(target, schema, table, columns, rows)
  })
}
