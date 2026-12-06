// Runs src/worker.ts's activate(orca) over a mock host, against a real SQLite file in a temp folder.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, mockHost, mountWorker, test } from 'orca/testing'
import { parseEnv, redact } from './discover'
import { describe as describeTarget, emptyForm, formFromTarget, formFromUrl, targetFromForm } from './forms'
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

test('imports a URL into the host-and-port fields', () => {
  assert.deepEqual(formFromUrl('postgresql://me:p%40ss@db.neon.tech/app?sslmode=require&channel_binding=require'), {
    kind: 'postgres',
    mode: 'host',
    host: 'db.neon.tech',
    port: '5432',
    user: 'me',
    password: 'p@ss',
    database: 'app',
    ssl: true,
    rejectUnauthorized: true
  })
  assert.equal(formFromUrl('postgres://localhost/app?sslmode=disable').ssl, false)
})

const secretOf = (host: ReturnType<typeof mockHost>, id: string) => String(host.data().secrets?.[`url-${id.replace(':', '-')}`] ?? '')

test('saves a connection with its password in secrets only, and edits it without retyping', async () => {
  const host = hostFor(await workspaceWithDb())
  const worker = await mountWorker(main, { host })
  const form = { ...emptyForm(), name: 'Staging', host: 'stg', user: 'me', password: 'hunter2', database: 'app', ssl: true, color: 'red' as const, icon: '🏭' }
  const conn = await worker.request('conn.save', { form })
  assert.equal(conn.detail, 'me@stg:5432/app · SSL')
  assert.equal(conn.color, 'red')
  assert.equal(conn.icon, '🏭')
  assert.ok(!JSON.stringify(host.data().storage).includes('hunter2'))
  assert.equal(JSON.parse(secretOf(host, conn.id)).password, 'hunter2')
  assert.deepEqual(worker.posts, [{ event: 'conn.changed', payload: { count: 1 } }])

  // The form comes back without the password; saving it blank keeps the saved one.
  const { form: loaded, hasPassword } = await worker.request('conn.get', { id: conn.id })
  assert.equal(loaded.password, '')
  assert.equal(hasPassword, true)
  const edited = await worker.request('conn.save', { id: conn.id, form: { ...loaded, database: 'app2', readOnly: true } })
  assert.equal(edited.id, conn.id)
  assert.equal(edited.readOnly, true)
  assert.equal(JSON.parse(secretOf(host, conn.id)).password, 'hunter2')
  assert.equal((await worker.request('conn.list')).saved.length, 1)

  await worker.request('conn.remove', { id: conn.id })
  assert.deepEqual((await worker.request('conn.list')).saved, [])
  await worker.deactivate()
})

test('opens connections saved as bare URLs before the form', async () => {
  const path = await workspaceWithDb()
  const host = mockHost({
    storage: { connections: [{ id: 'saved:old', name: 'Old', kind: 'sqlite', detail: 'dev.db', source: 'saved' }] },
    secrets: { 'url-saved-old': `file:${join(path, 'dev.db')}` }
  })
  const worker = await mountWorker(main, { host })
  assert.equal((await worker.request('conn.test', { id: 'saved:old' })).ok, true)
  const { form } = await worker.request('conn.get', { id: 'saved:old' })
  assert.equal(form.kind, 'sqlite')
  await worker.deactivate()
})

test('refuses writes on a read-only connection even with Allow writes on', async () => {
  const path = await workspaceWithDb()
  const worker = await mountWorker(main, { host: hostFor(path) })
  const conn = await worker.request('conn.save', {
    form: { ...emptyForm(), kind: 'sqlite', file: join(path, 'dev.db'), readOnly: true }
  })
  await assert.rejects(
    worker.request('query.run', { id: conn.id, sql: 'DELETE FROM pods', allowWrite: true }),
    /read-only mode/
  )
  assert.equal((await worker.request('query.run', { id: conn.id, sql: 'SELECT count(*) FROM pods' })).rows[0][0], 3)
  await worker.deactivate()
})

test('filters and sorts a preview, and keeps long values whole when asked', async () => {
  const path = await workspaceWithDb()
  const worker = await mountWorker(main, { host: hostFor(path) })
  const id = (await worker.request('conn.list')).detected[0].id
  const sorted = await worker.request('table.preview', { id, schema: 'main', table: 'pods', where: 'size > 20', orderBy: { column: 'size', desc: true } })
  assert.deepEqual(sorted.rows.map((r) => r[1]), ['L', 'J'])
  await assert.rejects(worker.request('table.preview', { id, schema: 'main', table: 'pods', where: 'nope = 1' }), /no such column/)

  const long = 'x'.repeat(1000)
  await worker.request('query.run', { id, sql: `UPDATE pods SET name = '${long}' WHERE id = 1`, allowWrite: true })
  const clipped = await worker.request('table.preview', { id, schema: 'main', table: 'pods', limit: 1 })
  assert.ok(String(clipped.rows[0][1]).length < 500)
  const whole = await worker.request('table.preview', { id, schema: 'main', table: 'pods', limit: 1, full: true })
  assert.equal(whole.rows[0][1], long)
  await worker.deactivate()
})

