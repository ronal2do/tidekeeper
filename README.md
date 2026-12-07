# Tidekeeper

A database client for [Orca](https://www.onorca.dev), in the spirit of [Beekeeper Studio](https://www.beekeeperstudio.io/): browse tables and run SQL without leaving Orca, against the database each worktree already uses.

![Tidekeeper: a table open with staged edits](docs/screenshots/2-edit-data.png)

| | |
| --- | --- |
| ![Connections](docs/screenshots/1-connections.png) | ![Query](docs/screenshots/4-query.png) |
| ![Schema diagram](docs/screenshots/5-diagram.png) | ![Connection form](docs/screenshots/6-connection-form.png) |

## Install

```sh
orca plugin install ronal2do/tidekeeper
```

Tidekeeper runs its own Node worker (that's what talks to your databases), so Orca shows the access it asks for and needs your approval: its own storage, its own encrypted secrets, and reading your workspaces (to find each worktree's `.env`).

## What it does

One sidebar panel. Pick a connection and it opens with **Tables** and **Query** tabs over one results grid.

- **Finds your databases.** For the focused workspace it reads `.env`, `.env.local`, `.env.development` and `.env.development.local` for URL-valued keys (`DATABASE_URL`, `POSTGRES_URL`, `*_DSN`, ...), and looks for SQLite files in the root, `prisma/`, `db/`, `data/` and `database/`. Switch worktrees and the list follows.
- **Hidden hosts.** Users and hosts show as `*****` until you press 👁.
- **Saved connections, Beekeeper style.** Postgres, MySQL, MariaDB, SQL Server, CockroachDB or SQLite; host and port or URL, *Import from URL*, SSL with *Reject unauthorized* and an optional CA certificate, ten colours and an icon per connection (each database kind has its own badge otherwise), *Test* before saving, and editing without retyping the password. Where a connection points, password included, lives in Orca's encrypted secrets; the panels never see a password.
- **SSH tunnels.** Reach a database through SSH (agent and default keys, a key file, or a password), optionally hopping through a bastion first.
- **Read-only by default.** Postgres, CockroachDB, MySQL and MariaDB statements run in read-only transactions and SQLite files open read-only. SQL Server has no read-only transactions, so without *Allow writes* it runs only SELECT and WITH, always rolled back. Turn on *Allow writes* to change data. A connection in *Read-only mode* refuses writes whatever that switch says.
- **Tables.** Filter the tables of the picked database and open one: its rows page by page, a `WHERE` filter, sorting by any column (in the database, not just the loaded page), or send `SELECT * … LIMIT 100` to the Query tab.
- **Row detail.** Click a row for every field, JSON pretty-printed, with Copy per value and Copy as JSON.
- **Structure.** Columns with types, nullability, defaults and the primary key; indexes; foreign keys; and the DDL (rebuilt from the catalog on Postgres).
- **Export.** A table (with its filter and sort) or a query's whole result to CSV, JSON or SQL INSERTs, fetched page by page with values never cut.
- **Import.** A CSV (comma or semicolon) or JSON file into a table: columns mapped by name and editable, the first rows shown before anything is written, empty cells as NULL, 500 rows per transaction. Refused on read-only connections.
- **SQL with highlighting.** The Query tab and every `.sql` file open in a CodeMirror editor with table and column autocomplete for the picked database. Ctrl+Enter runs the statement under the cursor (or the selection) into a results grid you can sort and open rows from. In a `.sql` tab, switch to *Source* for Orca's own editor; *New SQL query (Tidekeeper)* in the + menu starts one.
- **Big tables stay cheap.** Postgres reads go through a cursor that fetches one page at a time; *Load more* under a table preview fetches the next.

| Database | Driver | Tested against |
| --- | --- | --- |
| Postgres | [`pg`](https://node-postgres.com) | Neon (Postgres 18), PGlite |
| CockroachDB | `pg` | CockroachDB 24.3 |
| MySQL, MariaDB | [`mysql2`](https://sidorares.github.io/node-mysql2/) | MariaDB 11.4 |
| SQL Server, Azure SQL | [`mssql`](https://github.com/tediousjs/node-mssql) | not yet against a live server |
| SQLite | Node's built-in `node:sqlite` | SQLite 3.54 |

Each driver is bundled on its own in `vendor/` and loads the first time a connection needs it. SQL Server sign-in uses a SQL login; Microsoft Entra (Azure AD) sign-in is left out of the bundle.

## Roadmap

- A live SQL Server test, and Oracle MySQL alongside MariaDB
- Redis and other non-SQL stores

## Layout

| File | What it does |
| --- | --- |
| `src/worker.ts` | The worker: answers the panels, keeps saved connections |
| `src/discover.ts` | `.env` parsing and SQLite file discovery |
| `src/forms.ts`, `src/form-defaults.ts` | The connection form ↔ what the worker connects to |
| `src/drivers.ts` | Picks the dialect for a database and runs it through its SSH tunnel |
| `src/dialects/` | One module per database: queries, table pages, structure and DDL, transactional inserts |
| `src/tunnel.ts` | SSH tunnels and bastion hops |
| `src/protocol.ts`, `src/types.ts` | The panel ↔ worker contract |
| `editor/panel.html`, `editor/src/app.ts` | The Tidekeeper panel: connections (list and form), and the Tables and Query tabs a connection opens into |
| `editor/index.html`, `editor/src/main.ts` | The SQL editor: the panel's Query tab and every `.sql` tab; bundled with CodeMirror into `dist/editor.js` and its chunks |
| `editor/src/formats.ts`, `editor/src/views.ts` | CSV/JSON/SQL export and CSV/JSON import parsing; the row detail drawer and export control |
| `vendor/*.mjs` | `pg`, `mysql2`, `mssql` and `ssh2`, bundled one per file by `npm run vendor` (shared code and the biggest packages go in `vendor/shared/`): Orca loads plugins without `node_modules`. The bundles are not minified, so they can be read and diffed against the versions in `package-lock.json` |
| `build/bundle.mjs` | Builds `vendor/` and `editor/dist/` with esbuild, unminified, and fails if any file reaches 1 MiB |
| `vendor/src/stubs/` | Small stand-ins for `@azure/identity` and `aws-ssl-profiles`, which the drivers load for sign-in methods Tidekeeper does not offer |

## Develop

```sh
npm install              # dev tools only: esbuild, typescript, CodeMirror and pg for the bundles
npm run build            # rebuild vendor/ and editor/dist/ (build/bundle.mjs)
npx tsc -p .             # type-check
orca plugin test .       # worker and editor tests (the worker tests use a real SQLite file)
orca plugin dev watch .  # loads this folder into Orca; asks you to approve its access first
```

## License

MIT
