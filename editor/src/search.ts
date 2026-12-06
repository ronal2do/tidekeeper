// Quick search (Ctrl+K): one box over connections, the open database's tables and saved queries.
import { h } from './dom'

export type SearchItem = { kind: 'connection' | 'table' | 'query'; label: string; detail: string; icon?: HTMLElement; pick: () => void }

let open: HTMLElement | null = null

/** Scores by prefix, then word start, then anywhere; nothing when the letters are not all there. */
function score(text: string, q: string): number {
  const t = text.toLowerCase()
  if (!q) return 1
  if (t.startsWith(q)) return 3
  if (t.includes(` ${q}`) || t.includes(`.${q}`) || t.includes(`_${q}`)) return 2
  if (t.includes(q)) return 1
  // Letters in order, as in "wsmem" for workspace_members.
  let i = 0
  for (const ch of t) if (ch === q[i]) i++
  return i === q.length ? 0.5 : 0
}

export function showSearch(items: () => Promise<SearchItem[]>): void {
  if (open) return void open.querySelector('input')?.focus()
  let all: SearchItem[] = []
  let shown: SearchItem[] = []
  let active = 0
  const list = h('div', { class: 'search-list', role: 'listbox' })
  const close = () => {
    overlay.remove()
    open = null
  }
  const draw = (q: string) => {
    shown = all
      .map((it) => ({ it, s: Math.max(score(it.label, q), score(it.detail, q) * 0.5) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 40)
      .map((x) => x.it)
    active = Math.min(active, Math.max(0, shown.length - 1))
    list.replaceChildren(
      ...(shown.length
        ? shown.map((it, i) =>
            h(
              'button',
              {
                class: `search-item${i === active ? ' active' : ''}`,
                role: 'option',
                'aria-selected': String(i === active),
                onclick: () => (close(), it.pick())
              },
              it.icon?.cloneNode(true) ?? h('span', { class: `search-kind ${it.kind}` }, it.kind === 'table' ? 'TBL' : 'SQL'),
              h('span', { class: 'conn-text' }, h('span', { class: 'conn-name' }, it.label), h('span', { class: 'conn-detail' }, it.detail))
            )
          )
        : [h('p', { class: 'muted pad' }, 'Nothing matches.')])
    )
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
  }
  const input = h('input', {
    type: 'search',
    placeholder: 'Search connections, tables and saved queries',
    oninput: () => {
      active = 0
      draw(input.value.trim().toLowerCase())
    },
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % Math.max(1, shown.length)
        draw(input.value.trim().toLowerCase())
      } else if (e.key === 'Enter' && shown[active]) {
        close()
        shown[active].pick()
      } else if (e.key === 'Escape') close()
    }
  })
  const overlay = h('div', { class: 'search-overlay', onclick: (e: Event) => e.target === overlay && close() }, h('div', { class: 'search-box' }, input, list))
  document.body.append(overlay)
  open = overlay
  input.focus()
  void items().then((found) => {
    all = found
    draw(input.value.trim().toLowerCase())
  })
}
