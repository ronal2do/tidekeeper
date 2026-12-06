// No build step: Orca strips the types and compiles the JSX when the panel loads.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Checkbox,
  Collapsible,
  derived,
  Heading,
  IconButton,
  Input,
  List,
  ListItem,
  on,
  plugin,
  RadioGroup,
  read,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Switch,
  Table,
  Text,
  update,
  type PanelContext,
  type TableColumn,
  type TableRow
} from 'orca'
import { emptyForm } from './form-defaults'
import type { Connection, ConnectionForm, QueryResult, TableRef, Tone } from './types'

type Listing = {
  saved: Connection[]
  detected: Connection[]
  workspace: { name: string; path: string } | null
}
/** What the results grid shows: a query, or a table page by page. */
type Shown = { title: string; result: QueryResult; preview?: { schema: string; table: string } }

const PAGE = 100

const listing = atom<Listing | null>(null)
const listError = atom<string | null>(null)
/** The open connection, per workspace: a detected one only exists in its own workspace. */
const selectedId = atom<string | null>('selected', null, { persist: 'workspace' })
const tables = atom<TableRef[] | null>(null)
const tableFilter = atom('')
const shown = atom<Shown | null>(null)
const running = atom(false)
const runError = atom<string | null>(null)
const testResult = atom<{ ok: boolean; message: string } | null>(null)
/** The connection form while it is open: a new connection, or the saved one `id` names. */
const editing = atom<{ id?: string; form: ConnectionForm; hasPassword: boolean } | null>(null)
const importUrl = atom('')
const formNote = atom<{ ok: boolean; message: string } | null>(null)
const formBusy = atom(false)

const COLORS: { value: Tone | 'none'; label: string; dot: string }[] = [
  { value: 'none', label: 'None', dot: '' },
  { value: 'accent', label: 'Blue', dot: '🔵' },
  { value: 'success', label: 'Green', dot: '🟢' },
  { value: 'warning', label: 'Yellow', dot: '🟡' },
  { value: 'danger', label: 'Red (production)', dot: '🔴' }
]
const dot = (c: Connection) => COLORS.find((x) => x.value === c.color)?.dot ?? ''

const selected = derived(() => {
  const l = read(listing)
  const id = read(selectedId)
  return l && id ? [...l.detected, ...l.saved].find((c) => c.id === id) ?? null : null
})

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function refresh(): Promise<void> {
  try {
    set(listing, await plugin.request('conn.list'))
    set(listError, null)
  } catch (error) {
    set(listError, message(error))
  }
}

async function loadTables(): Promise<void> {
  const conn = read(selected)
  if (!conn || conn.unsupported) return
  set(tables, null)
  try {
    set(tables, (await plugin.request('schema.tables', { id: conn.id })).tables)
  } catch (error) {
    set(tables, [])
    set(runError, message(error))
  }
}

function open(conn: Connection): void {
  set(selectedId, conn.id)
  set(shown, null)
  set(runError, null)
  set(testResult, null)
  set(tableFilter, '')
  void loadTables()
}

function close(): void {
  set(selectedId, null)
  set(tables, null)
  set(shown, null)
  set(runError, null)
  set(testResult, null)
}

async function preview(ref: TableRef, offset = 0): Promise<void> {
  const conn = read(selected)
  if (!conn || read(running)) return
  set(running, true)
  set(runError, null)
  try {
    const page = await plugin.request('table.preview', {
      id: conn.id,
      schema: ref.schema,
      table: ref.name,
      limit: PAGE,
      offset
    })
    const before = read(shown)
    const result =
      offset > 0 && before?.preview ? { ...page, rows: [...before.result.rows, ...page.rows], rowCount: before.result.rowCount + page.rowCount } : page
    set(shown, { title: ref.schema === 'main' || ref.schema === 'public' ? ref.name : `${ref.schema}.${ref.name}`, result, preview: { schema: ref.schema, table: ref.name } })
  } catch (error) {
    set(runError, message(error))
  } finally {
    set(running, false)
  }
}

async function testConn(): Promise<void> {
  const conn = read(selected)
  if (!conn) return
  set(testResult, null)
  const answer = await plugin.request('conn.test', { id: conn.id })
  set(testResult, { ok: answer.ok, message: answer.ok ? `${answer.message} · ${answer.ms} ms` : answer.message })
}

function patch(p: Partial<ConnectionForm>): void {
  update(editing, (e) => (e ? { ...e, form: { ...e.form, ...p } } : e))
  set(formNote, null)
}

function startNew(): void {
  set(editing, { form: emptyForm(), hasPassword: false })
  set(importUrl, '')
  set(formNote, null)
}

