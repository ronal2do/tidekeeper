// Runs src/worker.ts's activate(orca) over a mock host, against a real SQLite file in a temp folder.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import { parseEnv, redact } from './discover'
import * as main from './worker'

let dir = ''

async function workspaceWithDb(): Promise<string> {
  dir = mkdtempSync(join(tmpdir(), 'tidekeeper-'))
  const { DatabaseSync } = (await import('node:sqlite')) as any
  const db = new DatabaseSync(join(dir, 'dev.db'))
  db.exec(`CREATE TABLE pods (id INTEGER PRIMARY KEY, name TEXT, size INTEGER);
           INSERT INTO pods (name, size) VALUES ('J', 25), ('K', 16), ('L', 34);
           CREATE VIEW big_pods AS SELECT * FROM pods WHERE size > 20;`)
  db.close()
  writeFileSync(
    join(dir, '.env'),
    ['# local', 'DATABASE_URL="file:./dev.db"', 'REPLICA_URL=postgres://me:hunter2@db.local:5432/app # ro', 'PORT=3000'].join('\n')
  )
  return dir
}

function hostFor(path: string) {
  return mockHost({
    results: {
      'workspace.readContext': { workspaceId: 'w1', branch: 'main', displayName: 'app', terminals: [] },
      'workspace.list': {
        workspaces: [{ id: 'w1', kind: 'worktree', name: 'app', path, branch: 'main', hostId: 'local' }],
        truncated: false
      }
    }
  })
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

test('parses .env lines and hides passwords', () => {
  assert.deepEqual(parseEnv('export A="x y" # c\nB=1 # note\n#C=2\nD=\'q\''), { A: 'x y', B: '1', D: 'q' })
  assert.equal(redact('postgres://me:hunter2@db.local:5432/app?sslmode=require'), 'me@db.local:5432/app')
})

test('finds the workspace databases from .env without listing the file twice', async () => {
  const worker = await mountWorker(main, { host: hostFor(await workspaceWithDb()) })
  const list = await worker.request('conn.list')
  assert.equal(list.workspace?.name, 'app')
  assert.deepEqual(
    list.detected.map((c) => [c.name, c.kind, c.detail]),
    [
      ['DATABASE_URL (.env)', 'sqlite', 'dev.db'],
      ['REPLICA_URL (.env)', 'postgres', 'me@db.local:5432/app']
    ]
  )
  assert.ok(!JSON.stringify(list).includes('hunter2'))
  await worker.deactivate()
})

test('lists, previews and queries SQLite read-only', async () => {
  const worker = await mountWorker(main, { host: hostFor(await workspaceWithDb()) })
  const { detected } = await worker.request('conn.list')
  const id = detected[0].id

  const { tables } = await worker.request('schema.tables', { id })
  assert.deepEqual(tables, [
    { schema: 'main', name: 'big_pods', kind: 'view' },
    { schema: 'main', name: 'pods', kind: 'table' }
  ])

  const page = await worker.request('table.preview', { id, schema: 'main', table: 'pods', limit: 2 })
  assert.deepEqual(page.columns, ['id', 'name', 'size'])
  assert.deepEqual(page.rows, [[1, 'J', 25], [2, 'K', 16]])
  assert.equal(page.truncated, true)

  const rest = await worker.request('table.preview', { id, schema: 'main', table: 'pods', limit: 2, offset: 2 })
  assert.deepEqual(rest.rows, [[3, 'L', 34]])
  assert.equal(rest.truncated, false)

  const q = await worker.request('query.run', { id, sql: 'SELECT name FROM big_pods ORDER BY size DESC;' })
  assert.deepEqual(q.rows, [['L'], ['J']])

  await assert.rejects(worker.request('query.run', { id, sql: "DELETE FROM pods WHERE name = 'J'" }), /Allow writes/)
  const del = await worker.request('query.run', { id, sql: "DELETE FROM pods WHERE name = 'J'", allowWrite: true })
  assert.equal(del.rowCount, 1)

  assert.equal((await worker.request('conn.test', { id })).ok, true)
  await worker.deactivate()
})

test('saves a connection with its URL in secrets only', async () => {
  const host = hostFor(await workspaceWithDb())
  const worker = await mountWorker(main, { host })
  const conn = await worker.request('conn.save', { name: 'Staging', url: 'postgres://me:hunter2@stg:5432/app' })
  assert.equal(conn.detail, 'me@stg:5432/app')
  const data = host.data()
  assert.ok(!JSON.stringify(data.storage).includes('hunter2'))
  assert.equal(data.secrets?.[`url-${conn.id.replace(":", "-")}`], 'postgres://me:hunter2@stg:5432/app')
  assert.deepEqual(worker.posts, [{ event: 'conn.changed', payload: { count: 1 } }])

  await worker.request('conn.remove', { id: conn.id })
  assert.deepEqual((await worker.request('conn.list')).saved, [])
  await worker.deactivate()
})
