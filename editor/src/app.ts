// The Tidekeeper panel: the Connections view (list and the Beekeeper-style form), and the
// workbench a connection opens into, with Tables and Query tabs over one shared results grid.
// The Query tab's editor lives in main.ts; the two talk through `tk:*` window events.
import { DEFAULT_PORTS, emptyForm } from '../../src/form-defaults'
import type { Connection, ConnectionForm, QueryResult, TableRef, TableStructure, Tone } from '../../src/types'
import { appendRows, errorBox, h, message, resultTable, type Sort } from './dom'
import { autoMap, parseCsv, parseJsonRows, type Parsed } from './formats'
import { exportControl, showRowDetail } from './views'
import type { ConnectionEvent } from './main'

type View = 'connections' | 'workbench'
type Pane = 'tables' | 'query'
type Listing = { saved: Connection[]; detected: Connection[]; workspace: { name: string; path: string } | null }

const PAGE = 100
const LAST_PANE = 'panel.pane'

const URL_EXAMPLES: Record<ConnectionForm['kind'], string> = {
  postgres: 'postgresql://user:pass@host/db?sslmode=require',
  cockroach: 'postgresql://user:pass@host:26257/defaultdb?sslmode=verify-full',
  mysql: 'mysql://user:pass@host:3306/db',
  mariadb: 'mariadb://user:pass@host:3306/db',
  mssql: 'sqlserver://host:1433;database=db;user=sa;password=…;encrypt=true',
  sqlite: ''
}
const DATABASE_HINTS: Record<ConnectionForm['kind'], string> = {
  postgres: 'postgres',
  cockroach: 'defaultdb',
  mysql: 'optional',
  mariadb: 'optional',
  mssql: 'master',
  sqlite: ''
}

const COLORS: { value: Tone | 'none'; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'accent', label: 'Blue' },
  { value: 'success', label: 'Green' },
  { value: 'warning', label: 'Yellow' },
  { value: 'danger', label: 'Red (production)' }
]
const TYPES = [
  { value: 'postgres', label: 'Postgres' },
  { value: 'sqlite', label: 'SQLite' },
  { value: 'mysql', label: 'MySQL' },
  { value: 'mariadb', label: 'MariaDB' },
  { value: 'mssql', label: 'SQL Server' },
  { value: 'cockroach', label: 'CockroachDB' }
]

const $ = (id: string) => document.getElementById(id) as HTMLElement

let listing: Listing | null = null
let currentId: string | null = null
let tables: TableRef[] | null = null
let tablesError: string | null = null
let filter = ''

const all = () => (listing ? [...listing.detected, ...listing.saved] : [])
const current = () => all().find((c) => c.id === currentId)

// ---- Views ------------------------------------------------------------------------------------

function show(view: View): void {
  for (const section of Array.from(document.querySelectorAll<HTMLElement>('.view'))) {
    section.classList.toggle('active', section.id === `view-${view}`)
  }
}

function showPane(pane: Pane): void {
  for (const tab of Array.from(document.querySelectorAll<HTMLButtonElement>('.tabs button'))) {
    tab.setAttribute('aria-selected', String(tab.dataset.pane === pane))
  }
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('.pane'))) {
    el.classList.toggle('active', el.id === `pane-${pane}`)
  }
  void orca.storage.set(LAST_PANE, pane)
}

/** Opens a connection: the SQL view switches to it, and the workbench shows its tables. */
function select(conn: Connection): void {
  window.dispatchEvent(new CustomEvent('tk:select', { detail: { id: conn.id } }))
  currentId = conn.id
  testNote = null
  filter = ''
  void loadTables()
  renderHead()
  show('workbench')
}

function back(): void {
  renderConnections()
  show('connections')
}

// ---- Connections ------------------------------------------------------------------------------

async function loadListing(): Promise<void> {
  try {
    listing = await orca.plugin.request('conn.list')
    renderConnections()
  } catch (error) {
    $('view-connections').replaceChildren(errorBox(message(error)))
  }
}

function badge(text: string, tone: Tone | 'none' = 'none'): HTMLElement {
  return h('span', { class: `badge tone-${tone}` }, text)
}