async function startEdit(id: string): Promise<void> {
  try {
    const { form, hasPassword } = await plugin.request('conn.get', { id })
    set(editing, { id, form, hasPassword })
    set(importUrl, '')
    set(formNote, null)
  } catch (error) {
    set(testResult, { ok: false, message: message(error) })
  }
}

async function importFromUrl(): Promise<void> {
  const url = read(importUrl).trim()
  if (!url) return
  try {
    const { form } = await plugin.request('conn.parseUrl', { url })
    patch(form)
    set(importUrl, '')
    set(formNote, { ok: true, message: 'Filled in from the URL.' })
  } catch (error) {
    set(formNote, { ok: false, message: message(error) })
  }
}

async function testForm(): Promise<void> {
  const e = read(editing)
  if (!e || read(formBusy)) return
  set(formBusy, true)
  try {
    const answer = await plugin.request('conn.testForm', e.id ? { form: e.form, id: e.id } : { form: e.form })
    set(formNote, { ok: answer.ok, message: answer.ok ? `Connected: ${answer.message} · ${answer.ms} ms` : answer.message })
  } finally {
    set(formBusy, false)
  }
}

async function saveForm(): Promise<void> {
  const e = read(editing)
  if (!e || read(formBusy)) return
  set(formBusy, true)
  try {
    const conn = await plugin.request('conn.save', e.id ? { id: e.id, form: e.form } : { form: e.form })
    set(editing, null)
    await refresh()
    open(conn)
  } catch (error) {
    set(formNote, { ok: false, message: message(error) })
  } finally {
    set(formBusy, false)
  }
}

async function remove(): Promise<void> {
  const conn = read(selected)
  if (!conn || conn.source !== 'saved') return
  await plugin.request('conn.remove', { id: conn.id })
  close()
  await refresh()
}

/** Runs once before the first render; what it pushes to `subscriptions` ends with the panel. */
export function setup(ctx: PanelContext): void {
  const reload = () => void refresh().then(() => void (read(selected) && loadTables()))
  reload()
  // Fires when focus moves to another workspace or its terminals change.
  ctx.subscriptions.push(on('workspace.changed', reload))
  ctx.subscriptions.push(plugin.on('conn.changed', () => void refresh()))
}

function ConnectionItem({ conn }: { conn: Connection }) {
  return (
    <ListItem
      icon="database"
      title={dot(conn) ? `${dot(conn)} ${conn.name}` : conn.name}
      description={[conn.readOnly ? 'read-only' : '', conn.detail, conn.unsupported ?? ''].filter(Boolean).join(' · ')}
      disabled={Boolean(conn.unsupported)}
      onPress={() => open(conn)}
    />
  )
}

function Connections() {
  const l = read(listing)
  const err = read(listError)
  if (err) return <Callout tone="danger" title="Tidekeeper's worker failed">{err}</Callout>
  if (!l) return <Spinner label="Looking for databases" />
  return (
    <Stack gap="md">
      <Card
        title={l.workspace ? `In ${l.workspace.name}` : 'This workspace'}
        description={l.workspace ? 'Found in .env files and SQLite files' : undefined}
      >
        {l.detected.length ? (
          <List label="Databases in this workspace">
            {l.detected.map((c) => (
              <ConnectionItem conn={c} />
            ))}
          </List>
        ) : (
          <Text muted size="sm">
            {l.workspace
              ? 'No DATABASE_URL or SQLite file here yet.'
              : 'Focus a workspace on this machine to find its databases.'}
          </Text>
        )}
      </Card>
      <Card title="Saved">
        {l.saved.length ? (
          <List label="Saved connections">
            {l.saved.map((c) => (
              <ConnectionItem conn={c} />
            ))}
          </List>
        ) : (
          <Text muted size="sm">
            Nothing saved yet.
          </Text>
        )}
      </Card>
      <Button icon="add" onPress={startNew}>
        New connection
      </Button>
    </Stack>
  )
}

