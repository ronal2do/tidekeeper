// Pieces the panel and the .sql tab share: the row detail drawer and the export control.
import type { Cell, QueryResult } from '../../src/types'
import { h, message } from './dom'
import { MIME, serialize, toMarkdown, toTsv, type ExportFormat } from './formats'

/** Copies text; frames may refuse the clipboard, so say whether it worked. */
async function copy(text: string, button: HTMLButtonElement): Promise<void> {
  const label = button.textContent
  try {
    await navigator.clipboard.writeText(text)
    button.textContent = 'Copied'
  } catch {
    button.textContent = 'Copy blocked'
  }
  setTimeout(() => (button.textContent = label), 1200)
}

/** Pretty JSON for a value that is a JSON object or array, else the value as is. */
function pretty(v: Cell): string {
  if (typeof v !== 'string' || !/^\s*[[{]/.test(v)) return v === null ? 'NULL' : String(v)
  try {
    return JSON.stringify(JSON.parse(v), null, 2)
  } catch {
    return v
  }
}

let open: HTMLElement | null = null

export type RowDetailExtras = {
  /** Per column index: a link shown beside the value, such as a foreign key's referenced row. */
  links?: Record<number, { label: string; go: () => void }>
  /** Buttons in the drawer's header, such as Delete row. */
  actions?: HTMLElement[]
}

export function closeRowDetail(): void {
  open?.remove()
  open = null
}

/** A drawer over the bottom of the frame with every field of one row. */
export function showRowDetail(columns: string[], row: Cell[], title: string, extras: RowDetailExtras = {}): void {
  open?.remove()
  const clipped = row.some((v) => typeof v === 'string' && v.endsWith('…') && v.length >= 400)
  const asJson = JSON.stringify(Object.fromEntries(columns.map((c, i) => [c, row[i]])), null, 2)
  const copyRow = h('button', {}, 'Copy as JSON')
  copyRow.addEventListener('click', () => void copy(asJson, copyRow))
  const close = () => {
    drawer.remove()
    open = null
  }
  const drawer = h(
    'aside',
    { class: 'drawer', role: 'dialog', 'aria-label': title },
    h('div', { class: 'drawer-head' }, h('strong', { class: 'grow' }, title), ...(extras.actions ?? []), copyRow, h('button', { class: 'icon', title: 'Close', onclick: close }, '✕')),
    clipped ? h('p', { class: 'muted small pad-x' }, 'Long values are cut at 400 characters here; Export keeps them whole.') : null,
    h(
      'dl',
      { class: 'fields' },
      ...columns.flatMap((c, i) => {
        const value = row[i]
        const copyOne = h('button', { class: 'icon small', title: 'Copy value' }, 'Copy')
        copyOne.addEventListener('click', () => void copy(value === null ? '' : String(value), copyOne))
        const link = extras.links?.[i]
        return [
          h(
            'dt',
            {},
            h('span', { class: 'grow' }, c),
            link ? h('button', { class: 'icon small link', onclick: () => (close(), link.go()) }, link.label) : null,
            copyOne
          ),
          h('dd', { class: value === null ? 'null' : typeof value === 'number' ? 'num' : undefined }, h('pre', {}, pretty(value)))
        ]
      })
    )
  )
  drawer.addEventListener('keydown', (e) => e.key === 'Escape' && close())
  document.body.append(drawer)
  open = drawer
  copyRow.focus()
}

export type ExportSource = {
  /** File name without the extension. */
  name: string
  /** The INSERT target for SQL, quoted. */
  sqlTable: string
  /** One page of whole-valued rows. */
  page(offset: number, limit: number): Promise<QueryResult>
}

const PAGE = 500
const MAX_ROWS = 200_000

/**
 * Export in two presses: the first fetches every row (Orca's save dialog needs a fresh press,
 * and fetching can take longer than one lasts), the second offers the file.
 */
export function exportControl(source: () => ExportSource | null): HTMLElement {
  const format = h('select', { 'aria-label': 'Export format', class: 'compact' })
  for (const [value, label] of [
    ['csv', 'CSV'],
    ['json', 'JSON'],
    ['sql', 'SQL INSERTs']
  ]) {
    format.append(new Option(label, value))
  }
  const button = h('button', {}, 'Export')
  const failure = h('span', { class: 'note', dataset: { tone: 'danger' } })
  let ready: { data: string; name: string; mime: string } | null = null
  const reset = () => {
    ready = null
    button.textContent = 'Export'
    button.classList.remove('primary')
  }
  format.addEventListener('change', reset)
  button.addEventListener('click', async () => {
    if (ready) {
      const file = ready
      reset()
      await orca.files?.saveAs({ suggestedName: file.name, mimeType: file.mime, data: file.data })
      return
    }
    const src = source()
    if (!src) return
    button.disabled = true
    try {
      let columns: string[] = []
      const rows: QueryResult['rows'] = []
      for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
        button.textContent = `Reading ${offset}…`
        const page = await src.page(offset, PAGE)
        columns = page.columns
        rows.push(...page.rows)
        if (!page.truncated) break
      }
      const fmt = format.value as ExportFormat
      ready = { data: serialize({ columns, rows }, fmt, src.sqlTable), name: `${src.name}.${fmt}`, mime: MIME[fmt] }
      button.textContent = `Save ${src.name}.${fmt} (${rows.length} rows)`
      button.classList.add('primary')
    } catch (error) {
      button.textContent = 'Export'
      failure.textContent = message(error)
      setTimeout(() => (failure.textContent = ''), 6000)
    } finally {
      button.disabled = false
    }
  })
  const wrap = h('span', { class: 'export' }, format, button, failure)
  wrap.hidden = !orca.files
  return wrap
}

/** "Copy as" for the rows on screen: Markdown, Excel (tab-separated), CSV or JSON. */
export function copyControl(rows: () => Pick<QueryResult, 'columns' | 'rows'> | null): HTMLElement {
  const format = h('select', { 'aria-label': 'Copy format', class: 'compact' })
  for (const [value, label] of [
    ['markdown', 'Markdown'],
    ['tsv', 'Excel'],
    ['csv', 'CSV'],
    ['json', 'JSON']
  ]) {
    format.append(new Option(label, value))
  }
  const button = h('button', { title: 'Copy the rows shown' }, 'Copy')
  button.addEventListener('click', async () => {
    const data = rows()
    if (!data) return
    const text =
      format.value === 'markdown' ? toMarkdown(data) : format.value === 'tsv' ? toTsv(data) : serialize(data, format.value as ExportFormat)
    await copy(text, button)
  })
  return h('span', { class: 'export' }, format, button)
}
