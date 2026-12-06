// Saved queries and query history, kept in the plugin's storage so every panel and .sql tab
// shares them; and the drawer that lists both.
import { h } from './dom'

export type SavedQuery = { id: string; name: string; sql: string; connectionId?: string; updatedAt: number }
export type HistoryEntry = { sql: string; connectionId: string; connectionName: string; at: number; ms: number; rows: number; ok: boolean }

const SAVED = 'queries.saved'
const HISTORY = 'queries.history'
const HISTORY_SIZE = 200

export async function savedQueries(): Promise<SavedQuery[]> {
  const v = await orca.storage.get(SAVED)
  return Array.isArray(v) ? (v as unknown as SavedQuery[]) : []
}

/** Saves under `name`, replacing a query of the same name. */
export async function saveQuery(name: string, sql: string, connectionId?: string): Promise<void> {
  const list = (await savedQueries()).filter((q) => q.name.toLowerCase() !== name.toLowerCase())
  list.unshift({ id: crypto.randomUUID(), name, sql, ...(connectionId ? { connectionId } : {}), updatedAt: Date.now() })
  await orca.storage.set(SAVED, list as never)
}

export async function deleteQuery(id: string): Promise<void> {
  await orca.storage.set(SAVED, (await savedQueries()).filter((q) => q.id !== id) as never)
}

export async function history(): Promise<HistoryEntry[]> {
  const v = await orca.storage.get(HISTORY)
  return Array.isArray(v) ? (v as unknown as HistoryEntry[]) : []
}

export async function remember(entry: HistoryEntry): Promise<void> {
  const list = await history()
  // Running the same statement again moves it to the top instead of repeating it.
  const rest = list.filter((e) => !(e.sql === entry.sql && e.connectionId === entry.connectionId))
  await orca.storage.set(HISTORY, [entry, ...rest].slice(0, HISTORY_SIZE) as never)
}

export async function clearHistory(): Promise<void> {
  await orca.storage.set(HISTORY, [])
}

function ago(at: number): string {
  const s = Math.round((Date.now() - at) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return new Date(at).toLocaleDateString()
}

let open: HTMLElement | null = null

/** A drawer with saved queries and history; picking one hands its SQL to `use`. */
export async function showLibrary(use: (sql: string) => void, tab: 'saved' | 'history' = 'saved'): Promise<void> {
  open?.remove()
  const [saved, past] = await Promise.all([savedQueries(), history()])
  let filter = ''
  const close = () => {
    drawer.remove()
    open = null
  }
  const list = h('div', { class: 'library-list' })
  const search = h('input', {
    type: 'search',
    placeholder: 'Filter',
    oninput: (e: Event) => {
      filter = (e.target as HTMLInputElement).value.toLowerCase()
      draw()
    }
  })
  const tabs = h(
    'span',
    { class: 'segmented small-seg', role: 'radiogroup', 'aria-label': 'Saved or history' },
    ...(['saved', 'history'] as const).map((t) =>
      h(
        'button',
        {
          role: 'radio',
          'aria-checked': String(t === tab),
          dataset: { tab: t },
          onclick: () => {
            tab = t
            for (const b of Array.from(tabs.querySelectorAll<HTMLButtonElement>('button'))) b.setAttribute('aria-checked', String(b.dataset.tab === t))
            draw()
          }
        },
        t === 'saved' ? `Saved (${saved.length})` : `History (${past.length})`
      )
    )
  )
  const row = (title: string, sub: string, sql: string, extra?: HTMLElement) =>
    h(
      'div',
      { class: 'library-row' },
      h(
        'button',
        { class: 'library-pick', title: sql, onclick: () => (close(), use(sql)) },
        h('span', { class: 'conn-name' }, title),
        h('span', { class: 'conn-detail' }, sub)
      ),
      extra ?? null
    )
  function deleteButton(id: string): HTMLElement {
    return h(
      'button',
      {
        class: 'icon danger',
        title: 'Delete saved query',
        onclick: async (e: Event) => {
          const b = e.currentTarget as HTMLButtonElement
          if (!b.dataset.armed) {
            b.dataset.armed = '1'
            b.textContent = 'Delete?'
            return
          }
          await deleteQuery(id)
          saved.splice(
            saved.findIndex((q) => q.id === id),
            1
          )
          draw()
        }
      },
      '✕'
    )
  }
  function draw(): void {
    const match = (text: string) => !filter || text.toLowerCase().includes(filter)
    const oneLine = (sql: string) => sql.replace(/\s+/g, ' ').slice(0, 120)
    if (tab === 'saved') {
      const items = saved.filter((q) => match(q.name) || match(q.sql))
      list.replaceChildren(
        ...(items.length
          ? items.map((q) => row(q.name, oneLine(q.sql), q.sql, deleteButton(q.id)))
          : [h('p', { class: 'muted pad' }, saved.length ? 'Nothing matches.' : 'No saved queries yet: write one and press Save.')])
      )
    } else {
      const items = past.filter((e) => match(e.sql) || match(e.connectionName))
      list.replaceChildren(
        ...(items.length
          ? items.map((e) =>
              row(oneLine(e.sql), `${e.ok ? '' : 'failed · '}${e.connectionName} · ${e.ok ? `${e.rows} rows · ` : ''}${e.ms} ms · ${ago(e.at)}`, e.sql)
            )
          : [h('p', { class: 'muted pad' }, past.length ? 'Nothing matches.' : 'Queries you run show up here.')])
      )
    }
  }
  const clear = h(
    'button',
    {
      class: 'icon small',
      title: 'Clear history',
      onclick: async () => {
        await clearHistory()
        past.length = 0
        draw()
      }
    },
    'Clear history'
  )
  const drawer = h(
    'aside',
    { class: 'drawer library', role: 'dialog', 'aria-label': 'Saved queries and history' },
    h('div', { class: 'drawer-head' }, tabs, h('span', { class: 'grow' }), clear, h('button', { class: 'icon', title: 'Close', onclick: close }, '✕')),
    h('div', { class: 'pad-x filter' }, search),
    list
  )
  drawer.addEventListener('keydown', (e) => e.key === 'Escape' && close())
  document.body.append(drawer)
  open = drawer
  draw()
  search.focus()
}