test('pages a SELECT for export and refuses anything else', async () => {
  const worker = await mountWorker(main, { host: hostFor(await workspaceWithDb()) })
  const id = (await worker.request('conn.list')).detected[0].id
  const first = await worker.request('query.page', { id, sql: 'SELECT name FROM pods ORDER BY id;', limit: 2, offset: 0 })
  assert.deepEqual(first.rows, [['J'], ['K']])
  assert.equal(first.truncated, true)
  const last = await worker.request('query.page', { id, sql: 'SELECT name FROM pods ORDER BY id', limit: 2, offset: 2 })
  assert.deepEqual(last.rows, [['L']])
  assert.equal(last.truncated, false)
  await assert.rejects(worker.request('query.page', { id, sql: 'DELETE FROM pods', limit: 2, offset: 0 }), /Only a SELECT/)
  await worker.deactivate()
})

test('reads a SQLite table structure', async () => {
  const worker = await mountWorker(main, { host: hostFor(await workspaceWithDb()) })
  const id = (await worker.request('conn.list')).detected[0].id
  const s = await worker.request('table.structure', { id, schema: 'main', table: 'pods' })
  assert.deepEqual(
    s.columns.map((c) => [c.name, c.type, c.pk]),
    [
      ['id', 'INTEGER', true],
      ['name', 'TEXT', false],
      ['size', 'INTEGER', false]
    ]
  )
  assert.match(s.ddl, /^CREATE TABLE pods/)
  await worker.deactivate()
})

test('imports a batch in one transaction, or none of it', async () => {
  const worker = await mountWorker(main, { host: hostFor(await workspaceWithDb()) })
  const id = (await worker.request('conn.list')).detected[0].id
  const done = await worker.request('table.import', { id, schema: 'main', table: 'pods', columns: ['name', 'size'], rows: [['M', '5'], ['N', null]] })
  assert.equal(done.inserted, 2)
  // id 1 exists: the whole batch rolls back, M2 included.
  await assert.rejects(
    worker.request('table.import', { id, schema: 'main', table: 'pods', columns: ['id', 'name'], rows: [['99', 'M2'], ['1', 'dup']] }),
    /UNIQUE|constraint/i
  )
  const count = await worker.request('query.run', { id, sql: 'SELECT count(*), sum(name = \'M2\') FROM pods' })
  assert.deepEqual(count.rows[0], [5, 0])
  await worker.deactivate()
})

test('imports MySQL, CockroachDB and SQL Server URLs', () => {
  assert.deepEqual(formFromUrl('mysql://app:pw@db.local/shop?ssl-mode=REQUIRED'), {
    kind: 'mysql', mode: 'host', host: 'db.local', port: '3306', user: 'app', password: 'pw', database: 'shop', ssl: true, rejectUnauthorized: false
  })
  assert.equal(formFromUrl('cockroachdb://root@crdb:26257/defaultdb?sslmode=verify-full').kind, 'cockroach')
  assert.deepEqual(formFromUrl('sqlserver://sql.local:1433;database=erp;user=sa;password={p;w};encrypt=true;trustServerCertificate=true'), {
    kind: 'mssql', mode: 'host', host: 'sql.local', port: '1433', user: 'sa', password: 'p;w', database: 'erp', ssl: true, rejectUnauthorized: false
  })
})

test('builds an SSH tunnel with a bastion, and keeps saved SSH passwords on edit', () => {
  const form = {
    ...emptyForm(), kind: 'mysql' as const, host: 'localhost', port: '3306', user: 'app', password: 'pw',
    ssh: true, sshHost: 'db-box', sshUser: 'ubuntu', sshAuth: 'password' as const, sshPassword: 'ssh-pw',
    bastion: true, bastionHost: 'jump', bastionUser: 'ops', bastionAuth: 'key' as const, bastionKeyPath: '~/.ssh/jump'
  }
  const t = targetFromForm(form)
  assert.deepEqual(t.ssh, {
    host: 'db-box', port: 22, user: 'ubuntu', auth: 'password', password: 'ssh-pw',
    bastion: { host: 'jump', port: 22, user: 'ops', auth: 'key', keyPath: '~/.ssh/jump' }
  })
  assert.equal(describeTarget(t), 'app@localhost:3306/ · via jump → db-box')
  const back = formFromTarget({ id: 'saved:1', name: 'x', kind: 'mysql', detail: '', source: 'saved' }, t)
  assert.equal(back.sshPassword, '')
  assert.equal(targetFromForm(back, t).ssh?.password, 'ssh-pw')
  assert.throws(() => targetFromForm({ ...form, mode: 'url', url: 'mysql://a@b/c' }), /Host and port/)
  assert.throws(() => targetFromForm({ ...form, kind: 'mssql', mode: 'url', url: 'mysql://a@b/c', ssh: false }), /SQL Server URL starting with sqlserver/)
})