function connectionRow(conn: Connection): HTMLElement {
  const actions =
    conn.source === 'saved'
      ? h(
          'span',
          { class: 'row-actions' },
          h('button', { class: 'icon', title: 'Edit', onclick: (e: Event) => (e.stopPropagation(), void editConnection(conn.id)) }, '✎'),
          h('button', { class: 'icon danger', title: 'Remove', onclick: (e: Event) => (e.stopPropagation(), confirmRemove(e.currentTarget as HTMLButtonElement, conn)) }, '✕')
        )
      : null
  return h(
    'button',
    {
      class: `conn${conn.id === currentId ? ' current' : ''}`,
      disabled: Boolean(conn.unsupported),
      title: conn.unsupported ?? conn.detail,
      onclick: () => select(conn)
    },
    h('span', { class: `dot tone-${conn.color ?? 'none'}` }),
    h(
      'span',
      { class: 'conn-text' },
      h('span', { class: 'conn-name' }, conn.name),
      h('span', { class: 'conn-detail' }, [conn.readOnly ? 'read-only' : '', conn.detail, conn.unsupported ?? ''].filter(Boolean).join(' · '))
    ),
    badge(conn.kind, conn.color ?? 'none'),
    actions
  )
}

/** Removing takes two presses: the first arms the button. */
function confirmRemove(button: HTMLButtonElement, conn: Connection): void {
  if (button.dataset.armed) {
    void orca.plugin.request('conn.remove', { id: conn.id }).then(() => {
      if (currentId === conn.id) currentId = null
      return loadListing()
    })
    return
  }
  button.dataset.armed = '1'
  button.textContent = 'Remove?'
  setTimeout(() => {
    delete button.dataset.armed
    button.textContent = '✕'
  }, 3000)
}

function renderConnections(): void {
  if (!listing) return
  const l = listing
  $('view-connections').replaceChildren(
    h(
      'div',
      { class: 'pad stack' },
      h(
        'div',
        { class: 'section' },
        h('div', { class: 'section-title' }, l.workspace ? `In ${l.workspace.name}` : 'This workspace'),
        l.detected.length
          ? h('div', { class: 'list' }, ...l.detected.map(connectionRow))
          : h('p', { class: 'muted' }, l.workspace ? 'No DATABASE_URL or SQLite file here yet.' : 'Focus a workspace on this machine to find its databases.')
      ),
      h(
        'div',
        { class: 'section' },
        h('div', { class: 'section-title' }, 'Saved'),
        l.saved.length ? h('div', { class: 'list' }, ...l.saved.map(connectionRow)) : h('p', { class: 'muted' }, 'Nothing saved yet.')
      ),
      h('button', { class: 'primary wide', onclick: () => openForm({ form: emptyForm(), hasPassword: false }) }, '+ New connection')
    )
  )
}

// ---- Connection form --------------------------------------------------------------------------

type Editing = { id?: string; form: ConnectionForm; hasPassword: boolean }

async function editConnection(id: string): Promise<void> {
  try {
    const { form, hasPassword } = await orca.plugin.request('conn.get', { id })
    openForm({ id, form, hasPassword })
  } catch (error) {
    $('view-connections').prepend(errorBox(message(error)))
  }
}

function field(label: string, control: HTMLElement, hint?: string): HTMLElement {
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), control, hint ? h('span', { class: 'hint-text' }, hint) : null)
}

