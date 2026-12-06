// The schema as a diagram: one box per table, a curve per foreign key from the column that
// holds it to the key it points at. Drag to pan, wheel to zoom, click a table's title to open it.
import type { GraphTable } from '../../src/types'
import { errorBox, h, message } from './dom'

const SVG = 'http://www.w3.org/2000/svg'
const ROW = 18
const HEAD = 26
const MAX_COLUMNS = 14
const GAP_X = 70
const GAP_Y = 46

type Box = { t: GraphTable; key: string; x: number; y: number; w: number; h: number; shown: GraphTable['columns'] }

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, ...children: (Node | string)[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v))
  for (const c of children) el.append(c)
  return el
}

const keyOf = (schema: string, name: string) => `${schema}.${name}`

/**
 * Grid positions with related tables near each other: walk each connected group breadth-first
 * from its best-connected table, then fill rows in that order.
 */
function layout(tables: GraphTable[]): Box[] {
  const byKey = new Map(tables.map((t) => [keyOf(t.schema, t.name), t]))
  const links = new Map<string, Set<string>>()
  const link = (a: string, b: string) => {
    if (!byKey.has(a) || !byKey.has(b) || a === b) return
    ;(links.get(a) ?? links.set(a, new Set()).get(a)!).add(b)
    ;(links.get(b) ?? links.set(b, new Set()).get(b)!).add(a)
  }
  for (const t of tables) for (const k of t.foreignKeys) link(keyOf(t.schema, t.name), keyOf(k.refSchema, k.refTable))
  const degree = (k: string) => links.get(k)?.size ?? 0
  const order: string[] = []
  const seen = new Set<string>()
  for (const start of [...byKey.keys()].sort((a, b) => degree(b) - degree(a))) {
    if (seen.has(start)) continue
    const queue = [start]
    seen.add(start)
    while (queue.length) {
      const k = queue.shift()!
      order.push(k)
      for (const n of [...(links.get(k) ?? [])].sort((a, b) => degree(b) - degree(a))) {
        if (!seen.has(n)) {
          seen.add(n)
          queue.push(n)
        }
      }
    }
  }
  const boxes = order.map((k) => {
    const t = byKey.get(k)!
    // Keys first, then the columns that hold foreign keys, then the rest.
    const fkCols = new Set(t.foreignKeys.flatMap((f) => f.columns))
    const sorted = [...t.columns].sort((a, b) => Number(b.pk) - Number(a.pk) || Number(fkCols.has(b.name)) - Number(fkCols.has(a.name)))
    const shown = sorted.slice(0, MAX_COLUMNS)
    const longest = Math.max(t.name.length + 4, ...shown.map((c) => c.name.length + c.type.length + 3))
    const w = Math.min(280, Math.max(160, longest * 6.6 + 24))
    const rows = shown.length + (t.columns.length > MAX_COLUMNS ? 1 : 0)
    return { t, key: k, x: 0, y: 0, w, h: HEAD + Math.max(1, rows) * ROW + 6, shown }
  })
  const perRow = Math.max(1, Math.ceil(Math.sqrt(boxes.length * 1.4)))
  let y = 0
  for (let i = 0; i < boxes.length; i += perRow) {
    const row = boxes.slice(i, i + perRow)
    let x = 0
    for (const b of row) {
      b.x = x
      b.y = y
      x += b.w + GAP_X
    }
    y += Math.max(...row.map((b) => b.h)) + GAP_Y
  }
  return boxes
}

/** The y of a column's row inside its box, or of the title when the column is not drawn. */
function rowY(b: Box, column: string): number {
  const i = b.shown.findIndex((c) => c.name === column)
  return b.y + (i < 0 ? HEAD / 2 : HEAD + i * ROW + ROW / 2)
}