test('applies staged edits in one transaction, writes them as SQL, and reads foreign keys', async () => {
  const worker = await mountWorker(main, { host: hostFor(await workspaceWithDb()) })
  const id = (await worker.request('conn.list')).detected[0].id
  await worker.request('query.run', { id, sql: 'CREATE TABLE calves (id INTEGER PRIMARY KEY, pod_id INTEGER REFERENCES pods)', allowWrite: true })
  const s = await worker.request('table.structure', { id, schema: 'main', table: 'calves' })
  assert.deepEqual(s.foreignKeys.map((k) => [k.columns, k.refTable, k.refColumns]), [[['pod_id'], 'pods', ['id']]])

  const edits = [
    { op: 'update' as const, key: { id: 1 }, set: { name: "O'Hara", size: '30' } },
    { op: 'insert' as const, values: { name: 'Q', size: null } },
    { op: 'delete' as const, key: { id: 2 } }
  ]
  const dry = await worker.request('table.apply', { id, schema: 'main', table: 'pods', edits, dryRun: true })
  assert.equal(dry.sql, `UPDATE "pods" SET "name" = 'O''Hara', "size" = '30' WHERE "id" = 1;\nINSERT INTO "pods" ("name", "size") VALUES ('Q', NULL);\nDELETE FROM "pods" WHERE "id" = 2;`)
  assert.equal((await worker.request('table.apply', { id, schema: 'main', table: 'pods', edits })).affected, 3)
  const rows = await worker.request('query.run', { id, sql: 'SELECT name FROM pods ORDER BY id' })
  assert.deepEqual(rows.rows.map((r) => r[0]), ["O'Hara", 'L', 'Q'])

  // A key that no longer matches rolls everything back.
  await assert.rejects(
    worker.request('table.apply', { id, schema: 'main', table: 'pods', edits: [{ op: 'update', key: { id: 1 }, set: { name: 'x' } }, { op: 'delete', key: { id: 99 } }] }),
    /touched 0 rows/
  )
  assert.equal((await worker.request('query.run', { id, sql: 'SELECT name FROM pods WHERE id = 1' })).rows[0][0], "O'Hara")
  await worker.deactivate()
})

test('changes a SQLite schema: create, add, rename, index, drop', async () => {
  const worker = await mountWorker(main, { host: hostFor(await workspaceWithDb()) })
  const id = (await worker.request('conn.list')).detected[0].id
  const created = await worker.request('schema.change', {
    id,
    schema: 'main',
    table: 'boats',
    changes: [
      {
        op: 'createTable',
        columns: [
          { name: 'id', type: 'INTEGER', nullable: false, default: null, pk: true, autoIncrement: true },
          { name: 'name', type: 'TEXT', nullable: false, default: "'MV'" }
        ]
      }
    ]
  })
  assert.equal(created.ran, 1)
  const plan = await worker.request('schema.change', {
    id,
    schema: 'main',
    table: 'boats',
    dryRun: true,
    changes: [
      { op: 'addColumn', column: { name: 'crew', type: 'INTEGER', nullable: true, default: null } },
      { op: 'renameColumn', from: 'name', to: 'title' },
      { op: 'addIndex', name: 'by_title', columns: ['title'], unique: true }
    ]
  })
  assert.deepEqual(plan, {
    statements: [
      'ALTER TABLE "boats" ADD COLUMN "crew" INTEGER',
      'ALTER TABLE "boats" RENAME COLUMN "name" TO "title"',
      'CREATE UNIQUE INDEX "by_title" ON "boats" ("title")'
    ],
    ran: 0
  })
  assert.equal((await worker.request('schema.change', { id, schema: 'main', table: 'boats', changes: [{ op: 'addColumn', column: { name: 'crew', type: 'INTEGER', nullable: true, default: null } }, { op: 'renameColumn', from: 'name', to: 'title' }] })).ran, 2)
  // A failing batch leaves nothing behind: SQLite runs DDL in the transaction.
  await assert.rejects(
    worker.request('schema.change', { id, schema: 'main', table: 'boats', changes: [{ op: 'addColumn', column: { name: 'x', type: 'TEXT', nullable: true, default: null } }, { op: 'dropColumn', name: 'nope' }] }),
    /nothing was changed/
  )
  const s = await worker.request('table.structure', { id, schema: 'main', table: 'boats' })
  assert.deepEqual(s.columns.map((c) => c.name), ['id', 'title', 'crew'])
  await worker.request('schema.change', { id, schema: 'main', table: 'boats', changes: [{ op: 'dropTable' }] })
  assert.ok(!(await worker.request('schema.tables', { id })).tables.some((t) => t.name === 'boats'))
  await worker.deactivate()
})