function openForm(editing: Editing): void {
  const f = { ...editing.form }
  const note = h('p', { class: 'note' })
  const keep = editing.hasPassword ? 'Saved; leave blank to keep it' : ''
  let busy = false

  const input = (key: keyof ConnectionForm, attrs: Record<string, unknown> = {}) =>
    h('input', {
      value: String(f[key] ?? ''),
      oninput: (e: Event) => {
        ;(f as Record<string, unknown>)[key] = (e.target as HTMLInputElement).value
        note.textContent = ''
      },
      ...attrs
    })
  const check = (key: keyof ConnectionForm, label: string, hint?: string) =>
    h(
      'label',
      { class: 'check' },
      h('input', {
        type: 'checkbox',
        checked: Boolean(f[key]),
        onchange: (e: Event) => {
          ;(f as Record<string, unknown>)[key] = (e.target as HTMLInputElement).checked
          draw()
        }
      }),
      h('span', {}, label, hint ? h('span', { class: 'hint-text' }, hint) : null)
    )
  const choice = (key: keyof ConnectionForm, options: { value: string; label: string; disabled?: boolean }[]) => {
    const el = h('select', {
      onchange: (e: Event) => {
        const value = (e.target as HTMLSelectElement).value
        // A port still at the old type's default follows the new type.
        if (key === 'kind' && Object.values(DEFAULT_PORTS).includes(f.port)) f.port = DEFAULT_PORTS[value as ConnectionForm['kind']]
        ;(f as Record<string, unknown>)[key] = value
        draw()
      }
    })
    for (const o of options) {
      const opt = new Option(o.label, o.value, false, f[key] === o.value)
      opt.disabled = Boolean(o.disabled)
      el.append(opt)
    }
    return el
  }

  const setNote = (ok: boolean, text: string) => {
    note.textContent = text
    note.dataset.tone = ok ? 'success' : 'danger'
  }

  async function importUrl(url: string): Promise<void> {
    if (!url.trim()) return
    try {
      Object.assign(f, (await orca.plugin.request('conn.parseUrl', { url })).form)
      draw()
      setNote(true, 'Filled in from the URL.')
    } catch (error) {
      setNote(false, message(error))
    }
  }

  async function act(kind: 'test' | 'save'): Promise<void> {
    if (busy) return
    busy = true
    setNote(true, kind === 'test' ? 'Connecting…' : 'Saving…')
    note.dataset.tone = 'muted'
    const input = editing.id ? { id: editing.id, form: f } : { form: f }
    try {
      if (kind === 'test') {
        const answer = await orca.plugin.request('conn.testForm', input)
        setNote(answer.ok, answer.ok ? `Connected: ${answer.message} · ${answer.ms} ms` : answer.message)
      } else {
        const conn = await orca.plugin.request('conn.save', input)
        await loadListing()
        select(conn)
      }
    } catch (error) {
      setNote(false, message(error))
    } finally {
      busy = false
    }
  }

  /** One SSH server's fields; `prefix` is ssh or bastion. */
  function hopFields(prefix: 'ssh' | 'bastion', what: string): HTMLElement {
    const k = (name: string) => `${prefix}${name}` as keyof ConnectionForm
    const auth = f[k('Auth')] as string
    return h(
      'div',
      { class: 'stack' },
      h('div', { class: 'two' }, field(`${what} host`, input(k('Host'), { placeholder: 'bastion.example.com' })), field('Port', input(k('Port'), { inputMode: 'numeric' }))),
      field(`${what} user`, input(k('User'), { placeholder: 'ubuntu' })),
      field(
        'Authentication',
        choice(k('Auth'), [
          { value: 'auto', label: 'Automatic: agent, then default key' },
          { value: 'key', label: 'Private key file' },
          { value: 'password', label: 'Password' }
        ])
      ),
      auth === 'password' ? field('SSH password', input(k('Password'), { type: 'password', placeholder: keep })) : null,
      auth === 'key' ? field('Private key file', input(k('KeyPath'), { placeholder: '~/.ssh/id_ed25519' })) : null,
      auth === 'key' && prefix === 'ssh' ? field('Key passphrase (optional)', input('sshPassphrase', { type: 'password', placeholder: keep })) : null
    )
  }

  function sshSection(): HTMLElement {
    return h(
      'details',
      { class: 'box', open: f.ssh },
      h('summary', {}, 'SSH tunnel', h('span', { class: 'muted' }, f.ssh ? ` · via ${f.bastion ? `${f.bastionHost || 'bastion'} → ` : ''}${f.sshHost || 'SSH host'}` : ' · off')),
      h(
        'div',
        { class: 'stack' },
        check('ssh', 'Connect through SSH', 'The database host and port above are as the SSH server sees them, often localhost.'),
        f.ssh ? hopFields('ssh', 'SSH') : null,
        f.ssh ? check('bastion', 'Hop through a bastion host first') : null,
        f.ssh && f.bastion ? hopFields('bastion', 'Bastion') : null
      )
    )
  }

  function draw(): void {
    const example = URL_EXAMPLES[f.kind]
    const urlBox = h('input', { type: 'password', placeholder: example })
    const server =
      f.kind !== 'sqlite'
        ? h(
            'div',
            { class: 'stack' },
            field(
              'Import from URL',
              h(
                'div',
                { class: 'inline' },
                urlBox,
                h('button', { onclick: () => void importUrl(urlBox.value) }, 'Import')
              )
            ),
            h(
              'div',
              { class: 'segmented', role: 'radiogroup', 'aria-label': 'Connection mode' },
              ...(['host', 'url'] as const).map((mode) =>
                h(
                  'button',
                  {
                    role: 'radio',
                    'aria-checked': String(f.mode === mode),
                    onclick: () => {
                      f.mode = mode
                      draw()
                    }
                  },
                  mode === 'host' ? 'Host and port' : 'URL'
                )
              )
            ),
            f.mode === 'host'
              ? h(
                  'div',
                  { class: 'stack' },
                  h('div', { class: 'two' }, field('Host', input('host')), field('Port', input('port', { inputMode: 'numeric' }))),
                  h('div', { class: 'two' }, field('User', input('user')), field('Password', input('password', { type: 'password', placeholder: keep }))),
                  field('Default database', input('database', { placeholder: DATABASE_HINTS[f.kind] })),
                  h(
                    'details',
                    { class: 'box', open: f.ssl },
                    h('summary', {}, 'SSL', h('span', { class: 'muted' }, f.ssl ? (f.rejectUnauthorized ? ' · on, verifying' : ' · on, trusting any certificate') : ' · off')),
                    h(
                      'div',
                      { class: 'stack' },
                      check('ssl', 'Enable SSL'),
                      f.ssl ? check('rejectUnauthorized', 'Reject unauthorized', 'Refuse a certificate no trusted CA signed. Turn off only for self-signed servers you trust.') : null,
                      f.ssl ? field('CA certificate (optional)', input('ca', { placeholder: 'C:\\certs\\ca.pem' })) : null
                    )
                  ),
                  sshSection()
                )
              : field('URL', input('url', { type: 'password', placeholder: keep || example }))
          )
        : field('Database file', input('file', { placeholder: 'C:\\path\\app.db' }))

    $('view-connections').replaceChildren(
      h(
        'div',
        { class: 'pad stack' },
        h(
          'div',
          { class: 'form-head' },
          h('button', { class: 'icon', title: 'Back', onclick: back }, '←'),
          h('h3', {}, editing.id ? 'Edit connection' : 'New connection')
        ),
        field('Connection type', choice('kind', TYPES)),
        server,
        check('readOnly', 'Read-only mode', 'Tidekeeper refuses writes on this connection, whatever Allow writes says.'),
        h('div', { class: 'two' }, field('Connection name', input('name', { placeholder: 'Staging' })), field('Color', choice('color', COLORS))),
        note,
        h(
          'div',
          { class: 'actions' },
          h('span', { class: 'muted small' }, "Kept in Orca's encrypted secrets."),
          h('button', { onclick: () => void act('test') }, 'Test'),
          h('button', { class: 'primary', onclick: () => void act('save') }, 'Save')
        )
      )
    )
  }

  show('connections')
  draw()
}

