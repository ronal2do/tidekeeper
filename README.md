# Tidekeeper

A database client for [Orca](https://www.onorca.dev), in the spirit of [Beekeeper Studio](https://www.beekeeperstudio.io/): browse tables and run SQL without leaving Orca, against the database each worktree already uses.

## Install

```sh
orca plugin install ronal2do/tidekeeper
```

Tidekeeper runs its own Node worker (that's what talks to your databases), so Orca shows the access it asks for and needs your approval: its own storage, its own encrypted secrets, and reading your workspaces (to find each worktree's `.env`).

## What it does

One sidebar panel. Pick a connection and it opens with **Tables** and **Query** tabs over one results grid.

- **Finds your databases.** For the focused workspace it reads `.env`, `.env.local`, `.env.development` and `.env.development.local` for URL-valued keys (`DATABASE_URL`, `POSTGRES_URL`, `*_DSN`, ...), and looks for SQLite files in the root, `prisma/`, `db/`, `data/` and `database/`. Switch worktrees and the list follows.
- **Saved connections, Beekeeper style.** Host and port or URL, *Import from URL*, SSL with *Reject unauthorized* and an optional CA certificate, a colour label (red for production), *Test* before saving, and editing without retyping the password. Where a connection points, password included, lives in Orca's encrypted secrets; the panels never see a password.
- **Read-only by default.** Postgres statements run inside `BEGIN READ ONLY` and SQLite files open read-only; turn on *Allow writes* to change data. A connection in *Read-only mode* refuses writes whatever that switch says.
- **Tables.** Filter the tables of the picked database and open one: its rows page by page, a `WHERE` filter, sorting by any column (in the database, not just the loaded page), or send `SELECT * … LIMIT 100` to the Query tab.
- **Row detail.** Click a row for every field, JSON pretty-printed, with Copy per value and Copy as JSON.
- **Structure.** Columns with types, nullability, defaults and the primary key; indexes; foreign keys; and the DDL (rebuilt from the catalog on Postgres).
- **Export.** A table (with its filter and sort) or a query's whole result to CSV, JSON or SQL INSERTs, fetched page by page with values never cut.
- **Import.** A CSV (comma or semicolon) or JSON file into a table: columns mapped by name and editable, the first rows shown before anything is written, empty cells as NULL, 500 rows per transaction. Refused on read-only connections.
- **SQL with highlighting.** The Query tab and every `.sql` file open in a CodeMirror editor with table and column autocomplete for the picked database. Ctrl+Enter runs the statement under the cursor (or the selection) into a results grid you can sort and open rows from. In a `.sql` tab, switch to *Source* for Orca's own editor; *New SQL query (Tidekeeper)* in the + menu starts one.
- **Big tables stay cheap.** Postgres reads go through a cursor that fetches one page at a time; *Load more* under a table preview fetches the next.

Supported today: **Postgres** (bundled [`pg`](https://node-postgres.com)) and **SQLite** (Node's built-in `node:sqlite`). MySQL URLs are detected and marked as not yet supported.

## Roadmap

- SSH tunnel and bastion host
- More databases: CockroachDB, MySQL and MariaDB, SQL Server

## Layout

| File | What it does |
| --- | --- |
| `src/worker.ts` | The worker: answers the panels, keeps saved connections |
| `src/discover.ts` | `.env` parsing and SQLite file discovery |
| `src/forms.ts`, `src/form-defaults.ts` | The connection form ↔ what the worker connects to |
| `src/drivers.ts` | Runs statements on Postgres and SQLite; table pages and query pages |
| `src/structure.ts`, `src/importer.ts` | Table structure and DDL; batched, transactional inserts |
| `src/protocol.ts`, `src/types.ts` | The panel ↔ worker contract |
| `editor/panel.html`, `editor/src/app.ts` | The Tidekeeper panel: connections (list and form), and the Tables and Query tabs a connection opens into |
| `editor/index.html`, `editor/src/main.ts` | The SQL editor: the panel's Query tab and every `.sql` tab; bundled with CodeMirror into `dist/editor.js` |
| `editor/src/formats.ts`, `editor/src/views.ts` | CSV/JSON/SQL export and CSV/JSON import parsing; the row detail drawer and export control |
| `vendor/drivers.mjs` | `pg`, bundled: Orca loads plugins without `node_modules` |

## Develop

```sh
npm install              # dev tools only: esbuild, typescript, CodeMirror and pg for the bundles
npm run build            # rebuild vendor/drivers.mjs and editor/dist/editor.js
npx tsc -p .             # type-check
orca plugin test .       # worker and editor tests (the worker tests use a real SQLite file)
orca plugin dev watch .  # loads this folder into Orca; asks you to approve its access first
```

## License

MIT
