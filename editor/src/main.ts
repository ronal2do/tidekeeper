// The SQL editor: CodeMirror, a connection picker and a results grid. In a .sql tab it edits
// the file; in the Tidekeeper panel it is the SQL view beside Connections and Tables (app.ts),
// which talk to it through window events. Statements run in the plugin's worker; this frame
// has no network of its own. Bundled with CodeMirror into editor/dist/editor.js.
import { autocompletion } from '@codemirror/autocomplete'
import { MariaSQL, MSSQL, MySQL, PostgreSQL, SQLite, sql, type SQLConfig, type SQLDialect } from '@codemirror/lang-sql'
import { syntaxHighlighting } from '@codemirror/language'
import { Compartment, EditorSelection, Prec } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { classHighlighter } from '@lezer/highlight'
import { basicSetup } from 'codemirror'
import type {} from '../../src/protocol'
import type { Connection, QueryResult } from '../../src/types'
import { errorBox, h, message, resultTable, type Sort } from './dom'
// Only the dialects Tidekeeper opens, so the formatter's others stay out of the bundle.
import { formatDialect, mariadb, mysql, postgresql, sql as ansi, sqlite, transactsql, type DialectOptions } from 'sql-formatter'
import { remember, saveQuery, showLibrary } from './library'
import { copyControl, exportControl, showRowDetail } from './views'
import { shownDetail } from './mask'
import { statementAt } from './statements'

/** The panel's views ask the SQL view to switch database or run a statement. */
export type SelectEvent = CustomEvent<{ id: string }>
export type RunEvent = CustomEvent<{ sql: string }>
/** The SQL view tells the other views which database it is on. */
export type ConnectionEvent = CustomEvent<{ id: string | null }>

/** Highlighting and keywords for each database. */
const DIALECTS: Partial<Record<Connection['kind'], SQLDialect>> = {
  postgres: PostgreSQL,
  cockroach: PostgreSQL,
  mysql: MySQL,
  mariadb: MariaSQL,
  mssql: MSSQL,
  sqlite: SQLite
}
const DEFAULT_SCHEMA: Partial<Record<Connection['kind'], string>> = { postgres: 'public', cockroach: 'public', mssql: 'dbo', sqlite: 'main' }

const isPanel = document.body.classList.contains('panel')

const LIMIT = 200
const LAST_CONNECTION = 'editor.connection'
const PANEL_DRAFT = 'panel.sql'
const PANEL_TEMPLATE = '-- Ctrl+Enter runs the statement under the cursor.\nSELECT 1;\n'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const picker = $<HTMLSelectElement>('conn')
const runButton = $<HTMLButtonElement>('run')
const writeBox = $<HTMLInputElement>('write')
const status = $<HTMLSpanElement>('status')
// Export pages the last SELECT again with whole values, so it is not limited to the rows shown.
const exporter = exportControl(() =>
  lastRun
    ? {
        name: 'query',
        sqlTable: '"query_result"',
        page: (offset, limit) => orca.plugin.request('query.page', { id: lastRun!.id, sql: lastRun!.sql, limit, offset }, { timeoutMs: 90_000 })
      }
    : null
)
const copier = copyControl(() => (last?.columns.length ? sorted(last, sort) : null))
$('csv').replaceWith(exporter, copier)
exporter.hidden = true
copier.hidden = true
const results = $<HTMLDivElement>('results')

let connections: Connection[] = []
let last: QueryResult | null = null
let lastRun: { id: string; sql: string } | null = null
let sort: Sort | null = null
let running = false
const language = new Compartment()

function current(): Connection | undefined {
  return connections.find((c) => c.id === picker.value)
}

// ---- Connections ------------------------------------------------------------------------------