// ---- Workbench --------------------------------------------------------------------------------

let testNote: { ok: boolean; text: string } | null = null

function renderHead(): void {
  const conn = current()
  const head = $('wb-head')
  if (!conn) {
    head.replaceChildren()
    return
  }
  const parts: (HTMLElement | null)[] = [
    h('button', { class: 'icon', title: 'Back to connections', onclick: back }, '←'),
    h('span', { class: `dot tone-${conn.color ?? 'none'}` }),
    h('span', { class: 'grow conn-text' }, h('strong', { class: 'conn-name' }, conn.name), h('span', { class: 'conn-detail' }, conn.detail)),
    conn.readOnly ? badge('read-only') : null,
    badge(conn.kind, conn.color ?? 'none'),
    h('button', { class: 'icon', title: 'Test connection', onclick: () => void testCurrent() }, '✓'),
    conn.source === 'saved' ? h('button', { class: 'icon', title: 'Edit connection', onclick: () => void editConnection(conn.id) }, '✎') : null
  ]
  head.replaceChildren(...parts.filter((p): p is HTMLElement => p !== null))
  if (testNote) head.append(h('p', { class: 'note head-note', dataset: { tone: testNote.ok ? 'success' : 'danger' } }, testNote.text))
}

async function testCurrent(): Promise<void> {
  const conn = current()
  if (!conn) return
  testNote = { ok: true, text: 'Connecting…' }
  renderHead()
  const answer = await orca.plugin.request('conn.test', { id: conn.id })
  testNote = { ok: answer.ok, text: answer.ok ? `${answer.message} · ${answer.ms} ms` : answer.message }
  renderHead()
}

