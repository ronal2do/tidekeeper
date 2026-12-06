// The SQL editor tab: CodeMirror over the open .sql file, a connection picker, and a results
// grid. Statements run in the plugin's worker; this frame has no network of its own.
// Bundled with CodeMirror into editor/dist/editor.js by `npm run editor`.
import { autocompletion } from '@codemirror/autocomplete'
import { PostgreSQL, SQLite, sql, type SQLConfig } from '@codemirror/lang-sql'
import { syntaxHighlighting } from '@codemirror/language'
import { Compartment, EditorSelection, Prec } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { classHighlighter } from '@lezer/highlight'
import { basicSetup } from 'codemirror'
import type {} from '../../src/protocol'
import type { Connection, QueryResult } from '../../src/types'
import { statementAt } from './statements'

const LIMIT = 200
const LAST_CONNECTION = 'editor.connection'
const PANEL_DRAFT = 'panel.sql'
const PANEL_TEMPLATE = '-- Ctrl+Enter runs the statement under the cursor.\nSELECT 1;\n'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const picker = $<HTMLSelectElement>('conn')
const runButton = $<HTMLButtonElement>('run')
const writeBox = $<HTMLInputElement>('write')
const status = $<HTMLSpanElement>('status')
const csvButton = $<HTMLButtonElement>('csv')
const results = $<HTMLDivElement>('results')

let connections: Connection[] = []
let last: QueryResult | null = null
let running = false
const language = new Compartment()

function current(): Connection | undefined {
  return connections.find((c) => c.id === picker.value)
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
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
      const o = new Option(c.unsupported ? `${c.name} (not supported yet)` : c.name, c.id)
      o.disabled = Boolean(c.unsupported)
      o.title = c.detail
      g.append(o)
    }
    picker.append(g)
  }
  group(list.workspace ? `In ${list.workspace.name}` : 'This workspace', list.detected)
  group('Saved', list.saved)
  if (!connections.some((c) => !c.unsupported)) {
    picker.append(new Option('No database: add one in the Tidekeeper panel', ''))
  }
  const usable = connections.filter((c) => !c.unsupported)
  picker.value = usable.find((c) => c.id === keep)?.id ?? usable[0]?.id ?? ''
  await connectionChanged(false)
}

/** Points the SQL dialect and autocomplete at the picked database. */
async function connectionChanged(remember: boolean): Promise<void> {
  const conn = current()
  runButton.disabled = !conn
  picker.title = conn?.detail ?? ''
  // The worker refuses writes on a read-only connection anyway; say so before the run.
  writeBox.disabled = Boolean(conn?.readOnly)
  if (conn?.readOnly) writeBox.checked = false
  writeBox.parentElement!.title = conn?.readOnly
    ? `${conn.name} is in read-only mode`
    : 'Off: statements run read-only and writes are refused'
  if (remember && conn) await orca.storage.set(LAST_CONNECTION, conn.id)
  const config: SQLConfig = { dialect: conn?.kind === 'sqlite' ? SQLite : PostgreSQL, upperCaseKeywords: false }
  view.dispatch({ effects: language.reconfigure(sql(config)) })
  if (!conn) return
  try {
    const { columns } = await orca.plugin.request('schema.columns', { id: conn.id })
    if (current()?.id !== conn.id) return
    view.dispatch({
      effects: language.reconfigure(sql({ ...config, schema: columns, defaultSchema: conn.kind === 'sqlite' ? 'main' : 'public' }))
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
  running = true
  runButton.disabled = true
  setStatus(`Running on ${conn.name}…`, 'muted')
  try {
    last = await orca.plugin.request(
      'query.run',
      { id: conn.id, sql: text, limit: LIMIT, allowWrite: writeBox.checked },
      { timeoutMs: 90_000 }
    )
    render(last)
  } catch (error) {
    last = null
    csvButton.disabled = true
    results.replaceChildren(errorBox(message(error)))
    setStatus('Failed', 'danger')
  } finally {
    running = false
    runButton.disabled = !current()
  }
  return true
}

function setStatus(text: string, tone: 'muted' | 'danger' | 'success'): void {
  status.textContent = text
  status.dataset.tone = tone
}

function errorBox(text: string): HTMLElement {
  const box = document.createElement('div')
  box.className = 'error'
  box.textContent = text
  return box
}

function render(result: QueryResult): void {
  csvButton.disabled = !result.columns.length
  if (!result.columns.length) {
    results.replaceChildren()
    setStatus(`${result.command || 'Done'} · ${result.rowCount} row${result.rowCount === 1 ? '' : 's'} affected · ${result.ms} ms`, 'success')
    return
  }
  const more = result.truncated ? ` (first ${result.rows.length}; add a LIMIT to see others)` : ''
  setStatus(`${result.rows.length} row${result.rows.length === 1 ? '' : 's'}${more} · ${result.ms} ms`, 'success')

  const table = document.createElement('table')
  const head = table.createTHead().insertRow()
  head.append(Object.assign(document.createElement('th'), { textContent: '#', className: 'n' }))
  for (const name of result.columns) head.append(Object.assign(document.createElement('th'), { textContent: name }))
  const body = table.createTBody()
  result.rows.forEach((row, i) => {
    const tr = body.insertRow()
    tr.insertCell().append(String(i + 1))
    tr.cells[0].className = 'n'
    for (const value of row) {
      const td = tr.insertCell()
      if (value === null) {
        td.textContent = 'NULL'
        td.className = 'null'
      } else {
        td.textContent = String(value)
        if (typeof value === 'number') td.className = 'num'
        if (typeof value === 'string' && value.length > 60) td.title = value
      }
    }
  })
  results.replaceChildren(table)
}

function csv(result: QueryResult): string {
  const field = (v: unknown) => {
    if (v === null) return ''
    const s = String(v)
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return [result.columns, ...result.rows].map((r) => r.map(field).join(',')).join('\r\n')
}

async function exportCsv(): Promise<void> {
  if (!last || !orca.files) return
  await orca.files.saveAs({ suggestedName: 'result.csv', mimeType: 'text/csv', data: csv(last) })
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
    Prec.highest(keymap.of([{ key: 'Mod-Enter', run: () => (void run(), true) }])),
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
csvButton.addEventListener('click', () => void exportCsv())
csvButton.hidden = !orca.files

// A worktree switch changes which databases its .env names.
orca.on('workspace.changed', () => void loadConnections().catch(() => {}))
orca.plugin.on('conn.changed', () => void loadConnections().catch(() => {}))

// Drag the bar between the editor and the results to share the height.
const split = $('split')
split.addEventListener('pointerdown', (down) => {
  split.setPointerCapture(down.pointerId)
  const move = (e: PointerEvent) => {
    const pct = Math.min(85, Math.max(15, (e.clientY / window.innerHeight) * 100))
    document.body.style.setProperty('--editor-height', `${pct}%`)
  }
  split.addEventListener('pointermove', move)
  split.addEventListener('pointerup', () => split.removeEventListener('pointermove', move), { once: true })
})

try {
  await loadConnections()
} catch (error) {
  setStatus(message(error), 'danger')
}
view.focus()