async function loadConnections(): Promise<void> {
  const list = await orca.plugin.request('conn.list')
  connections = [...list.detected, ...list.saved]
  const remembered = (await orca.storage.get(LAST_CONNECTION)) as string | null
  const keep = picker.value || remembered
  picker.replaceChildren()
  const group = (label: string, items: Connection[]) => {
    if (!items.length) return
    const g = document.createElement('optgroup')
    g.label = label
    for (const c of items) {
      const label = `${c.icon ? `${c.icon} ` : ''}${c.name}`
      const o = new Option(c.unsupported ? `${label} (not supported yet)` : label, c.id)
      o.disabled = Boolean(c.unsupported)
      o.title = shownDetail(c, false)
      g.append(o)
    }
    picker.append(g)
  }
  group(list.workspace ? `In ${list.workspace.name}` : 'This workspace', list.detected)
  group('Saved', list.saved)
  if (!connections.some((c) => !c.unsupported)) {
    picker.append(new Option(isPanel ? 'No database: add one under Connections' : 'No database: add one in the Tidekeeper panel', ''))
  }
  const usable = connections.filter((c) => !c.unsupported)
  picker.value = usable.find((c) => c.id === keep)?.id ?? usable[0]?.id ?? ''
  await connectionChanged(false)
}

/** Points the SQL dialect and autocomplete at the picked database. */
async function connectionChanged(remember: boolean): Promise<void> {
  const conn = current()
  runButton.disabled = !conn
  picker.title = conn ? shownDetail(conn, false) : ''
  // The worker refuses writes on a read-only connection anyway; say so before the run.
  writeBox.disabled = Boolean(conn?.readOnly)
  if (conn?.readOnly) writeBox.checked = false
  writeBox.parentElement!.title = conn?.readOnly
    ? `${conn.name} is in read-only mode`
    : 'Off: statements run read-only and writes are refused'
  if (remember && conn) await orca.storage.set(LAST_CONNECTION, conn.id)
  window.dispatchEvent(new CustomEvent('tk:connection', { detail: { id: conn?.id ?? null } }))
  const config: SQLConfig = { dialect: DIALECTS[conn?.kind ?? 'postgres'] ?? PostgreSQL, upperCaseKeywords: false }
  view.dispatch({ effects: language.reconfigure(sql(config)) })
  if (!conn) return
  try {
    const { columns } = await orca.plugin.request('schema.columns', { id: conn.id })
    if (current()?.id !== conn.id) return
    view.dispatch({
      effects: language.reconfigure(sql({ ...config, schema: columns, defaultSchema: DEFAULT_SCHEMA[conn.kind] }))
    })
  } catch {
    // Autocomplete without table names is still an editor; the run reports the real error.
  }
}

// ---- Running ----------------------------------------------------------------------------------

async function run(): Promise<boolean> {
  const conn = current()
  if (!conn || running) return true
  const state = view.state
  const sel = state.selection.main
  const span = sel.empty ? statementAt(state.doc.toString(), sel.head) : { from: sel.from, to: sel.to }
  const text = span && state.sliceDoc(span.from, span.to).trim()
  if (!span || !text) {
    setStatus('Nothing to run here', 'muted')
    return true
  }
  // Show what runs, as most SQL clients do.
  if (sel.empty) view.dispatch({ selection: EditorSelection.range(span.from, span.to) })
  await runText(conn, text)
  return true
}

async function runText(conn: Connection, text: string): Promise<void> {
  running = true
  runButton.disabled = true
  setStatus(`Running on ${conn.name}…`, 'muted')
  try {
    last = await orca.plugin.request(
      'query.run',
      { id: conn.id, sql: text, limit: LIMIT, allowWrite: writeBox.checked },
      { timeoutMs: 90_000 }
    )
    lastRun = { id: conn.id, sql: text }
    sort = null
    render(last)
    void remember({ sql: text, connectionId: conn.id, connectionName: conn.name, at: Date.now(), ms: last.ms, rows: last.columns.length ? last.rows.length : last.rowCount, ok: true })
  } catch (error) {
    last = null
    lastRun = null
    results.replaceChildren(errorBox(message(error)))
    setStatus('Failed', 'danger')
    void remember({ sql: text, connectionId: conn.id, connectionName: conn.name, at: Date.now(), ms: 0, rows: 0, ok: false })
  } finally {
    running = false
    runButton.disabled = !current()
  }
}

function setStatus(text: string, tone: 'muted' | 'danger' | 'success'): void {
  status.textContent = text
  status.dataset.tone = tone
}

