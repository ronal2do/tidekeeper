// The structure editor and the table creator: forms that turn into SchemaChanges, shown as the
// database's DDL before anything runs.
import { typesFor } from '../../src/ddl'
import type { ColumnDef, Connection, SchemaChange, TableRef, TableStructure } from '../../src/types'
import { errorBox, h, message } from './dom'

type Kind = Exclude<Connection['kind'], 'unknown'>

export type SchemaContext = {
  conn: Connection
  schema: string
  /** Every table of the database, for foreign key targets. */
  tables: TableRef[]
  /** Called after changes ran, with the table's name now (or null when it was dropped). */
  done: (table: string | null) => void
}

type ColumnRow = ColumnDef & { orig?: ColumnDef; dropped?: boolean }

let datalistCount = 0

/** A type field that suggests the database's common types. */
function typeInput(kind: Kind, value: string, onInput: (v: string) => void): HTMLElement {
  const id = `tk-types-${++datalistCount}`
  return h(
    'span',
    { class: 'type-field' },
    h('input', { class: 'mono', value, list: id, placeholder: 'type', oninput: (e: Event) => onInput((e.target as HTMLInputElement).value) }),
    h('datalist', { id }, ...typesFor(kind).map((t) => h('option', { value: t })))
  )
}

/** Review shows the DDL; Apply runs it. Both go through the worker so the SQL is the database's own. */
function reviewBar(ctx: SchemaContext, table: () => string, changes: () => SchemaChange[], applyLabel: string, after: (changes: SchemaChange[]) => string | null): HTMLElement {
  const out = h('pre', { class: 'ddl', hidden: true })
  const note = h('p', { class: 'note pad-x' })
  const review = h('button', {}, 'Review SQL')
  const apply = h('button', { class: 'primary', disabled: Boolean(ctx.conn.readOnly), title: ctx.conn.readOnly ? `${ctx.conn.name} is in read-only mode` : '' }, applyLabel)
  const ask = async (dryRun: boolean) => {
    const list = changes()
    if (!list.length) {
      note.textContent = 'Nothing changed yet.'
      note.dataset.tone = 'muted'
      return null
    }
    try {
      const answer = await orca.plugin.request('schema.change', { id: ctx.conn.id, schema: ctx.schema, table: table(), changes: list, ...(dryRun ? { dryRun } : {}) })
      out.textContent = answer.statements.map((s) => `${s};`).join('\n\n')
      out.hidden = false
      note.textContent = dryRun ? `${answer.statements.length} statement${answer.statements.length === 1 ? '' : 's'} will run.` : `Done: ${answer.ran} statement${answer.ran === 1 ? '' : 's'} ran.`
      note.dataset.tone = dryRun ? 'muted' : 'success'
      return list
    } catch (error) {
      note.textContent = message(error)
      note.dataset.tone = 'danger'
      return null
    }
  }
  review.addEventListener('click', () => void ask(true))
  apply.addEventListener('click', async () => {
    apply.disabled = true
    const ran = await ask(false)
    apply.disabled = false
    if (ran) setTimeout(() => ctx.done(after(ran)), 700)
  })
  return h('div', { class: 'stack schema-review' }, note, out, h('div', { class: 'pad-x actions' }, h('span', { class: 'grow' }), review, apply))
}