async function loadTables(): Promise<void> {
  const conn = current()
  tables = null
  tablesError = null
  renderTables()
  if (!conn || conn.unsupported) return
  try {
    const answer = await orca.plugin.request('schema.tables', { id: conn.id })
    if (current()?.id !== conn.id) return
    tables = answer.tables
  } catch (error) {
    tables = []
    tablesError = message(error)
  }
  renderTables()
}

const qualified = (t: TableRef) => (['public', 'main', 'dbo'].includes(t.schema) ? t.name : `${t.schema}.${t.name}`)
/** Quotes a name the way the open database wants it. */
function quote(name: string): string {
  const kind = current()?.kind
  if (kind === 'mysql' || kind === 'mariadb') return `\`${name.replace(/`/g, '``')}\``
  if (kind === 'mssql') return `[${name.replace(/]/g, ']]')}]`
  return `"${name.replace(/"/g, '""')}"`
}
const DEFAULT_SCHEMAS = ['public', 'main', 'dbo']
const sqlName = (t: TableRef) => (DEFAULT_SCHEMAS.includes(t.schema) ? quote(t.name) : `${quote(t.schema)}.${quote(t.name)}`)
/** The first 100 rows of a table, in the open database's syntax. */
const selectSome = (t: TableRef) => (current()?.kind === 'mssql' ? `SELECT TOP 100 * FROM ${sqlName(t)};` : `SELECT * FROM ${sqlName(t)} LIMIT 100;`)

function renderTables(): void {
  const pane = $('pane-tables')
  if (!current()) {
    pane.replaceChildren()
    return
  }
  if (!tables) {
    pane.replaceChildren(h('p', { class: 'pad muted' }, 'Reading tables…'))
    return
  }
  const list = h('div', { class: 'list tables-list' })
  const drawList = () => {
    const f = filter.toLowerCase()
    const visible = (tables ?? []).filter((t) => qualified(t).toLowerCase().includes(f))
    list.replaceChildren(
      ...(visible.length
        ? visible.map((t) =>
            h(
              'div',
              { class: 'table-row', dataset: { key: qualified(t) } },
              h('button', { class: 'table-name', title: 'Preview rows', onclick: () => void preview(t) }, h('span', { class: 'kind' }, t.kind === 'view' ? '◫' : '▦'), qualified(t)),
              h(
                'button',
                {
                  class: 'icon small',
                  title: 'Open SELECT … LIMIT 100 in Query',
                  onclick: () => {
                    showPane('query')
                    window.dispatchEvent(new CustomEvent('tk:run', { detail: { sql: selectSome(t) } }))
                  }
                },
                'Query'
              )
            )
          )
        : [h('p', { class: 'muted pad' }, tables?.length ? 'No table matches.' : 'No tables.')])
    )
  }
  const search = h('input', {
    type: 'search',
    placeholder: `Filter ${tables.length} tables`,
    value: filter,
    oninput: (e: Event) => {
      filter = (e.target as HTMLInputElement).value
      drawList()
    }
  })
  drawList()
  pane.replaceChildren(...(tablesError ? [errorBox(tablesError)] : []), h('div', { class: 'pad-x filter' }, search), list)
}

