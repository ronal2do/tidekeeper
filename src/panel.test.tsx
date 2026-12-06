// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { Connection } from './types'

const dev: Connection = { id: 'env:/w/.env#DATABASE_URL', name: 'DATABASE_URL (.env)', kind: 'sqlite', detail: 'dev.db', source: 'workspace' }
const my: Connection = {
  id: 'env:/w/.env#MYSQL_URL',
  name: 'MYSQL_URL (.env)',
  kind: 'mysql',
  detail: 'root@localhost:3306/app',
  source: 'workspace',
  unsupported: 'MySQL support is coming; Postgres and SQLite work today.'
}

function host() {
  // Stands in for src/worker.ts: what each plugin.request answers.
  return mockHost({
    capabilities: ['storage:own', 'secrets:own', 'workspace:read'],
    results: { 'workspace.readContext': { workspaceId: 'w1', branch: 'main', displayName: 'app', terminals: [] } },
    requests: {
      'conn.list': () => ({ saved: [], detected: [dev, my], workspace: { name: 'app', path: '/w' } }),
      'schema.tables': () => ({ tables: [{ schema: 'main', name: 'pods', kind: 'table' }] }),
      'table.preview': () => ({
        columns: ['id', 'name'],
        rows: [[1, 'J'], [2, 'K']],
        rowCount: 2,
        truncated: false,
        ms: 3,
        command: 'SELECT'
      }),
    }
  })
}

test('lists workspace databases, opens one and previews a table', async () => {
  const view = await mount(panel, { host: host() })
  assert.ok(view.find({ label: 'DATABASE_URL (.env)' }))
  assert.ok(view.find({ label: 'In app' }))

  await view.press({ label: 'DATABASE_URL (.env)' })
  assert.deepEqual(view.rowsOf({ label: 'Tables' }), ['main.pods'])

  await view.selectRows({ label: 'Tables' }, ['main.pods'])
  assert.deepEqual(view.rowsOf({ label: 'Rows of pods' }), ['0', '1'])
  assert.ok(view.find({ text: /Tidekeeper SQL panel/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('fills the connection form from a URL, tests it and saves it', async () => {
  const saved: unknown[] = []
  const conns: Connection[] = []
  const host = mockHost({
    capabilities: ['storage:own', 'secrets:own', 'workspace:read'],
    requests: {
      'conn.list': () => ({ saved: conns, detected: [], workspace: null }),
      'conn.parseUrl': () => ({ form: { host: 'db.neon.tech', user: 'me', password: 'pw', database: 'app', ssl: true } }),
      'conn.testForm': ({ form }) => ({ ok: form.host === 'db.neon.tech', message: 'PostgreSQL 18.7', ms: 12 }),
      'conn.save': ({ form }) => {
        saved.push(form)
        const conn: Connection = { id: 'saved:1', name: form.name, kind: 'postgres', detail: 'me@db.neon.tech:5432/app · SSL', source: 'saved', color: form.color === 'none' ? undefined : form.color }
        conns.push(conn)
        return conn
      },
      'schema.tables': () => ({ tables: [] })
    }
  })
  const view = await mount(panel, { host })
  await view.press({ text: 'New connection' })
  await view.type({ label: 'Import from URL' }, 'postgresql://me:pw@db.neon.tech/app?sslmode=require')
  await view.press({ text: 'Import' })
  assert.equal(view.valueOf({ label: 'Host' }), 'db.neon.tech')
  await view.toggle({ label: 'SSL' })
  assert.equal(view.valueOf({ label: 'Enable SSL' }), true)

  await view.press({ text: 'Test' })
  assert.ok(view.find({ text: /Connected: PostgreSQL 18.7/ }))

  await view.select({ label: 'Color' }, 'danger')
  await view.type({ label: 'Connection name' }, 'Forma prod')
  await view.press({ text: 'Save' })
  assert.equal((saved[0] as { color: string }).color, 'danger')
  assert.ok(view.find({ label: 'Back to connections' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