/** Sorts the fetched rows in place of a new query: numbers by value, the rest as text, NULLs last. */
function sorted(result: QueryResult, by: Sort | null): QueryResult {
  if (!by) return result
  const i = result.columns.indexOf(by.column)
  const rows = [...result.rows].sort((a, b) => {
    const x = a[i]
    const y = b[i]
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1
    const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })
    return by.desc ? -order : order
  })
  return { ...result, rows }
}

function render(result: QueryResult): void {
  exporter.hidden = !result.columns.length || !orca.files
  copier.hidden = !result.columns.length
  if (!result.columns.length) {
    results.replaceChildren()
    setStatus(`${result.command || 'Done'} · ${result.rowCount} row${result.rowCount === 1 ? '' : 's'} affected · ${result.ms} ms`, 'success')
    return
  }
  const more = result.truncated ? ` (first ${result.rows.length}; add a LIMIT to see others)` : ''
  setStatus(`${result.rows.length} row${result.rows.length === 1 ? '' : 's'}${more} · ${result.ms} ms`, 'success')
  const shown = sorted(result, sort)
  results.replaceChildren(
    resultTable(shown, {
      sort,
      onSort: (next) => {
        sort = next
        render(result)
      },
      onRow: (i) => showRowDetail(shown.columns, shown.rows[i], `Row ${i + 1}`)
    })
  )
}

// ---- Editor -----------------------------------------------------------------------------------

type TextSource = {
  readonly value: string
  readonly readOnly: boolean
  change(text: string): void
  onReplace(handler: (text: string) => void): unknown
}

/** The open .sql file in an editor tab; in the sidebar panel, a draft kept in storage. */
async function openSource(): Promise<TextSource> {
  if (orca.document) {
    const session = await orca.document.session<string>()
    orca.on('editor.flush', () => session.flush())
    return session
  }
  const saved = await orca.storage.get(PANEL_DRAFT)
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    value: typeof saved === 'string' ? saved : PANEL_TEMPLATE,
    readOnly: false,
    change(text) {
      clearTimeout(timer)
      timer = setTimeout(() => void orca.storage.set(PANEL_DRAFT, text), 400)
    },
    onReplace() {}
  }
}

const doc = await openSource()
// Set while applying an outside write, so it is not echoed back as an edit.
let applyingOutside = false

const view = new EditorView({
  parent: $('editor'),
  doc: doc.value,
  extensions: [
    Prec.highest(
      keymap.of([
        { key: 'Mod-Enter', run: () => (void run(), true) },
        { key: 'Shift-Alt-f', run: () => formatEditor() },
        { key: 'Mod-Shift-z', run: () => (document.body.classList.toggle('zen'), true) }
      ])
    ),
    basicSetup,
    language.of(sql({ dialect: PostgreSQL })),
    syntaxHighlighting(classHighlighter),
    autocompletion({ activateOnTyping: true }),
    EditorView.lineWrapping,
    EditorView.editable.of(!doc.readOnly),
    EditorView.updateListener.of((u) => {
      if (u.docChanged && !applyingOutside) doc.change(u.state.doc.toString())
    })
  ]
})

// An agent or another editor wrote the file: show its text.
doc.onReplace((text) => {
  applyingOutside = true
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
  applyingOutside = false
})

picker.addEventListener('change', () => void connectionChanged(true))
runButton.addEventListener('click', () => void run())

// A worktree switch changes which databases its .env names.
orca.on('workspace.changed', () => void loadConnections().catch(() => {}))
orca.plugin.on('conn.changed', () => void loadConnections().catch(() => {}))

// Drag the bar between the editor and the results to share the height.
const split = $('split')
split.addEventListener('pointerdown', (down) => {
  split.setPointerCapture(down.pointerId)
  const area = split.parentElement!.getBoundingClientRect()
  const move = (e: PointerEvent) => {
    const pct = Math.min(85, Math.max(15, ((e.clientY - area.top) / area.height) * 100))
    document.body.style.setProperty('--editor-height', `${pct}%`)
  }
  split.addEventListener('pointermove', move)
  split.addEventListener('pointerup', () => split.removeEventListener('pointermove', move), { once: true })
})

// ---- Format, saved queries, history, zen ------------------------------------------------------

