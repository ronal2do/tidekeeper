// The plugin's worker: owns every database connection, since panels have no network. Saved
// connections keep their metadata in orca.storage and their URL (password included) in
// orca.secrets; workspace connections are found again from the files on each request.
import { randomUUID } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import { discover, kindOf, redact, resolveWorkspaceUrl, withReason } from './discover'
import { listColumns, listTables, previewTable, runQuery, testConnection } from './drivers'
import type { Connection } from './types'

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

async function urlFor(orca: OrcaWorkerApi, id: string): Promise<string> {
  const url = id.startsWith('saved:') ? await orca.secrets.get(secretKey(id)) : resolveWorkspaceUrl(id)
  if (!url) throw new Error('That connection is gone: its file or saved URL no longer exists.')
  return url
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

  orca.panels.handle('conn.save', async ({ name, url }) => {
    const trimmed = url.trim()
    const kind = kindOf(trimmed)
    const conn: Connection = {
      id: `saved:${randomUUID()}`,
      name: name.trim() || redact(trimmed),
      kind,
      detail: redact(trimmed),
      source: 'saved',
      ...withReason(kind)
    }
    await orca.secrets.set(secretKey(conn.id), trimmed)
    const saved = [...(await savedConnections(orca)), conn]
    await orca.storage.set(SAVED, saved as never)
    orca.panels.post('conn.changed', { count: saved.length })
    return conn
  })

  orca.panels.handle('conn.remove', async ({ id }) => {
    const saved = (await savedConnections(orca)).filter((c) => c.id !== id)
    await orca.storage.set(SAVED, saved as never)
    await orca.secrets.delete(secretKey(id))
    orca.panels.post('conn.changed', { count: saved.length })
    return { ok: true as const }
  })

  orca.panels.handle('conn.test', async ({ id }) => {
    const started = Date.now()
    try {
      const message = await testConnection(await urlFor(orca, id))
      return { ok: true, message, ms: Date.now() - started }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error), ms: Date.now() - started }
    }
  })

  orca.panels.handle('schema.tables', async ({ id }) => ({ tables: await listTables(await urlFor(orca, id)) }))

  orca.panels.handle('schema.columns', async ({ id }) => ({ columns: await listColumns(await urlFor(orca, id)) }))

  orca.panels.handle('query.run', async ({ id, sql, limit, allowWrite }) =>
    runQuery(await urlFor(orca, id), sql, { limit, allowWrite })
  )

  orca.panels.handle('table.preview', async ({ id, schema, table, limit, offset }) =>
    previewTable(await urlFor(orca, id), schema, table, limit, offset)
  )
}