/** A table in the shared results area: its data (filtered, sorted, page by page) or its structure. */
async function preview(t: TableRef): Promise<void> {
  const conn = current()
  if (!conn) return
  for (const row of Array.from(document.querySelectorAll<HTMLElement>('.table-row'))) {
    row.classList.toggle('current', row.dataset.key === qualified(t))
  }
  const results = $('results')
  let mode: 'data' | 'structure' = 'data'
  let where = ''
  let sort: Sort | null = null
  let columns: string[] = []
  const rows: QueryResult['rows'] = []
  let table: HTMLTableElement | null = null

  const status = h('span', { class: 'muted small grow' })
  const body = h('div', { class: 'grid' })
  const more = h('button', { class: 'wide' }, 'Load more')
  const tabs = h(
    'span',
    { class: 'segmented small-seg', role: 'radiogroup', 'aria-label': 'Data or structure' },
    ...(['data', 'structure'] as const).map((m) =>
      h('button', { role: 'radio', 'aria-checked': String(m === mode), dataset: { mode: m }, onclick: () => setMode(m) }, m === 'data' ? 'Data' : 'Structure')
    )
  )
  const filterBox = h('input', {
    type: 'search',
    class: 'mono',
    placeholder: "WHERE …   e.g. status = 'active' AND created_at > now() - interval '7 days'",
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        where = (e.target as HTMLInputElement).value
        void reload()
      }
    },
    onsearch: (e: Event) => {
      if (!(e.target as HTMLInputElement).value && where) {
        where = ''
        void reload()
      }
    }
  })
  const exporter = exportControl(() => ({
    name: t.name,
    sqlTable: sqlName(t),
    page: (offset, limit) =>
      orca.plugin.request('table.preview', {
        id: conn.id,
        schema: t.schema,
        table: t.name,
        limit,
        offset,
        full: true,
        ...(where ? { where } : {}),
        ...(sort ? { orderBy: sort } : {})
      })
  }))
  const importButton = h('button', { title: conn.readOnly ? `${conn.name} is in read-only mode` : 'Insert rows from a CSV or JSON file', disabled: Boolean(conn.readOnly), onclick: () => pickImport(conn, t, () => void preview(t)) }, 'Import…')
  const filterRow = h('div', { class: 'pad-x filter-row' }, filterBox)
  const tools = h('div', { class: 'pad-x tools' }, exporter, importButton)

  results.replaceChildren(
    h('div', { class: 'pad-x preview-head' }, h('strong', {}, qualified(t)), tabs, status),
    tools,
    filterRow,
    body,
    more
  )

  function setMode(m: 'data' | 'structure'): void {
    mode = m
    for (const b of Array.from(tabs.querySelectorAll<HTMLButtonElement>('button'))) b.setAttribute('aria-checked', String(b.dataset.mode === m))
    filterRow.hidden = m !== 'data'
    tools.hidden = m !== 'data'
    if (m === 'data') void reload()
    else void structure()
  }

  async function reload(): Promise<void> {
    rows.length = 0
    table = null
    body.replaceChildren(h('p', { class: 'hint' }, `Reading ${qualified(t)}…`))
    more.hidden = true
    await page()
  }

  async function page(): Promise<void> {
    more.disabled = true
    try {
      const result: QueryResult = await orca.plugin.request('table.preview', {
        id: conn!.id,
        schema: t.schema,
        table: t.name,
        limit: PAGE,
        offset: rows.length,
        ...(where ? { where } : {}),
        ...(sort ? { orderBy: sort } : {})
      })
      if (mode !== 'data') return
      columns = result.columns
      if (!table) {
        table = resultTable(result, {
          sort,
          onSort: (next) => {
            sort = next
            void reload()
          },
          onRow: (i) => showRowDetail(columns, rows[i], `${qualified(t)} · row ${i + 1}`)
        })
        body.replaceChildren(table)
      } else appendRows(table, result.rows, rows.length)
      rows.push(...result.rows)
      status.textContent = `${rows.length}${result.truncated ? '+' : ''} rows${where ? ' (filtered)' : ''} · ${result.ms} ms`
      more.hidden = !result.truncated
    } catch (error) {
      body.replaceChildren(errorBox(message(error)))
      status.textContent = ''
    } finally {
      more.disabled = false
    }
  }

  async function structure(): Promise<void> {
    more.hidden = true
    status.textContent = ''
    body.replaceChildren(h('p', { class: 'hint' }, `Reading the structure of ${qualified(t)}…`))
    try {
      const s: TableStructure = await orca.plugin.request('table.structure', { id: conn!.id, schema: t.schema, table: t.name })
      if (mode !== 'structure') return
      const cols = resultTable({
        columns: ['column', 'type', 'nullable', 'default', 'key'],
        rows: s.columns.map((c) => [c.name, c.type, c.nullable ? 'yes' : 'no', c.default, c.pk ? 'PK' : null]),
        rowCount: s.columns.length,
        truncated: false,
        ms: 0,
        command: ''
      })
      const copyDdl = h('button', { class: 'icon small' }, 'Copy')
      copyDdl.addEventListener('click', () => void navigator.clipboard.writeText(s.ddl).then(() => (copyDdl.textContent = 'Copied'), () => (copyDdl.textContent = 'Copy blocked')))
      body.replaceChildren(
        h('h4', { class: 'pad-x' }, `Columns (${s.columns.length})`),
        cols,
        h('h4', { class: 'pad-x' }, `Indexes (${s.indexes.length})`),
        s.indexes.length
          ? h('ul', { class: 'defs' }, ...s.indexes.map((i) => h('li', {}, h('strong', {}, i.name), i.unique ? badge('unique') : null, h('code', {}, i.definition))))
          : h('p', { class: 'muted pad-x' }, 'None.'),
        h('h4', { class: 'pad-x' }, `Foreign keys (${s.foreignKeys.length})`),
        s.foreignKeys.length
          ? h('ul', { class: 'defs' }, ...s.foreignKeys.map((k) => h('li', {}, h('strong', {}, k.name), h('code', {}, k.definition))))
          : h('p', { class: 'muted pad-x' }, 'None.'),
        h('h4', { class: 'pad-x ddl-head' }, h('span', { class: 'grow' }, 'DDL'), copyDdl),
        h('pre', { class: 'ddl' }, s.ddl)
      )
    } catch (error) {
      body.replaceChildren(errorBox(message(error)))
    }
  }

  more.addEventListener('click', () => void page())
  await reload()
}