export async function showErd(container: HTMLElement, connectionId: string, open: (schema: string, table: string) => void): Promise<void> {
  container.replaceChildren(h('p', { class: 'hint' }, 'Reading every table’s columns and keys…'))
  let graph
  try {
    graph = await orca.plugin.request('schema.graph', { id: connectionId }, { timeoutMs: 120_000 })
  } catch (error) {
    container.replaceChildren(errorBox(message(error)))
    return
  }
  const boxes = layout(graph.tables)
  const byKey = new Map(boxes.map((b) => [b.key, b]))
  const root = svg('svg', { class: 'erd', role: 'img', 'aria-label': `Diagram of ${boxes.length} tables` })
  const world = svg('g', {})
  const edges = svg('g', { class: 'erd-edges' })
  world.append(edges)
  root.append(world)

  for (const b of boxes) {
    for (const k of b.t.foreignKeys) {
      const target = byKey.get(keyOf(k.refSchema, k.refTable))
      if (!target) continue
      const fromY = rowY(b, k.columns[0])
      const toY = rowY(target, k.refColumns[0])
      // Leave from the side facing the target; a self-reference loops out to the right.
      const self = target === b
      const rightward = self || target.x >= b.x + b.w / 2
      const x1 = rightward ? b.x + b.w : b.x
      const x2 = self ? b.x + b.w : rightward ? target.x : target.x + target.w
      const bend = self ? 40 : Math.max(30, Math.abs(x2 - x1) / 2)
      const d = `M${x1},${fromY} C${x1 + (rightward ? bend : -bend)},${fromY} ${x2 + (rightward && !self ? -bend : bend)},${toY} ${x2},${toY}`
      const path = svg('path', { d, class: 'erd-edge', 'data-from': b.key, 'data-to': target.key }, svg('title', {}, `${b.t.name}.${k.columns.join(', ')} → ${target.t.name}.${k.refColumns.join(', ')}`))
      edges.append(path)
      edges.append(svg('circle', { cx: x2, cy: toY, r: 3, class: 'erd-dot', 'data-from': b.key, 'data-to': target.key }))
    }
  }

  for (const b of boxes) {
    const fkCols = new Set(b.t.foreignKeys.flatMap((k) => k.columns))
    const g = svg('g', { class: `erd-table${b.t.kind === 'view' ? ' view' : ''}`, transform: `translate(${b.x},${b.y})`, 'data-key': b.key })
    g.append(svg('rect', { width: b.w, height: b.h, rx: 6, class: 'erd-box' }))
    g.append(svg('rect', { width: b.w, height: HEAD, rx: 6, class: 'erd-head' }))
    g.append(svg('rect', { y: HEAD - 6, width: b.w, height: 6, class: 'erd-head' }))
    const title = svg('text', { x: 10, y: 17, class: 'erd-title' }, b.t.name)
    g.append(title)
    b.shown.forEach((c, i) => {
      const y = HEAD + i * ROW + 13
      g.append(svg('text', { x: 10, y, class: `erd-col${c.pk ? ' pk' : ''}${fkCols.has(c.name) ? ' fk' : ''}` }, `${c.pk ? '🔑 ' : fkCols.has(c.name) ? '↗ ' : ''}${c.name}`))
      g.append(svg('text', { x: b.w - 10, y, class: 'erd-type', 'text-anchor': 'end' }, c.type.length > 18 ? `${c.type.slice(0, 17)}…` : c.type))
    })
    if (b.t.columns.length > MAX_COLUMNS) {
      g.append(svg('text', { x: 10, y: HEAD + MAX_COLUMNS * ROW + 13, class: 'erd-type' }, `+ ${b.t.columns.length - MAX_COLUMNS} more`))
    }
    g.addEventListener('mouseenter', () => mark(b.key, true))
    g.addEventListener('mouseleave', () => mark(b.key, false))
    title.addEventListener('click', () => open(b.t.schema, b.t.name))
    world.append(g)
  }

  /** Highlights a table's own keys and the tables they join. */
  function mark(key: string, on: boolean): void {
    root.classList.toggle('focus', on)
    for (const el of Array.from(root.querySelectorAll<SVGElement>('[data-from], [data-to]'))) {
      el.classList.toggle('lit', on && (el.dataset.from === key || el.dataset.to === key))
    }
    for (const el of Array.from(root.querySelectorAll<SVGElement>('.erd-table'))) {
      const linked = on && (el.dataset.key === key || Array.from(root.querySelectorAll<SVGElement>(`.lit[data-from="${key}"], .lit[data-to="${key}"]`)).some((p) => p.dataset.from === el.dataset.key || p.dataset.to === el.dataset.key))
      el.classList.toggle('lit', linked)
    }
  }

  // Pan and zoom by moving one transform.
  const width = Math.max(...boxes.map((b) => b.x + b.w), 1)
  const height = Math.max(...boxes.map((b) => b.y + b.h), 1)
  let scale = 1
  let tx = 0
  let ty = 0
  const apply = () => world.setAttribute('transform', `translate(${tx},${ty}) scale(${scale})`)
  const fit = () => {
    const r = root.getBoundingClientRect()
    scale = Math.min(1.2, Math.max(0.15, Math.min((r.width - 24) / width, (r.height - 24) / height)))
    tx = (r.width - width * scale) / 2
    ty = 12
    apply()
  }
  root.addEventListener('wheel', (e) => {
    e.preventDefault()
    const r = root.getBoundingClientRect()
    const px = e.clientX - r.left
    const py = e.clientY - r.top
    const next = Math.min(3, Math.max(0.1, scale * (e.deltaY < 0 ? 1.12 : 1 / 1.12)))
    tx = px - ((px - tx) * next) / scale
    ty = py - ((py - ty) * next) / scale
    scale = next
    apply()
  }, { passive: false })
  root.addEventListener('pointerdown', (down) => {
    if ((down.target as Element).closest('.erd-title')) return
    root.setPointerCapture(down.pointerId)
    root.classList.add('dragging')
    const start = { x: down.clientX - tx, y: down.clientY - ty }
    const move = (e: PointerEvent) => {
      tx = e.clientX - start.x
      ty = e.clientY - start.y
      apply()
    }
    root.addEventListener('pointermove', move)
    root.addEventListener('pointerup', () => (root.removeEventListener('pointermove', move), root.classList.remove('dragging')), { once: true })
  })

  const zoom = (f: number) => {
    const r = root.getBoundingClientRect()
    const next = Math.min(3, Math.max(0.1, scale * f))
    tx = r.width / 2 - ((r.width / 2 - tx) * next) / scale
    ty = r.height / 2 - ((r.height / 2 - ty) * next) / scale
    scale = next
    apply()
  }
  const exportSvg = async () => {
    const clone = root.cloneNode(true) as SVGSVGElement
    clone.setAttribute('xmlns', SVG)
    clone.setAttribute('viewBox', `-10 -10 ${width + 20} ${height + 20}`)
    ;(clone.firstChild as SVGGElement).removeAttribute('transform')
    const style = Array.from(document.styleSheets)
      .flatMap((s) => {
        try {
          return Array.from(s.cssRules).map((r) => r.cssText)
        } catch {
          return []
        }
      })
      .filter((t) => t.includes('erd'))
      .join('\n')
    clone.prepend(svg('style', {}, style.replace(/var\(--orca-[a-z-]+\)/g, (v) => getComputedStyle(document.documentElement).getPropertyValue(v.slice(4, -1)) || v)))
    await orca.files?.saveAs({ suggestedName: 'schema.svg', mimeType: 'image/svg+xml', data: new XMLSerializer().serializeToString(clone) })
  }

  container.replaceChildren(
    h(
      'div',
      { class: 'pad-x preview-head erd-bar' },
      h('strong', {}, 'Schema diagram'),
      h('span', { class: 'muted small grow' }, `${boxes.length} tables${graph.truncated ? ` of ${graph.total}` : ''} · ${boxes.reduce((n, b) => n + b.t.foreignKeys.length, 0)} relations`),
      h('button', { class: 'icon', title: 'Zoom out', onclick: () => zoom(1 / 1.25) }, '−'),
      h('button', { class: 'icon', title: 'Zoom in', onclick: () => zoom(1.25) }, '+'),
      h('button', { title: 'Fit the diagram', onclick: fit }, 'Fit'),
      orca.files ? h('button', { title: 'Save as SVG', onclick: () => void exportSvg() }, 'SVG') : null,
      h('button', { class: 'icon', title: 'Full height', onclick: () => (document.body.classList.toggle('erd-full'), setTimeout(fit, 50)) }, '⤢')
    ),
    root
  )
  requestAnimationFrame(fit)
}
