import {
  appendRows,
  autoMap,
  closeRowDetail,
  copyControl,
  errorBox,
  exportControl,
  fillCell,
  h,
  isRevealed,
  loadReveal,
  message,
  parseCsv,
  parseJsonRows,
  resultTable,
  savedQueries,
  setReveal,
  showRowDetail,
  shownDetail
} from "./chunk-BAWNAQ3W.js";
import "./chunk-U67V476Y.js";

// src/form-defaults.ts
function emptyForm() {
  return {
    name: "",
    kind: "postgres",
    mode: "host",
    host: "localhost",
    port: "5432",
    user: "",
    password: "",
    database: "",
    url: "",
    file: "",
    ssl: false,
    rejectUnauthorized: true,
    ca: "",
    readOnly: false,
    color: "none",
    icon: "",
    ssh: false,
    sshHost: "",
    sshPort: "22",
    sshUser: "",
    sshAuth: "auto",
    sshPassword: "",
    sshKeyPath: "",
    sshPassphrase: "",
    bastion: false,
    bastionHost: "",
    bastionPort: "22",
    bastionUser: "",
    bastionAuth: "auto",
    bastionPassword: "",
    bastionKeyPath: ""
  };
}
var DEFAULT_PORTS = {
  postgres: "5432",
  cockroach: "26257",
  mysql: "3306",
  mariadb: "3306",
  mssql: "1433",
  sqlite: ""
};
var LEGACY = { accent: "blue", success: "green", warning: "amber", danger: "red" };
function colorOf(color) {
  return LEGACY[color] ?? color;
}

// editor/src/erd.ts
var SVG = "http://www.w3.org/2000/svg";
var ROW = 18;
var HEAD = 26;
var MAX_COLUMNS = 14;
var GAP_X = 70;
var GAP_Y = 46;
function svg(tag, attrs, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const c of children) el.append(c);
  return el;
}
var keyOf = (schema, name) => `${schema}.${name}`;
function layout(tables2) {
  const byKey = new Map(tables2.map((t) => [keyOf(t.schema, t.name), t]));
  const links = /* @__PURE__ */ new Map();
  const link = (a, b) => {
    if (!byKey.has(a) || !byKey.has(b) || a === b) return;
    (links.get(a) ?? links.set(a, /* @__PURE__ */ new Set()).get(a)).add(b);
    (links.get(b) ?? links.set(b, /* @__PURE__ */ new Set()).get(b)).add(a);
  };
  for (const t of tables2) for (const k of t.foreignKeys) link(keyOf(t.schema, t.name), keyOf(k.refSchema, k.refTable));
  const degree = (k) => links.get(k)?.size ?? 0;
  const order = [];
  const seen = /* @__PURE__ */ new Set();
  for (const start of [...byKey.keys()].sort((a, b) => degree(b) - degree(a))) {
    if (seen.has(start)) continue;
    const queue = [start];
    seen.add(start);
    while (queue.length) {
      const k = queue.shift();
      order.push(k);
      for (const n of [...links.get(k) ?? []].sort((a, b) => degree(b) - degree(a))) {
        if (!seen.has(n)) {
          seen.add(n);
          queue.push(n);
        }
      }
    }
  }
  const boxes = order.map((k) => {
    const t = byKey.get(k);
    const fkCols = new Set(t.foreignKeys.flatMap((f) => f.columns));
    const sorted = [...t.columns].sort((a, b) => Number(b.pk) - Number(a.pk) || Number(fkCols.has(b.name)) - Number(fkCols.has(a.name)));
    const shown = sorted.slice(0, MAX_COLUMNS);
    const longest = Math.max(t.name.length + 4, ...shown.map((c) => c.name.length + c.type.length + 3));
    const w = Math.min(280, Math.max(160, longest * 6.6 + 24));
    const rows = shown.length + (t.columns.length > MAX_COLUMNS ? 1 : 0);
    return { t, key: k, x: 0, y: 0, w, h: HEAD + Math.max(1, rows) * ROW + 6, shown };
  });
  const perRow = Math.max(1, Math.ceil(Math.sqrt(boxes.length * 1.4)));
  let y = 0;
  for (let i = 0; i < boxes.length; i += perRow) {
    const row = boxes.slice(i, i + perRow);
    let x = 0;
    for (const b of row) {
      b.x = x;
      b.y = y;
      x += b.w + GAP_X;
    }
    y += Math.max(...row.map((b) => b.h)) + GAP_Y;
  }
  return boxes;
}
function rowY(b, column) {
  const i = b.shown.findIndex((c) => c.name === column);
  return b.y + (i < 0 ? HEAD / 2 : HEAD + i * ROW + ROW / 2);
}
async function showErd(container, connectionId, open2) {
  container.replaceChildren(h("p", { class: "hint" }, "Reading every table\u2019s columns and keys\u2026"));
  let graph;
  try {
    graph = await orca.plugin.request("schema.graph", { id: connectionId }, { timeoutMs: 12e4 });
  } catch (error) {
    container.replaceChildren(errorBox(message(error)));
    return;
  }
  const boxes = layout(graph.tables);
  const byKey = new Map(boxes.map((b) => [b.key, b]));
  const root = svg("svg", { class: "erd", role: "img", "aria-label": `Diagram of ${boxes.length} tables` });
  const world = svg("g", {});
  const edges = svg("g", { class: "erd-edges" });
  world.append(edges);
  root.append(world);
  for (const b of boxes) {
    for (const k of b.t.foreignKeys) {
      const target = byKey.get(keyOf(k.refSchema, k.refTable));
      if (!target) continue;
      const fromY = rowY(b, k.columns[0]);
      const toY = rowY(target, k.refColumns[0]);
      const self = target === b;
      const rightward = self || target.x >= b.x + b.w / 2;
      const x1 = rightward ? b.x + b.w : b.x;
      const x2 = self ? b.x + b.w : rightward ? target.x : target.x + target.w;
      const bend = self ? 40 : Math.max(30, Math.abs(x2 - x1) / 2);
      const d = `M${x1},${fromY} C${x1 + (rightward ? bend : -bend)},${fromY} ${x2 + (rightward && !self ? -bend : bend)},${toY} ${x2},${toY}`;
      const path = svg("path", { d, class: "erd-edge", "data-from": b.key, "data-to": target.key }, svg("title", {}, `${b.t.name}.${k.columns.join(", ")} \u2192 ${target.t.name}.${k.refColumns.join(", ")}`));
      edges.append(path);
      edges.append(svg("circle", { cx: x2, cy: toY, r: 3, class: "erd-dot", "data-from": b.key, "data-to": target.key }));
    }
  }
  for (const b of boxes) {
    const fkCols = new Set(b.t.foreignKeys.flatMap((k) => k.columns));
    const g = svg("g", { class: `erd-table${b.t.kind === "view" ? " view" : ""}`, transform: `translate(${b.x},${b.y})`, "data-key": b.key });
    g.append(svg("rect", { width: b.w, height: b.h, rx: 6, class: "erd-box" }));
    g.append(svg("rect", { width: b.w, height: HEAD, rx: 6, class: "erd-head" }));
    g.append(svg("rect", { y: HEAD - 6, width: b.w, height: 6, class: "erd-head" }));
    const title = svg("text", { x: 10, y: 17, class: "erd-title" }, b.t.name);
    g.append(title);
    b.shown.forEach((c, i) => {
      const y = HEAD + i * ROW + 13;
      g.append(svg("text", { x: 10, y, class: `erd-col${c.pk ? " pk" : ""}${fkCols.has(c.name) ? " fk" : ""}` }, `${c.pk ? "\u{1F511} " : fkCols.has(c.name) ? "\u2197 " : ""}${c.name}`));
      g.append(svg("text", { x: b.w - 10, y, class: "erd-type", "text-anchor": "end" }, c.type.length > 18 ? `${c.type.slice(0, 17)}\u2026` : c.type));
    });
    if (b.t.columns.length > MAX_COLUMNS) {
      g.append(svg("text", { x: 10, y: HEAD + MAX_COLUMNS * ROW + 13, class: "erd-type" }, `+ ${b.t.columns.length - MAX_COLUMNS} more`));
    }
    g.addEventListener("mouseenter", () => mark(b.key, true));
    g.addEventListener("mouseleave", () => mark(b.key, false));
    title.addEventListener("click", () => open2(b.t.schema, b.t.name));
    world.append(g);
  }
  function mark(key, on) {
    root.classList.toggle("focus", on);
    for (const el of Array.from(root.querySelectorAll("[data-from], [data-to]"))) {
      el.classList.toggle("lit", on && (el.dataset.from === key || el.dataset.to === key));
    }
    for (const el of Array.from(root.querySelectorAll(".erd-table"))) {
      const linked = on && (el.dataset.key === key || Array.from(root.querySelectorAll(`.lit[data-from="${key}"], .lit[data-to="${key}"]`)).some((p) => p.dataset.from === el.dataset.key || p.dataset.to === el.dataset.key));
      el.classList.toggle("lit", linked);
    }
  }
  const width = Math.max(...boxes.map((b) => b.x + b.w), 1);
  const height = Math.max(...boxes.map((b) => b.y + b.h), 1);
  let scale = 1;
  let tx = 0;
  let ty = 0;
  const apply = () => world.setAttribute("transform", `translate(${tx},${ty}) scale(${scale})`);
  const fit = () => {
    const r = root.getBoundingClientRect();
    scale = Math.min(1.2, Math.max(0.15, Math.min((r.width - 24) / width, (r.height - 24) / height)));
    tx = (r.width - width * scale) / 2;
    ty = 12;
    apply();
  };
  root.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = root.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const next = Math.min(3, Math.max(0.1, scale * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
    tx = px - (px - tx) * next / scale;
    ty = py - (py - ty) * next / scale;
    scale = next;
    apply();
  }, { passive: false });
  root.addEventListener("pointerdown", (down) => {
    if (down.target.closest(".erd-title")) return;
    root.setPointerCapture(down.pointerId);
    root.classList.add("dragging");
    const start = { x: down.clientX - tx, y: down.clientY - ty };
    const move = (e) => {
      tx = e.clientX - start.x;
      ty = e.clientY - start.y;
      apply();
    };
    root.addEventListener("pointermove", move);
    root.addEventListener("pointerup", () => (root.removeEventListener("pointermove", move), root.classList.remove("dragging")), { once: true });
  });
  const zoom = (f) => {
    const r = root.getBoundingClientRect();
    const next = Math.min(3, Math.max(0.1, scale * f));
    tx = r.width / 2 - (r.width / 2 - tx) * next / scale;
    ty = r.height / 2 - (r.height / 2 - ty) * next / scale;
    scale = next;
    apply();
  };
  const exportSvg = async () => {
    const clone = root.cloneNode(true);
    clone.setAttribute("xmlns", SVG);
    clone.setAttribute("viewBox", `-10 -10 ${width + 20} ${height + 20}`);
    clone.firstChild.removeAttribute("transform");
    const style = Array.from(document.styleSheets).flatMap((s) => {
      try {
        return Array.from(s.cssRules).map((r) => r.cssText);
      } catch {
        return [];
      }
    }).filter((t) => t.includes("erd")).join("\n");
    clone.prepend(svg("style", {}, style.replace(/var\(--orca-[a-z-]+\)/g, (v) => getComputedStyle(document.documentElement).getPropertyValue(v.slice(4, -1)) || v)));
    await orca.files?.saveAs({ suggestedName: "schema.svg", mimeType: "image/svg+xml", data: new XMLSerializer().serializeToString(clone) });
  };
  container.replaceChildren(
    h(
      "div",
      { class: "pad-x preview-head erd-bar" },
      h("strong", {}, "Schema diagram"),
      h("span", { class: "muted small grow" }, `${boxes.length} tables${graph.truncated ? ` of ${graph.total}` : ""} \xB7 ${boxes.reduce((n, b) => n + b.t.foreignKeys.length, 0)} relations`),
      h("button", { class: "icon", title: "Zoom out", onclick: () => zoom(1 / 1.25) }, "\u2212"),
      h("button", { class: "icon", title: "Zoom in", onclick: () => zoom(1.25) }, "+"),
      h("button", { title: "Fit the diagram", onclick: fit }, "Fit"),
      orca.files ? h("button", { title: "Save as SVG", onclick: () => void exportSvg() }, "SVG") : null,
      h("button", { class: "icon", title: "Full height", onclick: () => (document.body.classList.toggle("erd-full"), setTimeout(fit, 50)) }, "\u2922")
    ),
    root
  );
  requestAnimationFrame(fit);
}