const FORMATTER: Partial<Record<Connection['kind'], DialectOptions>> = {
  postgres: postgresql,
  cockroach: postgresql,
  mysql,
  mariadb,
  mssql: transactsql,
  sqlite
}

/** Formats the selection, or the whole text when nothing is selected. */
function formatEditor(): boolean {
  const sel = view.state.selection.main
  const from = sel.empty ? 0 : sel.from
  const to = sel.empty ? view.state.doc.length : sel.to
  try {
    const pretty = formatDialect(view.state.sliceDoc(from, to), { dialect: FORMATTER[current()?.kind ?? 'postgres'] ?? ansi, keywordCase: 'upper', tabWidth: 2 })
    view.dispatch({ changes: { from, to, insert: pretty } })
  } catch (error) {
    setStatus(`Could not format: ${message(error)}`, 'danger')
  }
  return true
}

/** Puts SQL from the library at the end of the editor and selects it, ready for Ctrl+Enter. */
function insertSql(text: string): void {
  const sep = view.state.doc.length && !view.state.doc.toString().endsWith('\n\n') ? '\n\n' : ''
  view.dispatch({ changes: { from: view.state.doc.length, insert: `${sep}${text}` } })
  const end = view.state.doc.length
  view.dispatch({ selection: EditorSelection.range(end - text.length, end), scrollIntoView: true })
  view.focus()
}

const saveName = h('input', { class: 'compact save-name', placeholder: 'Name this query', hidden: true })
const saveButton = h('button', { title: 'Save the statement under the cursor, or the selection' }, 'Save')
saveButton.addEventListener('click', () => {
  if (saveName.hidden) {
    saveName.hidden = false
    saveName.focus()
    return
  }
  void commitSave()
})
saveName.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') void commitSave()
  if (e.key === 'Escape') saveName.hidden = true
})
async function commitSave(): Promise<void> {
  const name = saveName.value.trim()
  const sel = view.state.selection.main
  const span = sel.empty ? statementAt(view.state.doc.toString(), sel.head) : { from: sel.from, to: sel.to }
  const text = span ? view.state.sliceDoc(span.from, span.to).trim() : ''
  if (!name || !text) {
    setStatus(text ? 'Give the query a name.' : 'Put the cursor in a statement to save it.', 'danger')
    return
  }
  await saveQuery(name, text, current()?.id)
  saveName.value = ''
  saveName.hidden = true
  setStatus(`Saved "${name}".`, 'success')
}

const tools = h(
  'span',
  { class: 'tools-inline' },
  h('button', { title: 'Format SQL (Shift+Alt+F)', onclick: formatEditor }, 'Format'),
  saveButton,
  saveName,
  h('button', { title: 'Saved queries and history', onclick: () => void showLibrary(insertSql) }, 'Saved'),
  h('button', { title: 'Queries you ran', onclick: () => void showLibrary(insertSql, 'history') }, 'History'),
  h(
    'button',
    {
      class: 'icon',
      title: 'Zen: only the editor (Ctrl+Shift+Z toggles)',
      onclick: () => document.body.classList.toggle('zen')
    },
    '⤢'
  )
)
runButton.after(tools)

// The panel's other views pick the database, or hand over a statement to run here.
window.addEventListener('tk:select', (e) => {
  const { id } = (e as SelectEvent).detail
  if (picker.value === id) return
  picker.value = id
  void connectionChanged(true)
})
// A saved query picked from search: put it in the editor without running it.
window.addEventListener('tk:insert', (e) => insertSql((e as RunEvent).detail.sql))
window.addEventListener('tk:run', (e) => {
  const conn = current()
  const text = (e as RunEvent).detail.sql
  view.dispatch({ changes: { from: view.state.doc.length, insert: `${view.state.doc.length ? '\n\n' : ''}${text}` } })
  const end = view.state.doc.length
  view.dispatch({ selection: EditorSelection.range(end - text.length, end), scrollIntoView: true })
  if (conn) void runText(conn, text)
})

try {
  await loadConnections()
} catch (error) {
  setStatus(message(error), 'danger')
}
if (isPanel) {
  const { startApp } = await import('./app')
  startApp()
} else view.focus()