// ---- Import -----------------------------------------------------------------------------------

const BATCH = 500

/** Asks for a CSV or JSON file, then shows the column mapping and a preview before anything is written. */
function pickImport(conn: Connection, t: TableRef, done: () => void): void {
  const input = h('input', { type: 'file', accept: '.csv,.json,text/csv,application/json', hidden: true })
  input.addEventListener('change', async () => {
    const file = input.files?.[0]
    input.remove()
    if (!file) return
    const results = $('results')
    try {
      const text = await file.text()
      const parsed = /\.json$/i.test(file.name) || /^\s*[[{]/.test(text) ? parseJsonRows(text) : parseCsv(text)
      const s: TableStructure = await orca.plugin.request('table.structure', { id: conn.id, schema: t.schema, table: t.name })
      importScreen(conn, t, file.name, parsed, s.columns.map((c) => c.name), done)
    } catch (error) {
      results.prepend(errorBox(`Could not read ${file.name}: ${message(error)}`))
    }
  })
  document.body.append(input)
  input.click()
}

function importScreen(conn: Connection, t: TableRef, fileName: string, parsed: Parsed, tableColumns: string[], done: () => void): void {
  const results = $('results')
  const mapping = autoMap(parsed.columns, tableColumns)
  let emptyAsNull = true
  const note = h('p', { class: 'note pad-x' })
  const go = h('button', { class: 'primary' }, `Import ${parsed.rows.length} rows`)

  const selects = parsed.columns.map((c, i) => {
    const sel = h('select', { class: 'compact', 'aria-label': `Column for ${c}` })
    sel.append(new Option('— skip —', ''))
    for (const tc of tableColumns) sel.append(new Option(tc, tc, false, mapping[i] === tc))
    sel.addEventListener('change', () => (mapping[i] = sel.value || null))
    return sel
  })
  const sample = parsed.rows.slice(0, 5)
  const grid = h(
    'table',
    {},
    h('thead', {}, h('tr', {}, ...parsed.columns.map((c, i) => h('th', {}, h('div', {}, c), selects[i])))),
    h('tbody', {}, ...sample.map((r) => h('tr', {}, ...r.map((v) => h('td', { class: v === null ? 'null' : undefined }, v === null ? 'NULL' : v)))))
  )

  go.addEventListener('click', async () => {
    const used = mapping.map((m, i) => [m, i] as const).filter((p): p is readonly [string, number] => p[0] !== null)
    if (!used.length) {
      note.textContent = 'Map at least one column.'
      note.dataset.tone = 'danger'
      return
    }
    go.disabled = true
    let inserted = 0
    try {
      for (let i = 0; i < parsed.rows.length; i += BATCH) {
        const batch = parsed.rows.slice(i, i + BATCH).map((r) => used.map(([, c]) => (emptyAsNull && r[c] === '' ? null : r[c])))
        note.dataset.tone = 'muted'
        note.textContent = `Inserting ${i + 1}–${i + batch.length} of ${parsed.rows.length}…`
        inserted += (await orca.plugin.request('table.import', { id: conn.id, schema: t.schema, table: t.name, columns: used.map(([m]) => m), rows: batch }, { timeoutMs: 120_000 })).inserted
      }
      note.dataset.tone = 'success'
      note.textContent = `Imported ${inserted} rows into ${qualified(t)}.`
      setTimeout(done, 1200)
    } catch (error) {
      note.dataset.tone = 'danger'
      note.textContent = `${inserted ? `${inserted} rows went in, then a batch failed and was rolled back: ` : 'Nothing was imported: '}${message(error)}`
      go.disabled = false
    }
  })

  results.replaceChildren(
    h('div', { class: 'pad-x preview-head' }, h('strong', { class: 'grow' }, `Import ${fileName} into ${qualified(t)}`), h('button', { class: 'icon', title: 'Cancel', onclick: done }, '✕')),
    h('p', { class: 'muted small pad-x' }, `${parsed.rows.length} rows, ${parsed.columns.length} columns. Pick the table column for each file column; the first ${sample.length} rows show below. Each batch of ${BATCH} goes in one transaction.`),
    h('div', { class: 'grid import-grid' }, grid),
    h(
      'label',
      { class: 'check pad-x' },
      h('input', { type: 'checkbox', checked: emptyAsNull, onchange: (e: Event) => (emptyAsNull = (e.target as HTMLInputElement).checked) }),
      h('span', {}, 'Empty cells as NULL')
    ),
    note,
    h('div', { class: 'pad-x actions' }, h('span', { class: 'grow' }), go)
  )
}

// ---- Start ------------------------------------------------------------------------------------

export function startApp(): void {
  for (const tab of Array.from(document.querySelectorAll<HTMLButtonElement>('.tabs button'))) {
    tab.addEventListener('click', () => showPane(tab.dataset.pane as Pane))
  }
  // The SQL view's picker holds the open database; follow it when it changes.
  window.addEventListener('tk:connection', (e) => {
    const { id } = (e as ConnectionEvent).detail
    if (id === currentId) return
    currentId = id
    void loadTables()
    renderHead()
  })
  const reload = () =>
    void loadListing().then(() => {
      if (currentId && !current()) {
        currentId = null
        back()
      } else renderHead()
    })
  orca.on('workspace.changed', reload)
  orca.plugin.on('conn.changed', reload)
  void orca.storage.get(LAST_PANE).then((p) => showPane(p === 'query' ? 'query' : 'tables'))
  void loadListing()
}