// editor/src/search.ts
var open = null;
function score(text, q) {
  const t = text.toLowerCase();
  if (!q) return 1;
  if (t.startsWith(q)) return 3;
  if (t.includes(` ${q}`) || t.includes(`.${q}`) || t.includes(`_${q}`)) return 2;
  if (t.includes(q)) return 1;
  let i = 0;
  for (const ch of t) if (ch === q[i]) i++;
  return i === q.length ? 0.5 : 0;
}
function showSearch(items) {
  if (open) return void open.querySelector("input")?.focus();
  let all2 = [];
  let shown = [];
  let active = 0;
  const list = h("div", { class: "search-list", role: "listbox" });
  const close = () => {
    overlay.remove();
    open = null;
  };
  const draw = (q) => {
    shown = all2.map((it) => ({ it, s: Math.max(score(it.label, q), score(it.detail, q) * 0.5) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 40).map((x) => x.it);
    active = Math.min(active, Math.max(0, shown.length - 1));
    list.replaceChildren(
      ...shown.length ? shown.map(
        (it, i) => h(
          "button",
          {
            class: `search-item${i === active ? " active" : ""}`,
            role: "option",
            "aria-selected": String(i === active),
            onclick: () => (close(), it.pick())
          },
          it.icon?.cloneNode(true) ?? h("span", { class: `search-kind ${it.kind}` }, it.kind === "table" ? "TBL" : "SQL"),
          h("span", { class: "conn-text" }, h("span", { class: "conn-name" }, it.label), h("span", { class: "conn-detail" }, it.detail))
        )
      ) : [h("p", { class: "muted pad" }, "Nothing matches.")]
    );
    list.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  };
  const input = h("input", {
    type: "search",
    placeholder: "Search connections, tables and saved queries",
    oninput: () => {
      active = 0;
      draw(input.value.trim().toLowerCase());
    },
    onkeydown: (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        active = (active + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % Math.max(1, shown.length);
        draw(input.value.trim().toLowerCase());
      } else if (e.key === "Enter" && shown[active]) {
        close();
        shown[active].pick();
      } else if (e.key === "Escape") close();
    }
  });
  const overlay = h("div", { class: "search-overlay", onclick: (e) => e.target === overlay && close() }, h("div", { class: "search-box" }, input, list));
  document.body.append(overlay);
  open = overlay;
  input.focus();
  void items().then((found) => {
    all2 = found;
    draw(input.value.trim().toLowerCase());
  });
}

// src/ddl.ts
var family = (kind) => kind === "cockroach" ? "postgres" : kind === "mariadb" ? "mysql" : kind;
var COMMON_TYPES = {
  postgres: ["text", "varchar(255)", "integer", "bigint", "numeric(12,2)", "boolean", "date", "timestamptz", "jsonb", "uuid", "bytea"],
  mysql: ["varchar(255)", "text", "int", "bigint", "decimal(12,2)", "tinyint(1)", "date", "datetime", "timestamp", "json", "blob"],
  mssql: ["nvarchar(255)", "nvarchar(max)", "int", "bigint", "decimal(12,2)", "bit", "date", "datetime2", "uniqueidentifier", "varbinary(max)"],
  sqlite: ["TEXT", "INTEGER", "REAL", "NUMERIC", "BLOB"]
};
function typesFor(kind) {
  return COMMON_TYPES[family(kind)] ?? COMMON_TYPES.postgres;
}

// editor/src/schema-editor.ts
var datalistCount = 0;
function typeInput(kind, value, onInput) {
  const id = `tk-types-${++datalistCount}`;
  return h(
    "span",
    { class: "type-field" },
    h("input", { class: "mono", value, list: id, placeholder: "type", oninput: (e) => onInput(e.target.value) }),
    h("datalist", { id }, ...typesFor(kind).map((t) => h("option", { value: t })))
  );
}
function reviewBar(ctx, table, changes, applyLabel, after) {
  const out = h("pre", { class: "ddl", hidden: true });
  const note = h("p", { class: "note pad-x" });
  const review = h("button", {}, "Review SQL");
  const apply = h("button", { class: "primary", disabled: Boolean(ctx.conn.readOnly), title: ctx.conn.readOnly ? `${ctx.conn.name} is in read-only mode` : "" }, applyLabel);
  const ask = async (dryRun) => {
    const list = changes();
    if (!list.length) {
      note.textContent = "Nothing changed yet.";
      note.dataset.tone = "muted";
      return null;
    }
    try {
      const answer = await orca.plugin.request("schema.change", { id: ctx.conn.id, schema: ctx.schema, table: table(), changes: list, ...dryRun ? { dryRun } : {} });
      out.textContent = answer.statements.map((s) => `${s};`).join("\n\n");
      out.hidden = false;
      note.textContent = dryRun ? `${answer.statements.length} statement${answer.statements.length === 1 ? "" : "s"} will run.` : `Done: ${answer.ran} statement${answer.ran === 1 ? "" : "s"} ran.`;
      note.dataset.tone = dryRun ? "muted" : "success";
      return list;
    } catch (error) {
      note.textContent = message(error);
      note.dataset.tone = "danger";
      return null;
    }
  };
  review.addEventListener("click", () => void ask(true));
  apply.addEventListener("click", async () => {
    apply.disabled = true;
    const ran = await ask(false);
    apply.disabled = false;
    if (ran) setTimeout(() => ctx.done(after(ran)), 700);
  });
  return h("div", { class: "stack schema-review" }, note, out, h("div", { class: "pad-x actions" }, h("span", { class: "grow" }), review, apply));
}
function structureEditor(ctx, t, s) {
  const kind = ctx.conn.kind;
  const sqlite = kind === "sqlite";
  const cols = s.columns.map((c) => ({ ...c, orig: c }));
  const droppedIndexes = /* @__PURE__ */ new Set();
  const droppedFks = /* @__PURE__ */ new Set();
  const newIndexes = [];
  const newFks = [];
  let rename = t.name;
  const columnsBox = h("div", { class: "schema-rows" });
  const indexBox = h("div", { class: "schema-rows" });
  const fkBox = h("div", { class: "schema-rows" });
  function drawColumns() {
    columnsBox.replaceChildren(
      h("div", { class: "schema-row head" }, h("span", {}, "name"), h("span", {}, "type"), h("span", {}, "null"), h("span", {}, "default"), h("span", {})),
      ...cols.map(
        (c) => h(
          "div",
          { class: `schema-row${c.dropped ? " dropped" : ""}${c.orig ? "" : " added"}` },
          h("input", { class: "mono", value: c.name, oninput: (e) => c.name = e.target.value }),
          sqlite && c.orig ? h("span", { class: "mono muted" }, c.type) : typeInput(kind, c.type, (v) => c.type = v),
          h("input", {
            type: "checkbox",
            checked: c.nullable,
            disabled: sqlite && Boolean(c.orig),
            title: "Allows NULL",
            onchange: (e) => c.nullable = e.target.checked
          }),
          sqlite && c.orig ? h("span", { class: "mono muted" }, c.default ?? "") : h("input", { class: "mono", value: c.default ?? "", placeholder: c.orig ? "" : "e.g. 'x' or now()", oninput: (e) => c.default = e.target.value || null }),
          h(
            "button",
            {
              class: "icon",
              title: c.orig ? c.dropped ? "Keep column" : "Drop column" : "Remove",
              onclick: () => {
                if (!c.orig) cols.splice(cols.indexOf(c), 1);
                else c.dropped = !c.dropped;
                drawColumns();
              }
            },
            c.dropped ? "\u21BA" : "\u2715"
          )
        )
      ),
      h("button", { class: "wide", onclick: () => (cols.push({ name: "", type: "", nullable: true, default: null }), drawColumns()) }, "+ Column")
    );
  }
  function drawIndexes() {
    indexBox.replaceChildren(
      ...s.indexes.map(
        (i) => h(
          "div",
          { class: `def-row${droppedIndexes.has(i.name) ? " dropped" : ""}` },
          h("strong", {}, i.name),
          h("code", { class: "grow" }, i.definition),
          /primary|pkey/i.test(i.name) ? null : h("button", { class: "icon", title: "Drop index", onclick: () => (droppedIndexes.has(i.name) ? droppedIndexes.delete(i.name) : droppedIndexes.add(i.name), drawIndexes()) }, droppedIndexes.has(i.name) ? "\u21BA" : "\u2715")
        )
      ),
      ...newIndexes.map(
        (i) => h(
          "div",
          { class: "def-row added" },
          h("input", { class: "mono", value: i.name, placeholder: "index name", oninput: (e) => i.name = e.target.value }),
          h("input", { class: "mono grow", value: i.columns, placeholder: "columns, comma separated", oninput: (e) => i.columns = e.target.value }),
          h("label", { class: "check" }, h("input", { type: "checkbox", checked: i.unique, onchange: (e) => i.unique = e.target.checked }), h("span", {}, "unique")),
          h("button", { class: "icon", onclick: () => (newIndexes.splice(newIndexes.indexOf(i), 1), drawIndexes()) }, "\u2715")
        )
      ),
      h("button", { class: "wide", onclick: () => (newIndexes.push({ name: `${t.name}_idx_${newIndexes.length + 1}`, columns: "", unique: false }), drawIndexes()) }, "+ Index")
    );
  }
  function drawFks() {
    fkBox.replaceChildren(
      ...s.foreignKeys.map(
        (k) => h(
          "div",
          { class: `def-row${droppedFks.has(k.name) ? " dropped" : ""}` },
          h("strong", {}, k.name),
          h("code", { class: "grow" }, k.definition),
          sqlite ? null : h("button", { class: "icon", title: "Drop foreign key", onclick: () => (droppedFks.has(k.name) ? droppedFks.delete(k.name) : droppedFks.add(k.name), drawFks()) }, droppedFks.has(k.name) ? "\u21BA" : "\u2715")
        )
      ),
      ...newFks.map((k) => {
        const tableSelect = h("select", { class: "compact", onchange: (e) => k.refTable = e.target.value });
        for (const x of ctx.tables) tableSelect.append(new Option(x.name, x.name, false, x.name === k.refTable));
        const onDelete = h("select", { class: "compact", title: "ON DELETE", onchange: (e) => k.onDelete = e.target.value });
        for (const o of ["", "CASCADE", "SET NULL", "RESTRICT", "NO ACTION"]) onDelete.append(new Option(o ? `on delete ${o.toLowerCase()}` : "on delete: default", o, false, o === k.onDelete));
        return h(
          "div",
          { class: "def-row added wrap" },
          h("input", { class: "mono", value: k.column, placeholder: "column", oninput: (e) => k.column = e.target.value }),
          h("span", { class: "muted" }, "\u2192"),
          tableSelect,
          h("input", { class: "mono", value: k.refColumn, placeholder: "id", oninput: (e) => k.refColumn = e.target.value }),
          onDelete,
          h("button", { class: "icon", onclick: () => (newFks.splice(newFks.indexOf(k), 1), drawFks()) }, "\u2715")
        );
      }),
      sqlite ? h("p", { class: "muted small" }, "SQLite only takes foreign keys in CREATE TABLE.") : h(
        "button",
        { class: "wide", onclick: () => (newFks.push({ name: "", column: "", refTable: ctx.tables[0]?.name ?? "", refColumn: "id", onDelete: "" }), drawFks()) },
        "+ Foreign key"
      )
    );
  }
  function changes() {
    const out = [];
    for (const c of cols) {
      if (!c.orig) {
        if (c.name.trim()) out.push({ op: "addColumn", column: { name: c.name.trim(), type: c.type.trim(), nullable: c.nullable, default: c.default } });
        continue;
      }
      if (c.dropped) {
        out.push({ op: "dropColumn", name: c.orig.name });
        continue;
      }
      const name = c.name.trim() || c.orig.name;
      if (name !== c.orig.name) out.push({ op: "renameColumn", from: c.orig.name, to: name });
      const type = c.type.trim() !== c.orig.type ? c.type.trim() : void 0;
      const nullable = c.nullable !== c.orig.nullable ? c.nullable : void 0;
      const dflt = (c.default ?? null) !== (c.orig.default ?? null) ? c.default : void 0;
      if (type !== void 0 || nullable !== void 0 || dflt !== void 0) {
        out.push({
          op: "alterColumn",
          current: { ...c.orig, name },
          ...type !== void 0 ? { type } : {},
          ...nullable !== void 0 ? { nullable } : {},
          ...dflt !== void 0 ? { default: dflt } : {}
        });
      }
    }
    for (const n of droppedFks) out.push({ op: "dropForeignKey", name: n });
    for (const n of droppedIndexes) out.push({ op: "dropIndex", name: n });
    for (const i of newIndexes) {
      const columns = i.columns.split(",").map((x) => x.trim()).filter(Boolean);
      if (i.name.trim() && columns.length) out.push({ op: "addIndex", name: i.name.trim(), columns, unique: i.unique });
    }
    for (const k of newFks) {
      if (!k.column.trim() || !k.refTable) continue;
      out.push({
        op: "addForeignKey",
        name: k.name.trim() || `${t.name}_${k.column.trim()}_fkey`,
        columns: [k.column.trim()],
        refSchema: ctx.tables.find((x) => x.name === k.refTable)?.schema ?? ctx.schema,
        refTable: k.refTable,
        refColumns: [k.refColumn.trim() || "id"],
        ...k.onDelete ? { onDelete: k.onDelete } : {}
      });
    }
    if (rename.trim() && rename.trim() !== t.name) out.push({ op: "renameTable", to: rename.trim() });
    return out;
  }
  function dangerButton(label, change) {
    const b = h("button", { class: "danger-text", disabled: Boolean(ctx.conn.readOnly) }, label);
    b.addEventListener("click", async () => {
      if (!b.dataset.armed) {
        b.dataset.armed = "1";
        b.textContent = `${label}: press again`;
        setTimeout(() => {
          delete b.dataset.armed;
          b.textContent = label;
        }, 4e3);
        return;
      }
      try {
        await orca.plugin.request("schema.change", { id: ctx.conn.id, schema: ctx.schema, table: t.name, changes: [change] });
        ctx.done(change.op === "dropTable" ? null : t.name);
      } catch (error) {
        b.after(errorBox(message(error)));
      }
    });
    return b;
  }
  drawColumns();
  drawIndexes();
  drawFks();
  return h(
    "div",
    { class: "schema-editor stack" },
    sqlite ? h("p", { class: "muted small pad-x" }, "SQLite can add, rename and drop columns, but not change their type, nullability or default in place.") : null,
    h("h4", { class: "pad-x" }, "Columns"),
    h("div", { class: "pad-x" }, columnsBox),
    h("h4", { class: "pad-x" }, "Indexes"),
    h("div", { class: "pad-x" }, indexBox),
    h("h4", { class: "pad-x" }, "Foreign keys"),
    h("div", { class: "pad-x" }, fkBox),
    h("h4", { class: "pad-x" }, "Table"),
    h(
      "div",
      { class: "pad-x def-row" },
      h("span", { class: "muted" }, "Name"),
      h("input", { class: "mono grow", value: rename, oninput: (e) => rename = e.target.value }),
      dangerButton(sqlite ? "Delete all rows" : "Truncate", { op: "truncate" }),
      dangerButton("Drop table", { op: "dropTable" })
    ),
    reviewBar(ctx, () => t.name, changes, "Apply changes", (ran) => {
      const renamed = ran.find((c) => c.op === "renameTable");
      return renamed && renamed.op === "renameTable" ? renamed.to : t.name;
    })
  );
}
function tableCreator(ctx) {
  const kind = ctx.conn.kind;
  let name = "";
  const cols = [
    { name: "id", type: kind === "sqlite" ? "INTEGER" : "bigint", nullable: false, default: null, pk: true, autoIncrement: true },
    { name: "", type: "", nullable: true, default: null }
  ];
  const box = h("div", { class: "schema-rows" });
  function draw() {
    box.replaceChildren(
      h("div", { class: "schema-row head create" }, h("span", {}, "name"), h("span", {}, "type"), h("span", {}, "null"), h("span", {}, "default"), h("span", {}, "key"), h("span", {})),
      ...cols.map(
        (c) => h(
          "div",
          { class: "schema-row create" },
          h("input", { class: "mono", value: c.name, placeholder: "column", oninput: (e) => c.name = e.target.value }),
          typeInput(kind, c.type, (v) => c.type = v),
          h("input", { type: "checkbox", checked: c.nullable, title: "Allows NULL", onchange: (e) => c.nullable = e.target.checked }),
          h("input", { class: "mono", value: c.default ?? "", placeholder: c.autoIncrement ? "auto" : "'x' or now()", disabled: Boolean(c.autoIncrement), oninput: (e) => c.default = e.target.value || null }),
          h(
            "span",
            { class: "key-flags" },
            h("label", { class: "check", title: "Primary key" }, h("input", { type: "checkbox", checked: Boolean(c.pk), onchange: (e) => (c.pk = e.target.checked, draw()) }), h("span", {}, "PK")),
            c.pk ? h("label", { class: "check", title: "Auto-increment" }, h("input", { type: "checkbox", checked: Boolean(c.autoIncrement), onchange: (e) => (c.autoIncrement = e.target.checked, draw()) }), h("span", {}, "auto")) : null
          ),
          h("button", { class: "icon", onclick: () => (cols.splice(cols.indexOf(c), 1), draw()) }, "\u2715")
        )
      ),
      h("button", { class: "wide", onclick: () => (cols.push({ name: "", type: "", nullable: true, default: null }), draw()) }, "+ Column")
    );
  }
  draw();
  const nameInput = h("input", { class: "mono grow", placeholder: "table_name", oninput: (e) => name = e.target.value.trim() });
  const review = reviewBar(
    ctx,
    () => name,
    () => name ? [{ op: "createTable", columns: cols.filter((c) => c.name.trim()).map((c) => ({ ...c, name: c.name.trim(), type: c.type.trim() })) }] : [],
    "Create table",
    () => name
  );
  return h(
    "div",
    { class: "schema-editor stack" },
    h("div", { class: "pad-x def-row" }, h("strong", {}, "New table in"), h("span", { class: "mono" }, ctx.schema), nameInput),
    h("div", { class: "pad-x" }, box),
    review
  );
}

// editor/src/app.ts
var PAGE = 100;
var LAST_PANE = "panel.pane";
var LAST_OPEN = "panel.lastOpen";
var tablesLoading = Promise.resolve();
var URL_EXAMPLES = {
  postgres: "postgresql://user:pass@host/db?sslmode=require",
  cockroach: "postgresql://user:pass@host:26257/defaultdb?sslmode=verify-full",
  mysql: "mysql://user:pass@host:3306/db",
  mariadb: "mariadb://user:pass@host:3306/db",
  mssql: "sqlserver://host:1433;database=db;user=sa;password=\u2026;encrypt=true",
  sqlite: ""
};
var DATABASE_HINTS = {
  postgres: "postgres",
  cockroach: "defaultdb",
  mysql: "optional",
  mariadb: "optional",
  mssql: "master",
  sqlite: ""
};
var COLORS = [
  { value: "none", label: "None" },
  { value: "red", label: "Red, for production" },
  { value: "orange", label: "Orange" },
  { value: "amber", label: "Amber, for staging" },
  { value: "green", label: "Green, for local" },
  { value: "teal", label: "Teal" },
  { value: "blue", label: "Blue" },
  { value: "indigo", label: "Indigo" },
  { value: "purple", label: "Purple" },
  { value: "pink", label: "Pink" },
  { value: "gray", label: "Gray" }
];
var ICONS = ["\u{1F418}", "\u{1F42C}", "\u{1F9AD}", "\u{1FAB3}", "\u{1F5C4}\uFE0F", "\u{1F9EA}", "\u{1F680}", "\u{1F3ED}", "\u{1F3D7}\uFE0F", "\u{1F6E0}\uFE0F", "\u{1F4B3}", "\u{1F4CA}", "\u{1F4E6}", "\u{1F512}", "\u{1F30D}", "\u2601\uFE0F", "\u{1F433}", "\u{1F9FE}", "\u{1F464}", "\u{1F6D2}", "\u{1F4E8}", "\u26A1", "\u{1F525}", "\u2B50"];
var KIND_GLYPH = {
  postgres: "PG",
  cockroach: "CR",
  mysql: "MY",
  mariadb: "MA",
  mssql: "MS",
  sqlite: "SQ",
  unknown: "?"
};
var KIND_LABEL = {
  postgres: "Postgres",
  cockroach: "CockroachDB",
  mysql: "MySQL",
  mariadb: "MariaDB",
  mssql: "SQL Server",
  sqlite: "SQLite",
  unknown: "unknown"
};
var colorClass = (conn) => `c-${conn.color ? colorOf(conn.color) : "none"}`;
function connIcon(conn) {
  return conn.icon ? h("span", { class: `conn-icon emoji ${colorClass(conn)}`, "aria-hidden": "true" }, conn.icon) : h("span", { class: `conn-icon glyph k-${conn.kind} ${colorClass(conn)}`, title: KIND_LABEL[conn.kind] }, KIND_GLYPH[conn.kind]);
}
var TYPES = [
  { value: "postgres", label: "Postgres" },
  { value: "sqlite", label: "SQLite" },
  { value: "mysql", label: "MySQL" },
  { value: "mariadb", label: "MariaDB" },
  { value: "mssql", label: "SQL Server" },
  { value: "cockroach", label: "CockroachDB" }
];
var $ = (id) => document.getElementById(id);
var listing = null;
var currentId = null;
var tables = null;
var tablesError = null;
var filter = "";
var all = () => listing ? [...listing.detected, ...listing.saved] : [];
var current = () => all().find((c) => c.id === currentId);
function show(view) {
  for (const section of Array.from(document.querySelectorAll(".view"))) {
    section.classList.toggle("active", section.id === `view-${view}`);
  }
}
function showPane(pane) {
  for (const tab of Array.from(document.querySelectorAll(".tabs button"))) {
    tab.setAttribute("aria-selected", String(tab.dataset.pane === pane));
  }
  for (const el of Array.from(document.querySelectorAll(".pane"))) {
    el.classList.toggle("active", el.id === `pane-${pane}`);
  }
  void orca.storage.set(LAST_PANE, pane);
}
function select(conn) {
  window.dispatchEvent(new CustomEvent("tk:select", { detail: { id: conn.id } }));
  currentId = conn.id;
  testNote = null;
  filter = "";
  tablesLoading = loadTables();
  renderHead();
  show("workbench");
  void orca.storage.set(LAST_OPEN, { conn: conn.id });
}
function back() {
  renderConnections();
  show("connections");
}
async function loadListing() {
  try {
    listing = await orca.plugin.request("conn.list");
    renderConnections();
  } catch (error) {
    $("view-connections").replaceChildren(errorBox(message(error)));
  }
}
function revealButton() {
  const on = isRevealed();
  return h(
    "button",
    {
      class: `icon reveal${on ? " on" : ""}`,
      title: on ? "Hide users and hosts" : "Show users and hosts",
      "aria-pressed": String(on),
      onclick: async () => {
        await setReveal(!isRevealed());
        renderConnections();
        renderHead();
      }
    },
    "\u{1F441}"
  );
}
function badge(text, color = "none") {
  return h("span", { class: `badge ${colorClass({ color: color === "none" ? void 0 : color })}` }, text);
}
function connectionRow(conn) {
  const actions = conn.source === "saved" ? h(
    "span",
    { class: "row-actions" },
    h("button", { class: "icon", title: "Edit", onclick: (e) => (e.stopPropagation(), void editConnection(conn.id)) }, "\u270E"),
    h("button", { class: "icon danger", title: "Remove", onclick: (e) => (e.stopPropagation(), confirmRemove(e.currentTarget, conn)) }, "\u2715")
  ) : null;
  return h(
    "button",
    {
      class: `conn${conn.id === currentId ? " current" : ""}`,
      disabled: Boolean(conn.unsupported),
      title: conn.unsupported ?? shownDetail(conn),
      onclick: () => select(conn)
    },
    connIcon(conn),
    h(
      "span",
      { class: "conn-text" },
      h("span", { class: "conn-name" }, conn.name),
      h("span", { class: "conn-detail" }, [conn.readOnly ? "read-only" : "", shownDetail(conn), conn.unsupported ?? ""].filter(Boolean).join(" \xB7 "))
    ),
    badge(KIND_LABEL[conn.kind], conn.color ?? "none"),
    actions
  );
}
function confirmRemove(button, conn) {
  if (button.dataset.armed) {
    void orca.plugin.request("conn.remove", { id: conn.id }).then(() => {
      if (currentId === conn.id) currentId = null;
      return loadListing();
    });
    return;
  }
  button.dataset.armed = "1";
  button.textContent = "Remove?";
  setTimeout(() => {
    delete button.dataset.armed;
    button.textContent = "\u2715";
  }, 3e3);
}
function renderConnections() {
  if (!listing) return;
  const l = listing;
  $("view-connections").replaceChildren(
    h(
      "div",
      { class: "pad stack" },
      h(
        "div",
        { class: "section" },
        h("div", { class: "section-title with-action" }, h("span", { class: "grow" }, l.workspace ? `In ${l.workspace.name}` : "This workspace"), revealButton()),
        l.detected.length ? h("div", { class: "list" }, ...l.detected.map(connectionRow)) : h("p", { class: "muted" }, l.workspace ? "No DATABASE_URL or SQLite file here yet." : "Focus a workspace on this machine to find its databases.")
      ),
      h(
        "div",
        { class: "section" },
        h("div", { class: "section-title" }, "Saved"),
        l.saved.length ? h("div", { class: "list" }, ...l.saved.map(connectionRow)) : h("p", { class: "muted" }, "Nothing saved yet.")
      ),
      h("button", { class: "primary wide", onclick: () => openForm({ form: emptyForm(), hasPassword: false }) }, "+ New connection"),
      h("button", { class: "wide", title: "Search connections, tables and saved queries", onclick: () => showSearch(searchItems) }, "Search\u2026 (Ctrl+K)")
    )
  );
}
async function editConnection(id) {
  try {
    const { form, hasPassword } = await orca.plugin.request("conn.get", { id });
    openForm({ id, form, hasPassword });
  } catch (error) {
    $("view-connections").prepend(errorBox(message(error)));
  }
}
function field(label, control, hint) {
  return h("label", { class: "field" }, h("span", { class: "field-label" }, label), control, hint ? h("span", { class: "hint-text" }, hint) : null);
}
function openForm(editing) {
  const f = { ...editing.form };
  const note = h("p", { class: "note" });
  const keep = editing.hasPassword ? "Saved; leave blank to keep it" : "";
  let busy = false;
  const input = (key, attrs = {}) => h("input", {
    value: String(f[key] ?? ""),
    oninput: (e) => {
      ;
      f[key] = e.target.value;
      note.textContent = "";
    },
    ...attrs
  });
  const check = (key, label, hint) => h(
    "label",
    { class: "check" },
    h("input", {
      type: "checkbox",
      checked: Boolean(f[key]),
      onchange: (e) => {
        ;
        f[key] = e.target.checked;
        draw();
      }
    }),
    h("span", {}, label, hint ? h("span", { class: "hint-text" }, hint) : null)
  );
  const choice = (key, options) => {
    const el = h("select", {
      onchange: (e) => {
        const value = e.target.value;
        if (key === "kind" && Object.values(DEFAULT_PORTS).includes(f.port)) f.port = DEFAULT_PORTS[value];
        f[key] = value;
        draw();
      }
    });
    for (const o of options) {
      const opt = new Option(o.label, o.value, false, f[key] === o.value);
      opt.disabled = Boolean(o.disabled);
      el.append(opt);
    }
    return el;
  };
  const setNote = (ok, text) => {
    note.textContent = text;
    note.dataset.tone = ok ? "success" : "danger";
  };
  async function importUrl(url) {
    if (!url.trim()) return;
    try {
      Object.assign(f, (await orca.plugin.request("conn.parseUrl", { url })).form);
      draw();
      setNote(true, "Filled in from the URL.");
    } catch (error) {
      setNote(false, message(error));
    }
  }
  async function act(kind) {
    if (busy) return;
    busy = true;
    setNote(true, kind === "test" ? "Connecting\u2026" : "Saving\u2026");
    note.dataset.tone = "muted";
    const input2 = editing.id ? { id: editing.id, form: f } : { form: f };
    try {
      if (kind === "test") {
        const answer = await orca.plugin.request("conn.testForm", input2);
        setNote(answer.ok, answer.ok ? `Connected: ${answer.message} \xB7 ${answer.ms} ms` : answer.message);
      } else {
        const conn = await orca.plugin.request("conn.save", input2);
        await loadListing();
        select(conn);
      }
    } catch (error) {
      setNote(false, message(error));
    } finally {
      busy = false;
    }
  }
  function hopFields(prefix, what) {
    const k = (name) => `${prefix}${name}`;
    const auth = f[k("Auth")];
    return h(
      "div",
      { class: "stack" },
      h("div", { class: "two" }, field(`${what} host`, input(k("Host"), { placeholder: "bastion.example.com" })), field("Port", input(k("Port"), { inputMode: "numeric" }))),
      field(`${what} user`, input(k("User"), { placeholder: "ubuntu" })),
      field(
        "Authentication",
        choice(k("Auth"), [
          { value: "auto", label: "Automatic: agent, then default key" },
          { value: "key", label: "Private key file" },
          { value: "password", label: "Password" }
        ])
      ),
      auth === "password" ? field("SSH password", input(k("Password"), { type: "password", placeholder: keep })) : null,
      auth === "key" ? field("Private key file", input(k("KeyPath"), { placeholder: "~/.ssh/id_ed25519" })) : null,
      auth === "key" && prefix === "ssh" ? field("Key passphrase (optional)", input("sshPassphrase", { type: "password", placeholder: keep })) : null
    );
  }
  function sshSection() {
    return h(
      "details",
      { class: "box", open: f.ssh },
      h("summary", {}, "SSH tunnel", h("span", { class: "muted" }, f.ssh ? ` \xB7 via ${f.bastion ? `${f.bastionHost || "bastion"} \u2192 ` : ""}${f.sshHost || "SSH host"}` : " \xB7 off")),
      h(
        "div",
        { class: "stack" },
        check("ssh", "Connect through SSH", "The database host and port above are as the SSH server sees them, often localhost."),
        f.ssh ? hopFields("ssh", "SSH") : null,
        f.ssh ? check("bastion", "Hop through a bastion host first") : null,
        f.ssh && f.bastion ? hopFields("bastion", "Bastion") : null
      )
    );
  }
  function draw() {
    const example = URL_EXAMPLES[f.kind];
    const urlBox = h("input", { type: "password", placeholder: example });
    const server = f.kind !== "sqlite" ? h(
      "div",
      { class: "stack" },
      field(
        "Import from URL",
        h(
          "div",
          { class: "inline" },
          urlBox,
          h("button", { onclick: () => void importUrl(urlBox.value) }, "Import")
        )
      ),
      h(
        "div",
        { class: "segmented", role: "radiogroup", "aria-label": "Connection mode" },
        ...["host", "url"].map(
          (mode) => h(
            "button",
            {
              role: "radio",
              "aria-checked": String(f.mode === mode),
              onclick: () => {
                f.mode = mode;
                draw();
              }
            },
            mode === "host" ? "Host and port" : "URL"
          )
        )
      ),
      f.mode === "host" ? h(
        "div",
        { class: "stack" },
        h("div", { class: "two" }, field("Host", input("host")), field("Port", input("port", { inputMode: "numeric" }))),
        h("div", { class: "two" }, field("User", input("user")), field("Password", input("password", { type: "password", placeholder: keep }))),
        field("Default database", input("database", { placeholder: DATABASE_HINTS[f.kind] })),
        h(
          "details",
          { class: "box", open: f.ssl },
          h("summary", {}, "SSL", h("span", { class: "muted" }, f.ssl ? f.rejectUnauthorized ? " \xB7 on, verifying" : " \xB7 on, trusting any certificate" : " \xB7 off")),
          h(
            "div",
            { class: "stack" },
            check("ssl", "Enable SSL"),
            f.ssl ? check("rejectUnauthorized", "Reject unauthorized", "Refuse a certificate no trusted CA signed. Turn off only for self-signed servers you trust.") : null,
            f.ssl ? field("CA certificate (optional)", input("ca", { placeholder: "C:\\certs\\ca.pem" })) : null
          )
        ),
        sshSection()
      ) : field("URL", input("url", { type: "password", placeholder: keep || example }))
    ) : field("Database file", input("file", { placeholder: "C:\\path\\app.db" }));
    $("view-connections").replaceChildren(
      h(
        "div",
        { class: "pad stack" },
        h(
          "div",
          { class: "form-head" },
          h("button", { class: "icon", title: "Back", onclick: back }, "\u2190"),
          h("h3", {}, editing.id ? "Edit connection" : "New connection")
        ),
        field("Connection type", choice("kind", TYPES)),
        server,
        check("readOnly", "Read-only mode", "Tidekeeper refuses writes on this connection, whatever Allow writes says."),
        field("Connection name", input("name", { placeholder: "Staging" })),
        field(
          "Color",
          h(
            "div",
            { class: "swatches", role: "radiogroup", "aria-label": "Color" },
            ...COLORS.map(
              (c) => h("button", {
                class: `swatch c-${c.value}`,
                role: "radio",
                title: c.label,
                "aria-label": c.label,
                "aria-checked": String(f.color === c.value),
                onclick: () => {
                  f.color = c.value;
                  draw();
                }
              })
            )
          )
        ),
        field(
          "Icon",
          h(
            "div",
            { class: "icon-grid", role: "radiogroup", "aria-label": "Icon" },
            h(
              "button",
              {
                class: "icon-pick",
                role: "radio",
                title: `No icon: show ${KIND_LABEL[f.kind]}`,
                "aria-checked": String(!f.icon),
                onclick: () => {
                  f.icon = "";
                  draw();
                }
              },
              connIcon({ kind: f.kind, color: f.color === "none" ? void 0 : f.color })
            ),
            ...ICONS.map(
              (icon) => h(
                "button",
                {
                  class: "icon-pick",
                  role: "radio",
                  "aria-checked": String(f.icon === icon),
                  onclick: () => {
                    f.icon = icon;
                    draw();
                  }
                },
                icon
              )
            )
          )
        ),
        note,
        h(
          "div",
          { class: "actions" },
          h("span", { class: "muted small" }, "Kept in Orca's encrypted secrets."),
          h("button", { onclick: () => void act("test") }, "Test"),
          h("button", { class: "primary", onclick: () => void act("save") }, "Save")
        )
      )
    );
  }
  show("connections");
  draw();
}
var testNote = null;
function renderHead() {
  const conn = current();
  const head = $("wb-head");
  if (!conn) {
    head.replaceChildren();
    return;
  }
  const parts = [
    h("button", { class: "icon", title: "Back to connections", onclick: back }, "\u2190"),
    connIcon(conn),
    h("span", { class: "grow conn-text" }, h("strong", { class: "conn-name" }, conn.name), h("span", { class: "conn-detail" }, shownDetail(conn))),
    conn.readOnly ? badge("read-only") : null,
    badge(KIND_LABEL[conn.kind], conn.color ?? "none"),
    revealButton(),
    h("button", { class: "icon", title: "Search (Ctrl+K)", onclick: () => showSearch(searchItems) }, "\u2315"),
    h("button", { class: "icon", title: "Test connection", onclick: () => void testCurrent() }, "\u2713"),
    conn.source === "saved" ? h("button", { class: "icon", title: "Edit connection", onclick: () => void editConnection(conn.id) }, "\u270E") : null
  ];
  head.replaceChildren(...parts.filter((p) => p !== null));
  if (testNote) head.append(h("p", { class: "note head-note", dataset: { tone: testNote.ok ? "success" : "danger" } }, testNote.text));
}
async function testCurrent() {
  const conn = current();
  if (!conn) return;
  testNote = { ok: true, text: "Connecting\u2026" };
  renderHead();
  const answer = await orca.plugin.request("conn.test", { id: conn.id });
  testNote = { ok: answer.ok, text: answer.ok ? `${answer.message} \xB7 ${answer.ms} ms` : answer.message };
  renderHead();
}
async function loadTables() {
  const conn = current();
  tables = null;
  tablesError = null;
  renderTables();
  if (!conn || conn.unsupported) return;
  try {
    const answer = await orca.plugin.request("schema.tables", { id: conn.id });
    if (current()?.id !== conn.id) return;
    tables = answer.tables;
  } catch (error) {
    tables = [];
    tablesError = message(error);
  }
  renderTables();
}
var qualified = (t) => ["public", "main", "dbo"].includes(t.schema) ? t.name : `${t.schema}.${t.name}`;
function quote(name) {
  const kind = current()?.kind;
  if (kind === "mysql" || kind === "mariadb") return `\`${name.replace(/`/g, "``")}\``;
  if (kind === "mssql") return `[${name.replace(/]/g, "]]")}]`;
  return `"${name.replace(/"/g, '""')}"`;
}
var DEFAULT_SCHEMAS = ["public", "main", "dbo"];
var sqlName = (t) => DEFAULT_SCHEMAS.includes(t.schema) ? quote(t.name) : `${quote(t.schema)}.${quote(t.name)}`;
var selectSome = (t) => current()?.kind === "mssql" ? `SELECT TOP 100 * FROM ${sqlName(t)};` : `SELECT * FROM ${sqlName(t)} LIMIT 100;`;
function renderTables() {
  const pane = $("pane-tables");
  if (!current()) {
    pane.replaceChildren();
    return;
  }
  if (!tables) {
    pane.replaceChildren(h("p", { class: "pad muted" }, "Reading tables\u2026"));
    return;
  }
  const list = h("div", { class: "list tables-list" });
  const drawList = () => {
    const f = filter.toLowerCase();
    const visible = (tables ?? []).filter((t) => qualified(t).toLowerCase().includes(f));
    list.replaceChildren(
      ...visible.length ? visible.map(
        (t) => h(
          "div",
          { class: "table-row", dataset: { key: qualified(t) } },
          h("button", { class: "table-name", title: "Preview rows", onclick: () => void preview(t) }, h("span", { class: "kind" }, t.kind === "view" ? "\u25EB" : "\u25A6"), qualified(t)),
          h(
            "button",
            {
              class: "icon small",
              title: "Open SELECT \u2026 LIMIT 100 in Query",
              onclick: () => {
                showPane("query");
                window.dispatchEvent(new CustomEvent("tk:run", { detail: { sql: selectSome(t) } }));
              }
            },
            "Query"
          )
        )
      ) : [h("p", { class: "muted pad" }, tables?.length ? "No table matches." : "No tables.")]
    );
  };
  const search = h("input", {
    type: "search",
    placeholder: `Filter ${tables.length} tables`,
    value: filter,
    oninput: (e) => {
      filter = e.target.value;
      drawList();
    }
  });
  drawList();
  const create = h(
    "button",
    {
      title: current()?.readOnly ? "Read-only connection" : "Create a table",
      disabled: Boolean(current()?.readOnly),
      onclick: () => $("results").replaceChildren(tableCreator(schemaContext()))
    },
    "+ Table"
  );
  const diagram = h(
    "button",
    {
      title: "Diagram of the tables and their foreign keys",
      onclick: () => void showErd($("results"), current().id, (schema, name) => {
        const ref = tables?.find((x) => x.schema === schema && x.name === name);
        if (ref) void preview(ref);
      })
    },
    "Diagram"
  );
  pane.replaceChildren(...tablesError ? [errorBox(tablesError)] : [], h("div", { class: "pad-x filter inline" }, search, diagram, create), list);
}
function schemaContext() {
  const conn = current();
  const schema = tables?.find((x) => DEFAULT_SCHEMAS.includes(x.schema))?.schema ?? tables?.[0]?.schema ?? (conn.kind === "mssql" ? "dbo" : conn.kind === "sqlite" ? "main" : conn.kind === "mysql" || conn.kind === "mariadb" ? conn.detail.split("/").pop()?.split(" ")[0] || "" : "public");
  return {
    conn,
    schema,
    tables: tables ?? [],
    done: async (table) => {
      await loadTables();
      const next = table && tables?.find((x) => x.name === table);
      if (next) void preview(next);
      else $("results").replaceChildren(h("p", { class: "hint" }, table === null ? "Table dropped." : "Done."));
    }
  };
}
var literal = (v) => v === null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`;
var uneditable = (v) => typeof v === "string" && (v.length >= 401 && v.endsWith("\u2026") || /^\\x[0-9a-f]*…?$/.test(v));
async function preview(t, initialWhere = "") {
  const conn = current();
  if (!conn) return;
  void orca.storage.set(LAST_OPEN, { conn: conn.id, table: qualified(t) });
  for (const row of Array.from(document.querySelectorAll(".table-row"))) {
    row.classList.toggle("current", row.dataset.key === qualified(t));
  }
  const results = $("results");
  let mode = "data";
  let where = initialWhere;
  let sort = null;
  let columns = [];
  const rows = [];
  let table = null;
  const updates = /* @__PURE__ */ new Map();
  const deletes = /* @__PURE__ */ new Set();
  const inserts = [];
  const staged = () => updates.size + deletes.size + inserts.length;
  let structure = null;
  const structureReady = orca.plugin.request("table.structure", { id: conn.id, schema: t.schema, table: t.name }).then((s) => structure = s).catch(() => null);
  const pkColumns = () => structure?.columns.filter((c) => c.pk).map((c) => c.name) ?? [];
  const fkFor = (column) => structure?.foreignKeys.find((k) => k.columns.length === 1 && k.columns[0] === column);
  const canEdit = () => !conn.readOnly && pkColumns().length > 0 && t.kind === "table";
  const status = h("span", { class: "muted small grow" });
  const body = h("div", { class: "grid" });
  const more = h("button", { class: "wide" }, "Load more");
  const editNote = h("span", { class: "muted small" });
  const stageBar = h("div", { class: "stage-bar", hidden: true });
  const tabs = h(
    "span",
    { class: "segmented small-seg", role: "radiogroup", "aria-label": "Data or structure" },
    ...["data", "structure"].map(
      (m) => h("button", { role: "radio", "aria-checked": String(m === mode), dataset: { mode: m }, onclick: () => setMode(m) }, m === "data" ? "Data" : "Structure")
    )
  );
  const filterBox = h("input", {
    type: "search",
    class: "mono",
    value: where,
    placeholder: "WHERE \u2026   e.g. status = 'active' AND created_at > now() - interval '7 days'",
    onkeydown: (e) => {
      if (e.key === "Enter") {
        where = e.target.value;
        void reload();
      }
    },
    onsearch: (e) => {
      if (!e.target.value && where) {
        where = "";
        void reload();
      }
    }
  });
  const exporter = exportControl(() => ({
    name: t.name,
    sqlTable: sqlName(t),
    page: (offset, limit) => orca.plugin.request("table.preview", {
      id: conn.id,
      schema: t.schema,
      table: t.name,
      limit,
      offset,
      full: true,
      ...where ? { where } : {},
      ...sort ? { orderBy: sort } : {}
    })
  }));
  const importButton = h(
    "button",
    {
      title: conn.readOnly ? `${conn.name} is in read-only mode` : "Insert rows from a CSV or JSON file",
      disabled: Boolean(conn.readOnly),
      onclick: () => pickImport(conn, t, () => void preview(t))
    },
    "Import\u2026"
  );
  const addRow = h("button", { title: "Stage a new row", onclick: () => stageInsert() }, "+ Row");
  const filterRow = h("div", { class: "pad-x filter-row" }, filterBox);
  const copier = copyControl(() => rows.length ? { columns, rows } : null);
  const tools = h("div", { class: "pad-x tools" }, exporter, copier, importButton, addRow, editNote);
  results.replaceChildren(
    h("div", { class: "pad-x preview-head" }, h("strong", {}, qualified(t)), tabs, status),
    tools,
    filterRow,
    body,
    more,
    stageBar
  );
  function setMode(m) {
    if (m === mode) return;
    if (staged()) return blocked();
    mode = m;
    for (const b of Array.from(tabs.querySelectorAll("button"))) b.setAttribute("aria-checked", String(b.dataset.mode === m));
    filterRow.hidden = m !== "data";
    tools.hidden = m !== "data";
    if (m === "data") void reload();
    else void showStructure();
  }
  function blocked() {
    stageBar.classList.add("shake");
    setTimeout(() => stageBar.classList.remove("shake"), 400);
  }
  async function reload() {
    if (staged()) return blocked();
    rows.length = 0;
    table = null;
    body.replaceChildren(h("p", { class: "hint" }, `Reading ${qualified(t)}\u2026`));
    more.hidden = true;
    await page();
  }
  async function page() {
    more.disabled = true;
    try {
      const [result] = await Promise.all([
        orca.plugin.request("table.preview", {
          id: conn.id,
          schema: t.schema,
          table: t.name,
          limit: PAGE,
          offset: rows.length,
          ...where ? { where } : {},
          ...sort ? { orderBy: sort } : {}
        }),
        structureReady
      ]);
      if (mode !== "data") return;
      columns = result.columns;
      const start = rows.length;
      rows.push(...result.rows);
      if (!table) {
        table = resultTable(result, {
          sort,
          onSort: (next) => {
            if (staged()) return blocked();
            sort = next;
            void reload();
          },
          onRow: (i) => openRow(i),
          decorate
        });
        table.addEventListener("dblclick", (e) => {
          const td = e.target.closest("td");
          const tr = td?.parentElement;
          if (td && tr?.dataset.index !== void 0 && td.cellIndex > 0) editCell(td, Number(tr.dataset.index), td.cellIndex - 1);
        });
        body.replaceChildren(table);
      } else appendRows(table, result.rows, start);
      status.textContent = `${rows.length}${result.truncated ? "+" : ""} rows${where ? " (filtered)" : ""} \xB7 ${result.ms} ms`;
      more.hidden = !result.truncated;
      addRow.hidden = !canEdit();
      editNote.textContent = conn.readOnly ? "Read-only connection" : t.kind !== "table" ? "Views are read-only" : canEdit() ? "Double-click a cell to edit" : structure ? "No primary key: rows cannot be edited" : "";
    } catch (error) {
      body.replaceChildren(errorBox(message(error)));
      status.textContent = "";
    } finally {
      more.disabled = false;
    }
  }
  function decorate(td, column, row) {
    const name = columns[column];
    const changed = updates.get(row);
    if (changed && name in changed) {
      fillCell(td, changed[name]);
      td.classList.add("changed");
      td.title = `Was: ${rows[row]?.[column] ?? "NULL"}`;
    }
    if (deletes.has(row)) td.classList.add("deleted");
    const fk = fkFor(name);
    const value = changed && name in changed ? changed[name] : rows[row]?.[column];
    if (fk && value !== null && value !== void 0) {
      td.classList.add("fk");
      td.append(
        h(
          "button",
          {
            class: "fk-jump",
            title: `Open ${fk.refTable} where ${fk.refColumns[0]} = ${value}`,
            onclick: (e) => {
              e.stopPropagation();
              followKey(fk.refSchema, fk.refTable, fk.refColumns[0], value);
            }
          },
          "\u2197"
        )
      );
    }
  }
  function followKey(schema, refTable, column, value) {
    if (staged()) return blocked();
    const ref = tables?.find((x) => x.name === refTable && x.schema === schema) ?? { schema, name: refTable, kind: "table" };
    void preview(ref, value === null ? "" : `${quote(column)} = ${literal(value)}`);
  }
  function redraw(row) {
    const tr = table?.querySelector(`tbody tr[data-index="${row}"]`);
    if (!tr) return;
    rows[row].forEach((v, c) => {
      const td = tr.cells[c + 1];
      td.classList.remove("changed", "deleted", "fk", "editing");
      fillCell(td, v);
      decorate(td, c, row);
    });
    drawStageBar();
  }
  function editCell(td, row, column) {
    if (!canEdit() || deletes.has(row)) return;
    const name = columns[column];
    const original = rows[row][column];
    const current2 = updates.get(row)?.[name] ?? original;
    if (uneditable(current2)) {
      editNote.textContent = "That value is cut short or binary here; change it with a query.";
      return;
    }
    const input = h("input", { class: "cell-input", value: current2 === null ? "" : String(current2), placeholder: current2 === null ? "NULL" : "" });
    let done = false;
    const finish = (next) => {
      if (done) return;
      done = true;
      if (next !== void 0 && !(next === "" && current2 === null)) {
        const set = { ...updates.get(row) ?? {} };
        if (String(next) === String(original) && next === null === (original === null)) delete set[name];
        else set[name] = next;
        if (Object.keys(set).length) updates.set(row, set);
        else updates.delete(row);
      }
      redraw(row);
    };
    const commit = (next) => finish(next);
    const setNull = h("button", { class: "cell-null", title: "Set NULL", onmousedown: (e) => (e.preventDefault(), commit(null)) }, "\u2205");
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") commit(input.value);
      if (e.key === "Escape") finish(void 0);
    });
    input.addEventListener("blur", () => finish(input.value));
    td.replaceChildren(input, setNull);
    td.classList.add("editing");
    input.focus();
    input.select();
  }
  function openRow(i) {
    const shown = columns.map((c, k) => updates.get(i) && c in updates.get(i) ? updates.get(i)[c] : rows[i][k]);
    const links = Object.fromEntries(
      columns.map((c, k) => [k, fkFor(c), shown[k]]).filter(([, fk, v]) => fk && v !== null).map(([k, fk, v]) => [k, { label: `Open ${fk.refTable} \u2197`, go: () => followKey(fk.refSchema, fk.refTable, fk.refColumns[0], v) }])
    );
    const actions = canEdit() ? [
      h(
        "button",
        {
          class: deletes.has(i) ? "" : "danger-text",
          onclick: () => {
            if (deletes.has(i)) deletes.delete(i);
            else deletes.add(i);
            closeRowDetail();
            redraw(i);
          }
        },
        deletes.has(i) ? "Keep row" : "Delete row"
      )
    ] : [];
    showRowDetail(columns, shown, `${qualified(t)} \xB7 row ${i + 1}`, { links, actions });
  }
  function stageInsert() {
    if (!canEdit() || !table) return;
    const values = {};
    inserts.push(values);
    const tr = h("tr", { class: "inserted" }, h("td", { class: "n" }, "+"));
    for (const c of columns) {
      const col = structure?.columns.find((x) => x.name === c);
      const input = h("input", {
        class: "cell-input",
        placeholder: col?.default != null || col?.pk ? "default" : col?.nullable ? "NULL" : "",
        oninput: (e) => {
          const v = e.target.value;
          if (v === "") delete values[c];
          else values[c] = v;
        }
      });
      tr.append(h("td", { class: "editing" }, input));
    }
    const cancel = h("button", {
      class: "icon small",
      title: "Drop this new row",
      onclick: () => {
        inserts.splice(inserts.indexOf(values), 1);
        tr.remove();
        drawStageBar();
      }
    }, "\u2715");
    tr.cells[0].append(cancel);
    table.tBodies[0].prepend(tr);
    tr.querySelector("input")?.focus();
    drawStageBar();
  }
  function edits() {
    const keyOf2 = (i) => Object.fromEntries(pkColumns().map((c) => [c, rows[i][columns.indexOf(c)]]));
    return [
      ...[...updates.entries()].filter(([i]) => !deletes.has(i)).map(([i, set]) => ({ op: "update", key: keyOf2(i), set })),
      ...inserts.map((values) => ({ op: "insert", values: { ...values } })),
      ...[...deletes].map((i) => ({ op: "delete", key: keyOf2(i) }))
    ];
  }
  function discard() {
    updates.clear();
    deletes.clear();
    inserts.length = 0;
    table?.querySelectorAll("tr.inserted").forEach((tr) => tr.remove());
    rows.forEach((_, i) => redraw(i));
    drawStageBar();
  }
  function drawStageBar() {
    const n = staged();
    stageBar.hidden = n === 0;
    if (!n) return;
    const note = h("span", { class: "note" });
    const run = async (dryRun, button) => {
      button.disabled = true;
      try {
        const answer = await orca.plugin.request("table.apply", { id: conn.id, schema: t.schema, table: t.name, edits: edits(), ...dryRun ? { dryRun } : {} });
        if (dryRun) {
          try {
            await navigator.clipboard.writeText(answer.sql);
            note.textContent = "SQL copied.";
          } catch {
            showRowDetail(["SQL"], [answer.sql], `Changes to ${qualified(t)} as SQL`);
          }
          note.dataset.tone = "success";
          return;
        }
        updates.clear();
        deletes.clear();
        inserts.length = 0;
        stageBar.hidden = true;
        status.textContent = `Applied: ${answer.affected} row${answer.affected === 1 ? "" : "s"} changed.`;
        await reload();
      } catch (error) {
        note.textContent = message(error);
        note.dataset.tone = "danger";
      } finally {
        button.disabled = false;
      }
    };
    const copy = h("button", {}, "Copy SQL");
    copy.addEventListener("click", () => void run(true, copy));
    const apply = h("button", { class: "primary" }, "Apply");
    apply.addEventListener("click", () => void run(false, apply));
    stageBar.replaceChildren(
      h("strong", {}, `${n} change${n === 1 ? "" : "s"}`),
      note,
      h("span", { class: "grow" }),
      copy,
      h("button", { onclick: discard }, "Discard"),
      apply
    );
  }
  async function showStructure() {
    more.hidden = true;
    status.textContent = "";
    body.replaceChildren(h("p", { class: "hint" }, `Reading the structure of ${qualified(t)}\u2026`));
    try {
      const s = await structureReady ?? await orca.plugin.request("table.structure", { id: conn.id, schema: t.schema, table: t.name });
      if (mode !== "structure") return;
      const cols = resultTable({
        columns: ["column", "type", "nullable", "default", "key"],
        rows: s.columns.map((c) => [c.name, c.type, c.nullable ? "yes" : "no", c.default, c.pk ? "PK" : fkFor(c.name) ? "FK" : null]),
        rowCount: s.columns.length,
        truncated: false,
        ms: 0,
        command: ""
      });
      const copyDdl = h("button", { class: "icon small" }, "Copy");
      copyDdl.addEventListener("click", () => void navigator.clipboard.writeText(s.ddl).then(() => copyDdl.textContent = "Copied", () => copyDdl.textContent = "Copy blocked"));
      body.replaceChildren(
        h(
          "div",
          { class: "pad-x actions" },
          h("span", { class: "grow" }),
          h(
            "button",
            {
              disabled: Boolean(conn.readOnly) || t.kind !== "table",
              title: conn.readOnly ? "Read-only connection" : t.kind !== "table" ? "Views have no editable structure" : "Change columns, indexes and foreign keys",
              onclick: () => body.replaceChildren(structureEditor(schemaContext(), t, s))
            },
            "Edit structure"
          )
        ),
        h("h4", { class: "pad-x" }, `Columns (${s.columns.length})`),
        cols,
        h("h4", { class: "pad-x" }, `Indexes (${s.indexes.length})`),
        s.indexes.length ? h("ul", { class: "defs" }, ...s.indexes.map((i) => h("li", {}, h("strong", {}, i.name), i.unique ? badge("unique") : null, h("code", {}, i.definition)))) : h("p", { class: "muted pad-x" }, "None."),
        h("h4", { class: "pad-x" }, `Foreign keys (${s.foreignKeys.length})`),
        s.foreignKeys.length ? h(
          "ul",
          { class: "defs" },
          ...s.foreignKeys.map(
            (k) => h(
              "li",
              {},
              h("strong", {}, k.name),
              h("button", { class: "icon small", title: `Open ${k.refTable}`, onclick: () => followKey(k.refSchema, k.refTable, k.refColumns[0], null) }, `${k.refTable} \u2197`),
              h("code", {}, k.definition)
            )
          )
        ) : h("p", { class: "muted pad-x" }, "None."),
        h("h4", { class: "pad-x ddl-head" }, h("span", { class: "grow" }, "DDL"), copyDdl),
        h("pre", { class: "ddl" }, s.ddl)
      );
    } catch (error) {
      body.replaceChildren(errorBox(message(error)));
    }
  }
  more.addEventListener("click", () => void page());
  await reload();
}
var BATCH = 500;
function pickImport(conn, t, done) {
  const input = h("input", { type: "file", accept: ".csv,.json,text/csv,application/json", hidden: true });
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    input.remove();
    if (!file) return;
    const results = $("results");
    try {
      const text = await file.text();
      const parsed = /\.json$/i.test(file.name) || /^\s*[[{]/.test(text) ? parseJsonRows(text) : parseCsv(text);
      const s = await orca.plugin.request("table.structure", { id: conn.id, schema: t.schema, table: t.name });
      importScreen(conn, t, file.name, parsed, s.columns.map((c) => c.name), done);
    } catch (error) {
      results.prepend(errorBox(`Could not read ${file.name}: ${message(error)}`));
    }
  });
  document.body.append(input);
  input.click();
}
function importScreen(conn, t, fileName, parsed, tableColumns, done) {
  const results = $("results");
  const mapping = autoMap(parsed.columns, tableColumns);
  let emptyAsNull = true;
  const note = h("p", { class: "note pad-x" });
  const go = h("button", { class: "primary" }, `Import ${parsed.rows.length} rows`);
  const selects = parsed.columns.map((c, i) => {
    const sel = h("select", { class: "compact", "aria-label": `Column for ${c}` });
    sel.append(new Option("\u2014 skip \u2014", ""));
    for (const tc of tableColumns) sel.append(new Option(tc, tc, false, mapping[i] === tc));
    sel.addEventListener("change", () => mapping[i] = sel.value || null);
    return sel;
  });
  const sample = parsed.rows.slice(0, 5);
  const grid = h(
    "table",
    {},
    h("thead", {}, h("tr", {}, ...parsed.columns.map((c, i) => h("th", {}, h("div", {}, c), selects[i])))),
    h("tbody", {}, ...sample.map((r) => h("tr", {}, ...r.map((v) => h("td", { class: v === null ? "null" : void 0 }, v === null ? "NULL" : v)))))
  );
  go.addEventListener("click", async () => {
    const used = mapping.map((m, i) => [m, i]).filter((p) => p[0] !== null);
    if (!used.length) {
      note.textContent = "Map at least one column.";
      note.dataset.tone = "danger";
      return;
    }
    go.disabled = true;
    let inserted = 0;
    try {
      for (let i = 0; i < parsed.rows.length; i += BATCH) {
        const batch = parsed.rows.slice(i, i + BATCH).map((r) => used.map(([, c]) => emptyAsNull && r[c] === "" ? null : r[c]));
        note.dataset.tone = "muted";
        note.textContent = `Inserting ${i + 1}\u2013${i + batch.length} of ${parsed.rows.length}\u2026`;
        inserted += (await orca.plugin.request("table.import", { id: conn.id, schema: t.schema, table: t.name, columns: used.map(([m]) => m), rows: batch }, { timeoutMs: 12e4 })).inserted;
      }
      note.dataset.tone = "success";
      note.textContent = `Imported ${inserted} rows into ${qualified(t)}.`;
      setTimeout(done, 1200);
    } catch (error) {
      note.dataset.tone = "danger";
      note.textContent = `${inserted ? `${inserted} rows went in, then a batch failed and was rolled back: ` : "Nothing was imported: "}${message(error)}`;
      go.disabled = false;
    }
  });
  results.replaceChildren(
    h("div", { class: "pad-x preview-head" }, h("strong", { class: "grow" }, `Import ${fileName} into ${qualified(t)}`), h("button", { class: "icon", title: "Cancel", onclick: done }, "\u2715")),
    h("p", { class: "muted small pad-x" }, `${parsed.rows.length} rows, ${parsed.columns.length} columns. Pick the table column for each file column; the first ${sample.length} rows show below. Each batch of ${BATCH} goes in one transaction.`),
    h("div", { class: "grid import-grid" }, grid),
    h(
      "label",
      { class: "check pad-x" },
      h("input", { type: "checkbox", checked: emptyAsNull, onchange: (e) => emptyAsNull = e.target.checked }),
      h("span", {}, "Empty cells as NULL")
    ),
    note,
    h("div", { class: "pad-x actions" }, h("span", { class: "grow" }), go)
  );
}
function startApp() {
  for (const tab of Array.from(document.querySelectorAll(".tabs button"))) {
    tab.addEventListener("click", () => showPane(tab.dataset.pane));
  }
  window.addEventListener("tk:connection", (e) => {
    const { id } = e.detail;
    if (id === currentId) return;
    currentId = id;
    void loadTables();
    renderHead();
  });
  const reload = () => void loadListing().then(() => {
    if (currentId && !current()) {
      currentId = null;
      back();
    } else renderHead();
  });
  orca.on("workspace.changed", reload);
  orca.plugin.on("conn.changed", reload);
  void orca.storage.get(LAST_PANE).then((p) => showPane(p === "query" ? "query" : "tables"));
  void loadReveal().then(() => restore());
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      showSearch(searchItems);
    }
  });
}
async function restore() {
  const last = await orca.storage.get(LAST_OPEN);
  await loadListing();
  const conn = last?.conn ? all().find((c) => c.id === last.conn && !c.unsupported) : void 0;
  if (!conn) return;
  select(conn);
  await tablesLoading;
  const table = last?.table ? tables?.find((t) => qualified(t) === last.table) : void 0;
  if (table) void preview(table);
}
async function searchItems() {
  const items = all().filter((c) => !c.unsupported).map((c) => ({ kind: "connection", label: c.name, detail: shownDetail(c), icon: connIcon(c), pick: () => select(c) }));
  for (const t of tables ?? []) {
    items.push({
      kind: "table",
      label: qualified(t),
      detail: `${t.kind} in ${current()?.name ?? ""}`,
      pick: () => {
        show("workbench");
        showPane("tables");
        void preview(t);
      }
    });
  }
  for (const q of await savedQueries()) {
    items.push({
      kind: "query",
      label: q.name,
      detail: q.sql.replace(/\s+/g, " ").slice(0, 90),
      pick: () => {
        if (!current()) return;
        show("workbench");
        showPane("query");
        window.dispatchEvent(new CustomEvent("tk:insert", { detail: { sql: q.sql } }));
      }
    });
  }
  return items;
}
export {
  connIcon,
  startApp
};
