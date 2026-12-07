// editor/src/dom.ts
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === void 0 || value === null || value === false) continue;
    if (key === "class") el.className = String(value);
    else if (key === "dataset") Object.assign(el.dataset, value);
    else if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key in el) {
      try {
        ;
        el[key] = value;
      } catch {
        el.setAttribute(key, String(value));
      }
    } else el.setAttribute(key, String(value));
  }
  for (const child of children) if (child) el.append(child);
  return el;
}
function message(error) {
  return error instanceof Error ? error.message : String(error);
}
function errorBox(text) {
  return h("div", { class: "error" }, text);
}
var gridOptions = /* @__PURE__ */ new WeakMap();
function resultTable(result, options = {}) {
  const table = h("table", { class: options.onRow ? "clickable" : void 0 });
  gridOptions.set(table, options);
  const head = table.createTHead().insertRow();
  head.append(h("th", { class: "n" }, "#"));
  for (const name of result.columns) {
    const sorted = options.sort?.column === name;
    const label = sorted ? `${name} ${options.sort?.desc ? "\u25BC" : "\u25B2"}` : name;
    head.append(
      options.onSort ? h(
        "th",
        { class: "sortable", title: "Sort by this column", onclick: () => options.onSort({ column: name, desc: sorted && !options.sort?.desc }) },
        label
      ) : h("th", {}, label)
    );
  }
  if (options.onRow) {
    let pending;
    table.addEventListener("click", (e) => {
      const target = e.target;
      const tr = target.closest("tbody tr");
      clearTimeout(pending);
      if (!tr || tr.dataset.index === void 0 || target.closest("input, button") || e.detail > 1) return;
      pending = setTimeout(() => options.onRow(Number(tr.dataset.index)), 250);
    });
    table.addEventListener("dblclick", () => clearTimeout(pending));
  }
  appendRows(table, result.rows, 0);
  return table;
}
function appendRows(table, rows, start) {
  const body = table.tBodies[0] ?? table.createTBody();
  rows.forEach((row, i) => {
    const tr = body.insertRow();
    tr.dataset.index = String(start + i);
    const decorate = gridOptions.get(table)?.decorate;
    tr.append(h("td", { class: "n" }, String(start + i + 1)));
    row.forEach((value, c) => {
      const td = h("td");
      fillCell(td, value);
      tr.append(td);
      decorate?.(td, c, start + i);
    });
  });
}
function fillCell(td, value) {
  td.className = value === null ? "null" : typeof value === "number" ? "num" : "";
  td.title = typeof value === "string" && value.length > 60 ? value : "";
  td.textContent = value === null ? "NULL" : String(value);
}

