// Builds the files Orca loads: the database drivers in vendor/ and the SQL editor in editor/dist/.
// Orca installs a plugin without node_modules, so the drivers ship bundled. Nothing is minified,
// and no file may reach 1 MiB: the biggest packages go to chunks of their own.
//
//   node build/bundle.mjs            both
//   node build/bundle.mjs vendor     drivers only
//   node build/bundle.mjs editor     editor only
import { build } from 'esbuild'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, relative } from 'node:path'

const LIMIT = 1024 * 1024

// esbuild puts a module in a chunk of its own when two entries share it. Each package named in
// `split` gets a throwaway entry that re-exports it, so it lands in its own chunk; the throwaway
// entries are dropped before anything is written.
const parts = (split) => ({
  name: 'parts',
  setup(b) {
    b.onResolve({ filter: /^part:/ }, (args) => ({ path: args.path.slice(5), namespace: 'part' }))
    b.onLoad({ filter: /.*/, namespace: 'part' }, (args) => ({ contents: `export * from '${args.path}'`, resolveDir: process.cwd() }))
  }
})

async function bundle({ entries, split, outdir, clean, ...options }) {
  rmSync(clean, { recursive: true, force: true })
  const result = await build({
    entryPoints: [...Object.entries(entries).map(([out, path]) => ({ in: path, out })), ...split.map((pkg) => ({ in: `part:${pkg}`, out: `part-${pkg.replace(/\W/g, '-')}` }))],
    bundle: true,
    splitting: true,
    format: 'esm',
    outdir,
    write: false,
    logLevel: 'warning',
    plugins: [parts(split)],
    ...options
  })
  let failed = false
  for (const file of result.outputFiles) {
    const path = relative(process.cwd(), file.path).replaceAll('\\', '/')
    if (/\/part-[^/]*$/.test(path)) continue
    mkdirSync(dirname(file.path), { recursive: true })
    writeFileSync(file.path, file.contents)
    const size = file.contents.byteLength
    console.log(`${path.padEnd(40)} ${(size / 1024).toFixed(0).padStart(5)} KB`)
    if (size >= LIMIT) {
      console.error(`  ${path} is 1 MiB or more: add its biggest package to \`split\` in build/bundle.mjs`)
      failed = true
    }
  }
  if (failed) process.exit(1)
}

const which = process.argv[2]

if (!which || which === 'vendor') {
  await bundle({
    entries: { pg: 'vendor/src/pg.mjs', mysql: 'vendor/src/mysql.mjs', mssql: 'vendor/src/mssql.mjs', ssh: 'vendor/src/ssh.mjs' },
    split: ['@js-joda/core', 'tedious'],
    outdir: 'vendor',
    clean: 'vendor/shared',
    chunkNames: 'shared/[name]-[hash]',
    outExtension: { '.js': '.mjs' },
    platform: 'node',
    target: 'node20',
    external: ['pg-native', 'cpu-features', '*.node'],
    alias: {
      // tedious (SQL Server) loads @azure/identity for Microsoft Entra sign-in, which Tidekeeper does not offer.
      '@azure/identity': './vendor/src/stubs/azure-identity.cjs',
      // mysql2's deprecated `ssl: 'Amazon RDS'` certificates, which Tidekeeper never asks for.
      'aws-ssl-profiles': './vendor/src/stubs/aws-ssl-profiles.cjs',
      // mysql2 and tedious each pull their own copy; one is enough.
      'iconv-lite': './node_modules/iconv-lite'
    },
    banner: {
      js: "import { createRequire as __tkRequire } from 'node:module'; import { fileURLToPath as __tkPath } from 'node:url'; import { dirname as __tkDir } from 'node:path'; const require = __tkRequire(import.meta.url); const __filename = __tkPath(import.meta.url); const __dirname = __tkDir(__filename);"
    }
  })
}

if (!which || which === 'editor') {
  await bundle({
    entries: { editor: 'editor/src/main.ts' },
    split: ['@codemirror/view', 'sql-formatter'],
    outdir: 'editor/dist',
    clean: 'editor/dist',
    chunkNames: '[name]-[hash]',
    target: 'es2022'
  })
}
