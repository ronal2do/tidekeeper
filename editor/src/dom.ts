// A tiny element builder for the panel's hand-drawn views, plus the results grid both the SQL
// view and table previews draw.
import type { Cell, QueryResult } from '../../src/types'

type Props = Record<string, unknown> & { class?: string; dataset?: Record<string, string> }
type Child = Node | string | null | undefined | false

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') el.className = String(value)
    else if (key === 'dataset') Object.assign(el.dataset, value)
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value as EventListener)
    else if (key in el) {
      // Some properties are read-only (an input's `list`); their attribute still works.
      try {
        ;(el as unknown as Record<string, unknown>)[key] = value
      } catch {
        el.setAttribute(key, String(value))
      }
    }
    else el.setAttribute(key, String(value))
  }
  for (const child of children) if (child) el.append(child)
  return el
}

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function errorBox(text: string): HTMLElement {
  return h('div', { class: 'error' }, text)
}

export type Sort = { column: string; desc?: boolean }
export type GridOptions = {
  /** The column the rows are sorted by; its header shows ▲ or ▼. */
  sort?: Sort | null
  /** A header was clicked: sort by it, flipping the direction on a second click. */
  onSort?: (sort: Sort) => void
  /** A row was clicked, by its index among all rows drawn so far. */
  onRow?: (index: number) => void
  /** Adds to a drawn cell: a foreign key link, the mark of a staged change. */
  decorate?: (td: HTMLTableCellElement, column: number, row: number) => void
}

const gridOptions = new WeakMap<HTMLTableElement, GridOptions>()

/** Rows as a grid with a sticky header and row numbers. */
export function resultTable(result: QueryResult, options: GridOptions = {}): HTMLTableElement {
  const table = h('table', { class: options.onRow ? 'clickable' : undefined })
  gridOptions.set(table, options)
  const head = table.createTHead().insertRow()
  head.append(h('th', { class: 'n' }, '#'))
  for (const name of result.columns) {
    const sorted = options.sort?.column === name
    const label = sorted ? `${name} ${options.sort?.desc ? '▼' : '▲'}` : name
    head.append(
      options.onSort
        ? h(
            'th',
            { class: 'sortable', title: 'Sort by this column', onclick: () => options.onSort!({ column: name, desc: sorted && !options.sort?.desc }) },
            label
          )
        : h('th', {}, label)
    )
  }
  if (options.onRow) {
    // A click waits a moment before opening the row: the drawer it opens would cover the cell
    // and swallow the second click of a double-click, which edits.
    let pending: ReturnType<typeof setTimeout> | undefined
    table.addEventListener('click', (e) => {
      const target = e.target as HTMLElement
      const tr = target.closest('tbody tr') as HTMLTableRowElement | null
      clearTimeout(pending)
      if (!tr || tr.dataset.index === undefined || target.closest('input, button') || e.detail > 1) return
      pending = setTimeout(() => options.onRow!(Number(tr.dataset.index)), 250)
    })
    table.addEventListener('dblclick', () => clearTimeout(pending))
  }
  appendRows(table, result.rows, 0)
  return table
}

/** `start` numbers rows after the ones already drawn. */
export function appendRows(table: HTMLTableElement, rows: QueryResult['rows'], start: number): void {
  const body = table.tBodies[0] ?? table.createTBody()
  rows.forEach((row, i) => {
    const tr = body.insertRow()
    tr.dataset.index = String(start + i)
    const decorate = gridOptions.get(table)?.decorate
    tr.append(h('td', { class: 'n' }, String(start + i + 1)))
    row.forEach((value, c) => {
      const td = h('td')
      fillCell(td, value)
      tr.append(td)
      decorate?.(td, c, start + i)
    })
  })
}

/** Draws a value in a cell: NULL muted, numbers right-aligned, long text in a tooltip. */
export function fillCell(td: HTMLTableCellElement, value: Cell): void {
  td.className = value === null ? 'null' : typeof value === 'number' ? 'num' : ''
  td.title = typeof value === 'string' && value.length > 60 ? value : ''
  td.textContent = value === null ? 'NULL' : String(value)
}
