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
      'query.run': ({ sql }) => {
        if (/delete/i.test(sql)) throw new Error('attempt to write a readonly database (turn on "Allow writes" to run it)')
        return { columns: ['n'], rows: [[42]], rowCount: 1, truncated: false, ms: 1, command: 'SELECT' }
      }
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
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('runs a query and shows a refused write', async () => {
  const view = await mount(panel, { host: host() })
  await view.press({ label: 'DATABASE_URL (.env)' })
  await view.select({ label: 'Browse or query' }, 'query')

  await view.type({ label: 'SQL' }, 'SELECT 42 AS n', { replace: true })
  await view.press({ text: 'Run' })
  assert.deepEqual(view.rowsOf({ label: 'Rows of Query' }), ['0'])

  await view.type({ label: 'SQL' }, 'DELETE FROM pods', { replace: true })
  await view.press({ text: 'Run' })
  assert.ok(view.find({ label: 'The database refused it' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
