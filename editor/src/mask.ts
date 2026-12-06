// Hides who and where a connection points (user and host) wherever it is shown, keeping the
// port, database and SSL that tell connections apart. The panel's eye button reveals them.
import type { Connection } from '../../src/types'

export const MASK = '*****'
const REVEAL = 'panel.revealDetails'

let revealed = false

export async function loadReveal(): Promise<boolean> {
  revealed = (await orca.storage.get(REVEAL)) === true
  return revealed
}

export async function setReveal(next: boolean): Promise<void> {
  revealed = next
  await orca.storage.set(REVEAL, next)
}

export const isRevealed = () => revealed

/** `neondb_owner@ep-x.neon.tech:5432/neondb · SSL` becomes `*****@*****:5432/neondb · SSL`. */
export function maskDetail(detail: string): string {
  const m = /^(?:(.+?)@)?([^:/\s·]+)(:\d+)?(\/[^\s·]*)?(.*)$/.exec(detail)
  if (!m) return MASK
  const [, user, , port = '', db = '', rest = ''] = m
  return `${user ? `${MASK}@` : ''}${MASK}${port}${db}${rest.replace(/via .+$/, `via ${MASK}`)}`
}

/** What to show for a connection: SQLite paths as they are, servers masked unless revealed. */
export function shownDetail(conn: Pick<Connection, 'detail' | 'kind'>, reveal = revealed): string {
  return reveal || conn.kind === 'sqlite' ? conn.detail : maskDetail(conn.detail)
}