// editor/src/library.ts
var SAVED = "queries.saved";
var HISTORY = "queries.history";
var HISTORY_SIZE = 200;
async function savedQueries() {
  const v = await orca.storage.get(SAVED);
  return Array.isArray(v) ? v : [];
}
async function saveQuery(name, sql, connectionId) {
  const list = (await savedQueries()).filter((q) => q.name.toLowerCase() !== name.toLowerCase());
  list.unshift({ id: crypto.randomUUID(), name, sql, ...connectionId ? { connectionId } : {}, updatedAt: Date.now() });
  await orca.storage.set(SAVED, list);
}
async function deleteQuery(id) {
  await orca.storage.set(SAVED, (await savedQueries()).filter((q) => q.id !== id));
}
async function history() {
  const v = await orca.storage.get(HISTORY);
  return Array.isArray(v) ? v : [];
}
async function remember(entry) {
  const list = await history();
  const rest = list.filter((e) => !(e.sql === entry.sql && e.connectionId === entry.connectionId));
  await orca.storage.set(HISTORY, [entry, ...rest].slice(0, HISTORY_SIZE));
}
async function clearHistory() {
  await orca.storage.set(HISTORY, []);
}
function ago(at) {
  const s = Math.round((Date.now() - at) / 1e3);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(at).toLocaleDateString();
}
var open = null;
async function showLibrary(use, tab = "saved") {
  open?.remove();
  const [saved, past] = await Promise.all([savedQueries(), history()]);
  let filter = "";
  const close = () => {
    drawer.remove();
    open = null;
  };
  const list = h("div", { class: "library-list" });
  const search = h("input", {
    type: "search",
    placeholder: "Filter",
    oninput: (e) => {
      filter = e.target.value.toLowerCase();
      draw();
    }
  });
  const tabs = h(
    "span",
    { class: "segmented small-seg", role: "radiogroup", "aria-label": "Saved or history" },
    ...["saved", "history"].map(
      (t) => h(
        "button",
        {
          role: "radio",
          "aria-checked": String(t === tab),
          dataset: { tab: t },
          onclick: () => {
            tab = t;
            for (const b of Array.from(tabs.querySelectorAll("button"))) b.setAttribute("aria-checked", String(b.dataset.tab === t));
            draw();
          }
        },
        t === "saved" ? `Saved (${saved.length})` : `History (${past.length})`
      )
    )
  );
  const row = (title, sub, sql, extra) => h(
    "div",
    { class: "library-row" },
    h(
      "button",
      { class: "library-pick", title: sql, onclick: () => (close(), use(sql)) },
      h("span", { class: "conn-name" }, title),
      h("span", { class: "conn-detail" }, sub)
    ),
    extra ?? null
  );
  function deleteButton(id) {
    return h(
      "button",
      {
        class: "icon danger",
        title: "Delete saved query",
        onclick: async (e) => {
          const b = e.currentTarget;
          if (!b.dataset.armed) {
            b.dataset.armed = "1";
            b.textContent = "Delete?";
            return;
          }
          await deleteQuery(id);
          saved.splice(
            saved.findIndex((q) => q.id === id),
            1
          );
          draw();
        }
      },
      "\u2715"
    );
  }
  function draw() {
    const match = (text) => !filter || text.toLowerCase().includes(filter);
    const oneLine = (sql) => sql.replace(/\s+/g, " ").slice(0, 120);
    if (tab === "saved") {
      const items = saved.filter((q) => match(q.name) || match(q.sql));
      list.replaceChildren(
        ...items.length ? items.map((q) => row(q.name, oneLine(q.sql), q.sql, deleteButton(q.id))) : [h("p", { class: "muted pad" }, saved.length ? "Nothing matches." : "No saved queries yet: write one and press Save.")]
      );
    } else {
      const items = past.filter((e) => match(e.sql) || match(e.connectionName));
      list.replaceChildren(
        ...items.length ? items.map(
          (e) => row(oneLine(e.sql), `${e.ok ? "" : "failed \xB7 "}${e.connectionName} \xB7 ${e.ok ? `${e.rows} rows \xB7 ` : ""}${e.ms} ms \xB7 ${ago(e.at)}`, e.sql)
        ) : [h("p", { class: "muted pad" }, past.length ? "Nothing matches." : "Queries you run show up here.")]
      );
    }
  }
  const clear = h(
    "button",
    {
      class: "icon small",
      title: "Clear history",
      onclick: async () => {
        await clearHistory();
        past.length = 0;
        draw();
      }
    },
    "Clear history"
  );
  const drawer = h(
    "aside",
    { class: "drawer library", role: "dialog", "aria-label": "Saved queries and history" },
    h("div", { class: "drawer-head" }, tabs, h("span", { class: "grow" }), clear, h("button", { class: "icon", title: "Close", onclick: close }, "\u2715")),
    h("div", { class: "pad-x filter" }, search),
    list
  );
  drawer.addEventListener("keydown", (e) => e.key === "Escape" && close());
  document.body.append(drawer);
  open = drawer;
  draw();
  search.focus();
}