function TablesTab({ conn }: { conn: Connection }) {
  const all = read(tables)
  const filter = read(tableFilter).toLowerCase()
  if (!all) return <Spinner label="Reading tables" />
  const visible = filter ? all.filter((t) => `${t.schema}.${t.name}`.toLowerCase().includes(filter)) : all
  const showSchema = conn.kind === 'postgres' && new Set(all.map((t) => t.schema)).size > 1
  const columns: TableColumn[] = [
    { key: 'name', label: 'Table' },
    ...(showSchema ? [{ key: 'schema', label: 'Schema', width: 'sm' as const }] : []),
    { key: 'kind', label: 'Kind', width: 'xs' }
  ]
  const rows: TableRow[] = visible.map((t) => ({
    key: `${t.schema}.${t.name}`,
    cells: { name: t.name, schema: t.schema, kind: t.kind }
  }))
  return (
    <Stack gap="sm">
      <Input
        label="Filter tables"
        labelHidden
        type="search"
        placeholder={`Filter ${all.length} tables`}
        value={read(tableFilter)}
        onChange={(v) => set(tableFilter, v)}
      />
      <Table
        label="Tables"
        columns={columns}
        rows={rows}
        selectionMode="single"
        maxHeight="sm"
        emptyText={all.length ? 'No table matches' : 'No tables'}
        onSelectionChange={({ keys }) => {
          const ref = visible.find((t) => `${t.schema}.${t.name}` === keys[0])
          if (ref) void preview(ref)
        }}
      />
    </Stack>
  )
}

function Results() {
  const s = read(shown)
  const err = read(runError)
  const busy = read(running)
  if (err) return <Callout tone="danger" title="The database refused it">{err}</Callout>
  if (!s) return busy ? <Spinner label="Running" /> : null
  const { result } = s
  if (!result.columns.length) {
    return (
      <Callout tone="success" title={result.command || 'Done'}>
        {`${result.rowCount} row${result.rowCount === 1 ? '' : 's'} affected · ${result.ms} ms`}
      </Callout>
    )
  }
  const columns: TableColumn[] = result.columns.map((label, i) => ({ key: `c${i}`, label, minWidth: 'sm' }))
  const rows: TableRow[] = result.rows.map((r, i) => ({
    key: String(i),
    cells: Object.fromEntries(r.map((v, j) => [`c${j}`, v]))
  }))
  const page = s.preview
  return (
    <Stack gap="xs">
      <Row justify="between">
        <Text weight="semibold" truncate>
          {s.title}
        </Text>
        <Text muted size="xs">
          {`${result.rows.length}${result.truncated ? '+' : ''} rows · ${result.ms} ms`}
        </Text>
      </Row>
      <Table
        label={`Rows of ${s.title}`}
        columns={columns}
        rows={rows}
        maxHeight="lg"
        loading={busy}
        hasMore={Boolean(page) && result.truncated}
        onLoadMore={() =>
          page && void preview({ schema: page.schema, name: page.table, kind: 'table' }, result.rows.length)
        }
      />
      {!page && result.truncated ? (
        <Text muted size="xs">
          {`Showing the first ${result.rows.length} rows. Add a LIMIT or a WHERE to narrow it.`}
        </Text>
      ) : null}
    </Stack>
  )
}

function Workbench({ conn }: { conn: Connection }) {
  const test = read(testResult)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Row gap="xs">
          <IconButton icon="collapse" label="Back to connections" onPress={close} />
          <Text weight="semibold" truncate>
            {conn.name}
          </Text>
          <Badge tone={conn.color ?? 'accent'}>{conn.kind}</Badge>
          {conn.readOnly ? <Badge tone="neutral">read-only</Badge> : null}
        </Row>
        <Row gap="xs">
          <IconButton icon="check" label="Test connection" onPress={testConn} />
          {conn.source === 'saved' ? (
            <IconButton icon="edit" label="Edit connection" onPress={() => startEdit(conn.id)} />
          ) : null}
          {conn.source === 'saved' ? (
            <IconButton icon="delete" label="Remove saved connection" tone="danger" onPress={remove} />
          ) : null}
        </Row>
      </Row>
      <Text muted size="xs" truncate>
        {conn.detail}
      </Text>
      {test ? (
        <Text tone={test.ok ? 'success' : 'danger'} size="xs">
          {test.message}
        </Text>
      ) : null}
      <TablesTab conn={conn} />
      <Text muted size="xs">
        Write SQL with highlighting in the Tidekeeper SQL panel, or in any .sql file.
      </Text>
      <Results />
    </Stack>
  )
}

const TYPES = [
  { value: 'postgres', label: 'Postgres' },
  { value: 'sqlite', label: 'SQLite' },
  { value: 'mysql', label: 'MySQL (coming)', disabled: true },
  { value: 'mariadb', label: 'MariaDB (coming)', disabled: true },
  { value: 'cockroach', label: 'CockroachDB (coming)', disabled: true },
  { value: 'sqlserver', label: 'SQL Server (coming)', disabled: true }
]

