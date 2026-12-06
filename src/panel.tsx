// No build step: Orca strips the types and compiles the JSX when the panel loads.
import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  Collapsible,
  derived,
  Heading,
  IconButton,
  Input,
  List,
  ListItem,
  on,
  plugin,
  read,
  Row,
  set,
  Spinner,
  Stack,
  Switch,
  Tab,
  Table,
  Tabs,
  Text,
  Textarea,
  type PanelContext,
  type TableColumn,
  type TableRow
} from 'orca'
import type { Connection, QueryResult, TableRef } from './types'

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
const tab = atom('tab', 'tables', { persist: 'plugin' })
const tables = atom<TableRef[] | null>(null)
const tableFilter = atom('')
const sql = atom('sql', 'SELECT 1', { persist: 'workspace' })
const allowWrite = atom(false)
const shown = atom<Shown | null>(null)
const running = atom(false)
const runError = atom<string | null>(null)
const testResult = atom<{ ok: boolean; message: string } | null>(null)
const draftName = atom('')
const draftUrl = atom('')
const saveError = atom<string | null>(null)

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

async function runSql(): Promise<void> {
  const conn = read(selected)
  const text = read(sql).trim()
  if (!conn || !text || read(running)) return
  set(running, true)
  set(runError, null)
  try {
    const result = await plugin.request(
      'query.run',
      { id: conn.id, sql: text, limit: PAGE, allowWrite: read(allowWrite) },
      { timeoutMs: 90_000 }
    )
    set(shown, { title: 'Query', result })
  } catch (error) {
    set(runError, message(error))
  } finally {
    set(running, false)
  }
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

async function save(): Promise<void> {
  const url = read(draftUrl).trim()
  if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    set(saveError, 'Paste a URL such as postgres://user:pass@host:5432/db or file:C:/path/app.db')
    return
  }
  try {
    const conn = await plugin.request('conn.save', { name: read(draftName), url })
    set(draftName, '')
    set(draftUrl, '')
    set(saveError, null)
    await refresh()
    open(conn)
  } catch (error) {
    set(saveError, message(error))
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
      title={conn.name}
      description={conn.unsupported ? `${conn.detail} · ${conn.unsupported}` : conn.detail}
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
      <Collapsible title="Add a connection" defaultOpen={l.saved.length === 0 && l.detected.length === 0}>
        <Stack gap="sm">
          <Input label="Name" placeholder="Staging" value={read(draftName)} onChange={(v) => set(draftName, v)} />
          <Input
            label="URL"
            type="password"
            placeholder="postgres://user:pass@host:5432/db"
            value={read(draftUrl)}
            invalid={Boolean(read(saveError))}
            onChange={(v) => set(draftUrl, v)}
            onSubmit={save}
          />
          {read(saveError) ? (
            <Text tone="danger" size="xs">
              {read(saveError)}
            </Text>
          ) : null}
          <Row justify="between">
            <Text muted size="xs">
              Kept in Orca's encrypted secrets.
            </Text>
            <Button icon="add" onPress={save}>
              Save
            </Button>
          </Row>
        </Stack>
      </Collapsible>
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

function QueryTab() {
  return (
    <Stack gap="sm">
      <Textarea
        label="SQL"
        labelHidden
        rows={6}
        value={read(sql)}
        onChange={(v) => set(sql, v)}
        onSubmit={runSql}
      />
      <Row justify="between">
        <Switch label="Allow writes" checked={read(allowWrite)} onChange={(v) => set(allowWrite, v)} />
        <Button icon="play" disabled={read(running)} onPress={runSql}>
          Run
        </Button>
      </Row>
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
          <Badge tone="accent">{conn.kind}</Badge>
        </Row>
        <Row gap="xs">
          <IconButton icon="check" label="Test connection" onPress={testConn} />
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
      <Tabs label="Browse or query" value={read(tab)} onChange={(v) => set(tab, v)}>
        <Tab value="tables" label="Tables" icon="layers">
          <TablesTab conn={conn} />
        </Tab>
        <Tab value="query" label="Query" icon="code">
          <QueryTab />
        </Tab>
      </Tabs>
      <Results />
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
      {conn ? <Workbench conn={conn} /> : read(selectedId) && !read(listing) ? <Spinner label="Opening" /> : <Connections />}
    </Stack>
  )
}