// editor/src/formats.ts
function toMarkdown(result) {
  const cell = (v) => (v === null ? "NULL" : String(v)).replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
  return [
    `| ${result.columns.map((c) => cell(c)).join(" | ")} |`,
    `| ${result.columns.map(() => "---").join(" | ")} |`,
    ...result.rows.map((r) => `| ${r.map(cell).join(" | ")} |`)
  ].join("\n");
}
function toTsv(result) {
  const cell = (v) => {
    const s = v === null ? "" : String(v);
    return /[\t\n\r"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [result.columns.map(cell), ...result.rows.map((r) => r.map(cell))].map((r) => r.join("	")).join("\r\n");
}
function csvField(v) {
  if (v === null) return "";
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function sqlLiteral(v) {
  if (v === null) return "NULL";
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return `'${v.replace(/'/g, "''")}'`;
}
var ident = (name) => `"${name.replace(/"/g, '""')}"`;
function serialize(result, format, table = "exported") {
  const { columns, rows } = result;
  if (format === "csv") return [columns.map(csvField), ...rows.map((r) => r.map(csvField))].map((r) => r.join(",")).join("\r\n") + "\r\n";
  if (format === "json") {
    return JSON.stringify(
      rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]]))),
      null,
      2
    );
  }
  const cols = columns.map(ident).join(", ");
  return rows.map((r) => `INSERT INTO ${table} (${cols}) VALUES (${r.map(sqlLiteral).join(", ")});`).join("\n") + "\n";
}
var MIME = { csv: "text/csv", json: "application/json", sql: "application/sql" };
function parseCsv(text) {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  const records = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === sep) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      records.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    records.push(row);
  }
  const [header = [], ...body] = records.filter((r) => r.length > 1 || r[0] !== "");
  return { columns: header.map((h2) => h2.trim()), rows: body.map((r) => header.map((_, i) => r[i] ?? "")) };
}
function parseJsonRows(text) {
  const data = JSON.parse(text);
  const list = Array.isArray(data) ? data : data.rows;
  if (!Array.isArray(list) || !list.every((r) => r && typeof r === "object" && !Array.isArray(r))) {
    throw new Error("Expected a JSON array of objects, one per row.");
  }
  const columns = [];
  for (const r of list) for (const k of Object.keys(r)) if (!columns.includes(k)) columns.push(k);
  const rows = list.map(
    (r) => columns.map((c) => {
      const v = r[c];
      if (v === null || v === void 0) return null;
      return typeof v === "object" ? JSON.stringify(v) : String(v);
    })
  );
  return { columns, rows };
}
function autoMap(fileColumns, tableColumns) {
  const norm = (s) => s.toLowerCase().replace(/[\s_-]/g, "");
  return fileColumns.map((f) => tableColumns.find((t) => norm(t) === norm(f)) ?? null);
}