/** Beekeeper's New Connection form, in the sidebar. */
function ConnectionEditor() {
  const e = read(editing)!
  const f = e.form
  const note = read(formNote)
  const busy = read(formBusy)
  const keep = e.hasPassword ? 'Saved; leave blank to keep it' : ''
  return (
    <Stack gap="md">
      <Row gap="xs">
        <IconButton icon="collapse" label="Back" onPress={() => set(editing, null)} />
        <Heading level={3}>{e.id ? 'Edit connection' : 'New connection'}</Heading>
      </Row>
      <Select
        label="Connection type"
        value={f.kind}
        options={TYPES}
        onChange={(v) => patch({ kind: v as ConnectionForm['kind'] })}
      />
      {f.kind === 'postgres' ? (
        <Stack gap="md">
          <Row gap="xs" align="end">
            <Input
              label="Import from URL"
              type="password"
              placeholder="postgresql://user:pass@host/db?sslmode=require"
              value={read(importUrl)}
              onChange={(v) => set(importUrl, v)}
              onSubmit={importFromUrl}
            />
            <Button variant="outline" onPress={importFromUrl}>
              Import
            </Button>
          </Row>
          <RadioGroup
            label="Connection mode"
            orientation="horizontal"
            value={f.mode}
            options={[
              { value: 'host', label: 'Host and port' },
              { value: 'url', label: 'URL' }
            ]}
            onChange={(v) => patch({ mode: v as ConnectionForm['mode'] })}
          />
          {f.mode === 'host' ? (
            <Stack gap="sm">
              <Input label="Host" value={f.host} onChange={(v) => patch({ host: v })} />
              <Input label="Port" value={f.port} onChange={(v) => patch({ port: v })} />
              <Input label="User" value={f.user} onChange={(v) => patch({ user: v })} />
              <Input label="Password" type="password" placeholder={keep} value={f.password} onChange={(v) => patch({ password: v })} />
              <Input label="Default database" placeholder="postgres" value={f.database} onChange={(v) => patch({ database: v })} />
              <Collapsible
                title="SSL"
                description={f.ssl ? (f.rejectUnauthorized ? 'On, verifying the certificate' : 'On, trusting any certificate') : 'Off'}
              >
                <Stack gap="sm">
                  <Switch label="Enable SSL" checked={f.ssl} onChange={(v) => patch({ ssl: v })} />
                  <Checkbox
                    label="Reject unauthorized"
                    description="Refuse a certificate no trusted CA signed. Turn off only for self-signed servers you trust."
                    checked={f.rejectUnauthorized}
                    disabled={!f.ssl}
                    onChange={(v) => patch({ rejectUnauthorized: v })}
                  />
                  <Input
                    label="CA certificate (optional)"
                    placeholder="C:\certs\ca.pem"
                    value={f.ca}
                    disabled={!f.ssl}
                    onChange={(v) => patch({ ca: v })}
                  />
                </Stack>
              </Collapsible>
            </Stack>
          ) : (
            <Input
              label="URL"
              type="password"
              placeholder={keep || 'postgres://user:pass@host:5432/db'}
              value={f.url}
              onChange={(v) => patch({ url: v })}
            />
          )}
        </Stack>
      ) : (
        <Input label="Database file" placeholder="C:\path\app.db" value={f.file} onChange={(v) => patch({ file: v })} />
      )}
      <Checkbox
        label="Read-only mode"
        description="Tidekeeper refuses writes on this connection, whatever Allow writes says."
        checked={f.readOnly}
        onChange={(v) => patch({ readOnly: v })}
      />
      <Select
        label="Color"
        value={f.color}
        options={COLORS.map(({ value, label }) => ({ value, label }))}
        onChange={(v) => patch({ color: v as ConnectionForm['color'] })}
      />
      <Input label="Connection name" placeholder="Staging" value={f.name} onChange={(v) => patch({ name: v })} />
      {note ? (
        <Text tone={note.ok ? 'success' : 'danger'} size="sm">
          {note.message}
        </Text>
      ) : null}
      <Row justify="between">
        <Text muted size="xs">
          Kept in Orca's encrypted secrets.
        </Text>
        <Row gap="xs">
          <Button variant="outline" disabled={busy} onPress={testForm}>
            Test
          </Button>
          <Button icon="check" disabled={busy} onPress={saveForm}>
            Save
          </Button>
        </Row>
      </Row>
    </Stack>
  )
}

export default function Panel() {
  const conn = read(selected)
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>Tidekeeper</Heading>
        <IconButton icon="refresh" label="Look again" variant="ghost" onPress={refresh} />
      </Row>
      {read(editing) ? (
        <ConnectionEditor />
      ) : conn ? (
        <Workbench conn={conn} />
      ) : read(selectedId) && !read(listing) ? (
        <Spinner label="Opening" />
      ) : (
        <Connections />
      )}
    </Stack>
  )
}

