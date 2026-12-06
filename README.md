# Tidekeeper

A database browser for [Orca](https://github.com/stablyai/orca), in the spirit of Beekeeper Studio: browse tables and run SQL from Orca's sidebar, against the database the focused worktree already uses.

- **Finds your databases.** For the focused workspace it reads `.env`, `.env.local`, `.env.development` and `.env.development.local` for URL-valued keys (`DATABASE_URL`, `POSTGRES_URL`, `*_DSN`, ...), and looks for SQLite files in the root, `prisma/`, `db/`, `data/` and `database/`. Switch worktrees and the list follows.
- **Saved connections.** Add a URL once; its metadata lives in the plugin's storage and the URL itself (password included) in Orca's encrypted secrets. The panel never sees a password.
- **Read-only by default.** Postgres statements run inside `BEGIN READ ONLY` and SQLite files open read-only. Turn on *Allow writes* to change data.
- **SQL editor tab.** `.sql` files open in a CodeMirror editor with highlighting and table/column autocomplete for the picked database. Ctrl+Enter runs the statement under the cursor (or the selection) into a results grid below; Export CSV saves it. Switch to Source in the tab's view toggle for Orca's own editor. "New SQL query (Tidekeeper)" in the + menu starts one.
- **Big tables stay cheap.** Postgres reads go through a cursor that fetches one page (100 rows) at a time; scroll a table preview to load the next page.

Supported: Postgres (bundled `pg`) and SQLite (Node's built-in `node:sqlite`). MySQL URLs are detected and marked as not yet supported.

## Layout

| File | What it does |
| --- | --- |
| `src/panel.tsx` | The sidebar panel (Orca components, no build step) |
| `src/worker.ts` | The worker: answers the panel, keeps saved connections |
| `src/discover.ts` | `.env` parsing and SQLite file discovery |
| `src/drivers.ts` | Runs statements on Postgres and SQLite |
| `src/protocol.ts`, `src/types.ts` | The panel ↔ worker contract |
| `editor/` | The SQL editor tab: `src/main.ts` and `src/statements.ts`, bundled with CodeMirror into `dist/editor.js` by `npm run editor` |
| `vendor/drivers.mjs` | `pg` bundled by `npm run vendor`; Orca loads plugins without `node_modules` |

## Develop

```sh
npm install            # dev tools only: esbuild, typescript, pg for the bundle
npm run vendor         # rebuild vendor/drivers.mjs after changing drivers.src.mjs
npm run editor         # rebuild editor/dist/editor.js after changing editor/src
npx tsc -p .           # type-check
orca plugin test .     # panel and worker tests (the worker test uses a real SQLite file)
orca plugin check .    # renders the panel per scenario in src/panel.check.ts
orca plugin dev watch .  # loads this folder into Orca; asks you to approve its access first
```