// editor/src/views.ts
async function copy(text, button) {
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Copy blocked";
  }
  setTimeout(() => button.textContent = label, 1200);
}
function pretty(v) {
  if (typeof v !== "string" || !/^\s*[[{]/.test(v)) return v === null ? "NULL" : String(v);
  try {
    return JSON.stringify(JSON.parse(v), null, 2);
  } catch {
    return v;
  }
}
var open2 = null;
function closeRowDetail() {
  open2?.remove();
  open2 = null;
}
function showRowDetail(columns, row, title, extras = {}) {
  open2?.remove();
  const clipped = row.some((v) => typeof v === "string" && v.endsWith("\u2026") && v.length >= 400);
  const asJson = JSON.stringify(Object.fromEntries(columns.map((c, i) => [c, row[i]])), null, 2);
  const copyRow = h("button", {}, "Copy as JSON");
  copyRow.addEventListener("click", () => void copy(asJson, copyRow));
  const close = () => {
    drawer.remove();
    open2 = null;
  };
  const drawer = h(
    "aside",
    { class: "drawer", role: "dialog", "aria-label": title },
    h("div", { class: "drawer-head" }, h("strong", { class: "grow" }, title), ...extras.actions ?? [], copyRow, h("button", { class: "icon", title: "Close", onclick: close }, "\u2715")),
    clipped ? h("p", { class: "muted small pad-x" }, "Long values are cut at 400 characters here; Export keeps them whole.") : null,
    h(
      "dl",
      { class: "fields" },
      ...columns.flatMap((c, i) => {
        const value = row[i];
        const copyOne = h("button", { class: "icon small", title: "Copy value" }, "Copy");
        copyOne.addEventListener("click", () => void copy(value === null ? "" : String(value), copyOne));
        const link = extras.links?.[i];
        return [
          h(
            "dt",
            {},
            h("span", { class: "grow" }, c),
            link ? h("button", { class: "icon small link", onclick: () => (close(), link.go()) }, link.label) : null,
            copyOne
          ),
          h("dd", { class: value === null ? "null" : typeof value === "number" ? "num" : void 0 }, h("pre", {}, pretty(value)))
        ];
      })
    )
  );
  drawer.addEventListener("keydown", (e) => e.key === "Escape" && close());
  document.body.append(drawer);
  open2 = drawer;
  copyRow.focus();
}
var PAGE = 500;
var MAX_ROWS = 2e5;
function exportControl(source) {
  const format = h("select", { "aria-label": "Export format", class: "compact" });
  for (const [value, label] of [
    ["csv", "CSV"],
    ["json", "JSON"],
    ["sql", "SQL INSERTs"]
  ]) {
    format.append(new Option(label, value));
  }
  const button = h("button", {}, "Export");
  const failure = h("span", { class: "note", dataset: { tone: "danger" } });
  let ready = null;
  const reset = () => {
    ready = null;
    button.textContent = "Export";
    button.classList.remove("primary");
  };
  format.addEventListener("change", reset);
  button.addEventListener("click", async () => {
    if (ready) {
      const file = ready;
      reset();
      await orca.files?.saveAs({ suggestedName: file.name, mimeType: file.mime, data: file.data });
      return;
    }
    const src = source();
    if (!src) return;
    button.disabled = true;
    try {
      let columns = [];
      const rows = [];
      for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
        button.textContent = `Reading ${offset}\u2026`;
        const page = await src.page(offset, PAGE);
        columns = page.columns;
        rows.push(...page.rows);
        if (!page.truncated) break;
      }
      const fmt = format.value;
      ready = { data: serialize({ columns, rows }, fmt, src.sqlTable), name: `${src.name}.${fmt}`, mime: MIME[fmt] };
      button.textContent = `Save ${src.name}.${fmt} (${rows.length} rows)`;
      button.classList.add("primary");
    } catch (error) {
      button.textContent = "Export";
      failure.textContent = message(error);
      setTimeout(() => failure.textContent = "", 6e3);
    } finally {
      button.disabled = false;
    }
  });
  const wrap = h("span", { class: "export" }, format, button, failure);
  wrap.hidden = !orca.files;
  return wrap;
}
function copyControl(rows) {
  const format = h("select", { "aria-label": "Copy format", class: "compact" });
  for (const [value, label] of [
    ["markdown", "Markdown"],
    ["tsv", "Excel"],
    ["csv", "CSV"],
    ["json", "JSON"]
  ]) {
    format.append(new Option(label, value));
  }
  const button = h("button", { title: "Copy the rows shown" }, "Copy");
  button.addEventListener("click", async () => {
    const data = rows();
    if (!data) return;
    const text = format.value === "markdown" ? toMarkdown(data) : format.value === "tsv" ? toTsv(data) : serialize(data, format.value);
    await copy(text, button);
  });
  return h("span", { class: "export" }, format, button);
}

// editor/src/mask.ts
var MASK = "*****";
var REVEAL = "panel.revealDetails";
var revealed = false;
async function loadReveal() {
  revealed = await orca.storage.get(REVEAL) === true;
  return revealed;
}
async function setReveal(next) {
  revealed = next;
  await orca.storage.set(REVEAL, next);
}
var isRevealed = () => revealed;
function maskDetail(detail) {
  const m = /^(?:(.+?)@)?([^:/\s·]+)(:\d+)?(\/[^\s·]*)?(.*)$/.exec(detail);
  if (!m) return MASK;
  const [, user, , port = "", db = "", rest = ""] = m;
  return `${user ? `${MASK}@` : ""}${MASK}${port}${db}${rest.replace(/via .+$/, `via ${MASK}`)}`;
}
function shownDetail(conn, reveal = revealed) {
  return reveal || conn.kind === "sqlite" ? conn.detail : maskDetail(conn.detail);
}

export {
  h,
  message,
  errorBox,
  resultTable,
  appendRows,
  fillCell,
  savedQueries,
  saveQuery,
  remember,
  showLibrary,
  parseCsv,
  parseJsonRows,
  autoMap,
  closeRowDetail,
  showRowDetail,
  exportControl,
  copyControl,
  loadReveal,
  setReveal,
  isRevealed,
  shownDetail
};