/** The structure, editable: columns, indexes, foreign keys, and the table itself. */
export function structureEditor(ctx: SchemaContext, t: TableRef, s: TableStructure): HTMLElement {
  const kind = ctx.conn.kind as Kind
  const sqlite = kind === 'sqlite'
  const cols: ColumnRow[] = s.columns.map((c) => ({ ...c, orig: c }))
  const droppedIndexes = new Set<string>()
  const droppedFks = new Set<string>()
  const newIndexes: { name: string; columns: string; unique: boolean }[] = []
  const newFks: { name: string; column: string; refTable: string; refColumn: string; onDelete: string }[] = []
  let rename = t.name

  const columnsBox = h('div', { class: 'schema-rows' })
  const indexBox = h('div', { class: 'schema-rows' })
  const fkBox = h('div', { class: 'schema-rows' })

  function drawColumns(): void {
    columnsBox.replaceChildren(
      h('div', { class: 'schema-row head' }, h('span', {}, 'name'), h('span', {}, 'type'), h('span', {}, 'null'), h('span', {}, 'default'), h('span', {})),
      ...cols.map((c) =>
        h(
          'div',
          { class: `schema-row${c.dropped ? ' dropped' : ''}${c.orig ? '' : ' added'}` },
          h('input', { class: 'mono', value: c.name, oninput: (e: Event) => (c.name = (e.target as HTMLInputElement).value) }),
          sqlite && c.orig ? h('span', { class: 'mono muted' }, c.type) : typeInput(kind, c.type, (v) => (c.type = v)),
          h('input', {
            type: 'checkbox',
            checked: c.nullable,
            disabled: sqlite && Boolean(c.orig),
            title: 'Allows NULL',
            onchange: (e: Event) => (c.nullable = (e.target as HTMLInputElement).checked)
          }),
          sqlite && c.orig
            ? h('span', { class: 'mono muted' }, c.default ?? '')
            : h('input', { class: 'mono', value: c.default ?? '', placeholder: c.orig ? '' : "e.g. 'x' or now()", oninput: (e: Event) => (c.default = (e.target as HTMLInputElement).value || null) }),
          h(
            'button',
            {
              class: 'icon',
              title: c.orig ? (c.dropped ? 'Keep column' : 'Drop column') : 'Remove',
              onclick: () => {
                if (!c.orig) cols.splice(cols.indexOf(c), 1)
                else c.dropped = !c.dropped
                drawColumns()
              }
            },
            c.dropped ? '↺' : '✕'
          )
        )
      ),
      h('button', { class: 'wide', onclick: () => (cols.push({ name: '', type: '', nullable: true, default: null }), drawColumns()) }, '+ Column')
    )
  }

  function drawIndexes(): void {
    indexBox.replaceChildren(
      ...s.indexes.map((i) =>
        h(
          'div',
          { class: `def-row${droppedIndexes.has(i.name) ? ' dropped' : ''}` },
          h('strong', {}, i.name),
          h('code', { class: 'grow' }, i.definition),
          /primary|pkey/i.test(i.name)
            ? null
            : h('button', { class: 'icon', title: 'Drop index', onclick: () => (droppedIndexes.has(i.name) ? droppedIndexes.delete(i.name) : droppedIndexes.add(i.name), drawIndexes()) }, droppedIndexes.has(i.name) ? '↺' : '✕')
        )
      ),
      ...newIndexes.map((i) =>
        h(
          'div',
          { class: 'def-row added' },
          h('input', { class: 'mono', value: i.name, placeholder: 'index name', oninput: (e: Event) => (i.name = (e.target as HTMLInputElement).value) }),
          h('input', { class: 'mono grow', value: i.columns, placeholder: 'columns, comma separated', oninput: (e: Event) => (i.columns = (e.target as HTMLInputElement).value) }),
          h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: i.unique, onchange: (e: Event) => (i.unique = (e.target as HTMLInputElement).checked) }), h('span', {}, 'unique')),
          h('button', { class: 'icon', onclick: () => (newIndexes.splice(newIndexes.indexOf(i), 1), drawIndexes()) }, '✕')
        )
      ),
      h('button', { class: 'wide', onclick: () => (newIndexes.push({ name: `${t.name}_idx_${newIndexes.length + 1}`, columns: '', unique: false }), drawIndexes()) }, '+ Index')
    )
  }

  function drawFks(): void {
    fkBox.replaceChildren(
      ...s.foreignKeys.map((k) =>
        h(
          'div',
          { class: `def-row${droppedFks.has(k.name) ? ' dropped' : ''}` },
          h('strong', {}, k.name),
          h('code', { class: 'grow' }, k.definition),
          sqlite ? null : h('button', { class: 'icon', title: 'Drop foreign key', onclick: () => (droppedFks.has(k.name) ? droppedFks.delete(k.name) : droppedFks.add(k.name), drawFks()) }, droppedFks.has(k.name) ? '↺' : '✕')
        )
      ),
      ...newFks.map((k) => {
        const tableSelect = h('select', { class: 'compact', onchange: (e: Event) => (k.refTable = (e.target as HTMLSelectElement).value) })
        for (const x of ctx.tables) tableSelect.append(new Option(x.name, x.name, false, x.name === k.refTable))
        const onDelete = h('select', { class: 'compact', title: 'ON DELETE', onchange: (e: Event) => (k.onDelete = (e.target as HTMLSelectElement).value) })
        for (const o of ['', 'CASCADE', 'SET NULL', 'RESTRICT', 'NO ACTION']) onDelete.append(new Option(o ? `on delete ${o.toLowerCase()}` : 'on delete: default', o, false, o === k.onDelete))
        return h(
          'div',
          { class: 'def-row added wrap' },
          h('input', { class: 'mono', value: k.column, placeholder: 'column', oninput: (e: Event) => (k.column = (e.target as HTMLInputElement).value) }),
          h('span', { class: 'muted' }, '→'),
          tableSelect,
          h('input', { class: 'mono', value: k.refColumn, placeholder: 'id', oninput: (e: Event) => (k.refColumn = (e.target as HTMLInputElement).value) }),
          onDelete,
          h('button', { class: 'icon', onclick: () => (newFks.splice(newFks.indexOf(k), 1), drawFks()) }, '✕')
        )
      }),
      sqlite
        ? h('p', { class: 'muted small' }, 'SQLite only takes foreign keys in CREATE TABLE.')
        : h(
            'button',
            { class: 'wide', onclick: () => (newFks.push({ name: '', column: '', refTable: ctx.tables[0]?.name ?? '', refColumn: 'id', onDelete: '' }), drawFks()) },
            '+ Foreign key'
          )
    )
  }

  function changes(): SchemaChange[] {
    const out: SchemaChange[] = []
    for (const c of cols) {
      if (!c.orig) {
        if (c.name.trim()) out.push({ op: 'addColumn', column: { name: c.name.trim(), type: c.type.trim(), nullable: c.nullable, default: c.default } })
        continue
      }
      if (c.dropped) {
        out.push({ op: 'dropColumn', name: c.orig.name })
        continue
      }
      const name = c.name.trim() || c.orig.name
      if (name !== c.orig.name) out.push({ op: 'renameColumn', from: c.orig.name, to: name })
      const type = c.type.trim() !== c.orig.type ? c.type.trim() : undefined
      const nullable = c.nullable !== c.orig.nullable ? c.nullable : undefined
      const dflt = (c.default ?? null) !== (c.orig.default ?? null) ? c.default : undefined
      if (type !== undefined || nullable !== undefined || dflt !== undefined) {
        out.push({
          op: 'alterColumn',
          current: { ...c.orig, name },
          ...(type !== undefined ? { type } : {}),
          ...(nullable !== undefined ? { nullable } : {}),
          ...(dflt !== undefined ? { default: dflt } : {})
        })
      }
    }
    for (const n of droppedFks) out.push({ op: 'dropForeignKey', name: n })
    for (const n of droppedIndexes) out.push({ op: 'dropIndex', name: n })
    for (const i of newIndexes) {
      const columns = i.columns.split(',').map((x) => x.trim()).filter(Boolean)
      if (i.name.trim() && columns.length) out.push({ op: 'addIndex', name: i.name.trim(), columns, unique: i.unique })
    }
    for (const k of newFks) {
      if (!k.column.trim() || !k.refTable) continue
      out.push({
        op: 'addForeignKey',
        name: k.name.trim() || `${t.name}_${k.column.trim()}_fkey`,
        columns: [k.column.trim()],
        refSchema: ctx.tables.find((x) => x.name === k.refTable)?.schema ?? ctx.schema,
        refTable: k.refTable,
        refColumns: [k.refColumn.trim() || 'id'],
        ...(k.onDelete ? { onDelete: k.onDelete } : {})
      })
    }
    if (rename.trim() && rename.trim() !== t.name) out.push({ op: 'renameTable', to: rename.trim() })
    return out
  }

  /** Truncate and drop run at once, after a second press. */
  function dangerButton(label: string, change: SchemaChange): HTMLElement {
    const b = h('button', { class: 'danger-text', disabled: Boolean(ctx.conn.readOnly) }, label)
    b.addEventListener('click', async () => {
      if (!b.dataset.armed) {
        b.dataset.armed = '1'
        b.textContent = `${label}: press again`
        setTimeout(() => {
          delete b.dataset.armed
          b.textContent = label
        }, 4000)
        return
      }
      try {
        await orca.plugin.request('schema.change', { id: ctx.conn.id, schema: ctx.schema, table: t.name, changes: [change] })
        ctx.done(change.op === 'dropTable' ? null : t.name)
      } catch (error) {
        b.after(errorBox(message(error)))
      }
    })
    return b
  }

  drawColumns()
  drawIndexes()
  drawFks()
  return h(
    'div',
    { class: 'schema-editor stack' },
    sqlite ? h('p', { class: 'muted small pad-x' }, 'SQLite can add, rename and drop columns, but not change their type, nullability or default in place.') : null,
    h('h4', { class: 'pad-x' }, 'Columns'),
    h('div', { class: 'pad-x' }, columnsBox),
    h('h4', { class: 'pad-x' }, 'Indexes'),
    h('div', { class: 'pad-x' }, indexBox),
    h('h4', { class: 'pad-x' }, 'Foreign keys'),
    h('div', { class: 'pad-x' }, fkBox),
    h('h4', { class: 'pad-x' }, 'Table'),
    h(
      'div',
      { class: 'pad-x def-row' },
      h('span', { class: 'muted' }, 'Name'),
      h('input', { class: 'mono grow', value: rename, oninput: (e: Event) => (rename = (e.target as HTMLInputElement).value) }),
      dangerButton(sqlite ? 'Delete all rows' : 'Truncate', { op: 'truncate' }),
      dangerButton('Drop table', { op: 'dropTable' })
    ),
    reviewBar(ctx, () => t.name, changes, 'Apply changes', (ran) => {
      const renamed = ran.find((c) => c.op === 'renameTable')
      return renamed && renamed.op === 'renameTable' ? renamed.to : t.name
    })
  )
}

