// A tiny element builder for the panel's hand-drawn views, plus the results grid both the SQL
// view and table previews draw.
import type { QueryResult } from '../../src/types'

type Props = Record<string, unknown> & { class?: string; dataset?: Record<string, string> }
type Child = Node | string | null | undefined | false

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') el.className = String(value)
    else if (key === 'dataset') Object.assign(el.dataset, value)
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value as EventListener)
    else if (key in el) (el as unknown as Record<string, unknown>)[key] = value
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

/** Rows as a grid with a sticky header and row numbers; `start` numbers rows after a page. */
export function resultTable(result: QueryResult, start = 0): HTMLTableElement {
  const table = h('table')
  const head = table.createTHead().insertRow()
  head.append(h('th', { class: 'n' }, '#'))
  for (const name of result.columns) head.append(h('th', {}, name))
  appendRows(table, result.rows, start)
  return table
}

export function appendRows(table: HTMLTableElement, rows: QueryResult['rows'], start: number): void {
  const body = table.tBodies[0] ?? table.createTBody()
  rows.forEach((row, i) => {
    const tr = body.insertRow()
    tr.append(h('td', { class: 'n' }, String(start + i + 1)))
    for (const value of row) {
      if (value === null) tr.append(h('td', { class: 'null' }, 'NULL'))
      else
        tr.append(
          h(
            'td',
            { class: typeof value === 'number' ? 'num' : undefined, title: typeof value === 'string' && value.length > 60 ? value : undefined },
            String(value)
          )
        )
    }
  })
}