/** A new table: name and columns, starting from an auto-incrementing id. */
export function tableCreator(ctx: SchemaContext): HTMLElement {
  const kind = ctx.conn.kind as Kind
  let name = ''
  const cols: ColumnDef[] = [
    { name: 'id', type: kind === 'sqlite' ? 'INTEGER' : 'bigint', nullable: false, default: null, pk: true, autoIncrement: true },
    { name: '', type: '', nullable: true, default: null }
  ]
  const box = h('div', { class: 'schema-rows' })
  function draw(): void {
    box.replaceChildren(
      h('div', { class: 'schema-row head create' }, h('span', {}, 'name'), h('span', {}, 'type'), h('span', {}, 'null'), h('span', {}, 'default'), h('span', {}, 'key'), h('span', {})),
      ...cols.map((c) =>
        h(
          'div',
          { class: 'schema-row create' },
          h('input', { class: 'mono', value: c.name, placeholder: 'column', oninput: (e: Event) => (c.name = (e.target as HTMLInputElement).value) }),
          typeInput(kind, c.type, (v) => (c.type = v)),
          h('input', { type: 'checkbox', checked: c.nullable, title: 'Allows NULL', onchange: (e: Event) => (c.nullable = (e.target as HTMLInputElement).checked) }),
          h('input', { class: 'mono', value: c.default ?? '', placeholder: c.autoIncrement ? 'auto' : "'x' or now()", disabled: Boolean(c.autoIncrement), oninput: (e: Event) => (c.default = (e.target as HTMLInputElement).value || null) }),
          h(
            'span',
            { class: 'key-flags' },
            h('label', { class: 'check', title: 'Primary key' }, h('input', { type: 'checkbox', checked: Boolean(c.pk), onchange: (e: Event) => ((c.pk = (e.target as HTMLInputElement).checked), draw()) }), h('span', {}, 'PK')),
            c.pk
              ? h('label', { class: 'check', title: 'Auto-increment' }, h('input', { type: 'checkbox', checked: Boolean(c.autoIncrement), onchange: (e: Event) => ((c.autoIncrement = (e.target as HTMLInputElement).checked), draw()) }), h('span', {}, 'auto'))
              : null
          ),
          h('button', { class: 'icon', onclick: () => (cols.splice(cols.indexOf(c), 1), draw()) }, '✕')
        )
      ),
      h('button', { class: 'wide', onclick: () => (cols.push({ name: '', type: '', nullable: true, default: null }), draw()) }, '+ Column')
    )
  }
  draw()
  const nameInput = h('input', { class: 'mono grow', placeholder: 'table_name', oninput: (e: Event) => (name = (e.target as HTMLInputElement).value.trim()) })
  // The name is read when Review or Create is pressed, not when the form is drawn.
  const review = reviewBar(
    ctx,
    () => name,
    () => (name ? [{ op: 'createTable', columns: cols.filter((c) => c.name.trim()).map((c) => ({ ...c, name: c.name.trim(), type: c.type.trim() })) }] : []),
    'Create table',
    () => name
  )
  return h(
    'div',
    { class: 'schema-editor stack' },
    h('div', { class: 'pad-x def-row' }, h('strong', {}, 'New table in'), h('span', { class: 'mono' }, ctx.schema), nameInput),
    h('div', { class: 'pad-x' }, box),
    review
  )
}
