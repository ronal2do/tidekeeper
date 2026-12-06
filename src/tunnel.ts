// SSH tunnels: the worker listens on a free port of 127.0.0.1 and forwards each connection to
// the database through SSH, optionally hopping through a bastion first. The driver connects to
// 127.0.0.1 and keeps the database's own name for TLS (`servername`).
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { SshHop, Target } from './types'

type SshModule = typeof import('../vendor/ssh.mjs')
type Client = InstanceType<SshModule['SshClient']>
let driver: Promise<SshModule> | null = null
const load = () => (driver ??= import('../vendor/ssh.mjs'))

const DEFAULT_PORTS: Record<string, number> = { postgres: 5432, cockroach: 26257, mysql: 3306, mariadb: 3306, mssql: 1433 }

function expandHome(path: string): string {
  return path.replace(/^~(?=$|[\\/])/, homedir())
}

/** Where the database listens, as seen from the SSH server. */
function endpoint(t: Target): { host: string; port: number } {
  if (!t.host) throw new Error('SSH tunnels need the Host and port connection mode.')
  return { host: t.host, port: t.port ?? DEFAULT_PORTS[t.kind] ?? 5432 }
}

async function authConfig(hop: SshHop, ssh: SshModule): Promise<Record<string, unknown>> {
  if (hop.auth === 'password') return { password: hop.password ?? '' }
  if (hop.auth === 'key') {
    if (!hop.keyPath) throw new Error('Choose the SSH private key file.')
    return { privateKey: readFileSync(expandHome(hop.keyPath)), ...(hop.passphrase ? { passphrase: hop.passphrase } : {}) }
  }
  // Automatic, as Beekeeper does: the running agent, then the first default key that opens
  // without a passphrase.
  const agent = process.env.SSH_AUTH_SOCK || (process.platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : undefined)
  const key = ['id_ed25519', 'id_ecdsa', 'id_rsa']
    .map((name) => join(homedir(), '.ssh', name))
    .filter((path) => existsSync(path))
    .map((path) => readFileSync(path))
    .find((buf) => !(ssh.sshUtils.parseKey(buf) instanceof Error))
  return { ...(agent ? { agent } : {}), ...(key ? { privateKey: key } : {}) }
}

async function connect(ssh: SshModule, hop: SshHop, sock?: NodeJS.ReadableStream): Promise<Client> {
  const client = new ssh.SshClient()
  const config = {
    host: hop.host,
    port: hop.port ?? 22,
    username: hop.user,
    readyTimeout: 10_000,
    ...(sock ? { sock } : {}),
    ...(await authConfig(hop, ssh))
  }
  return new Promise((resolve, reject) => {
    client.once('ready', () => resolve(client))
    client.once('error', (err) => reject(new Error(`SSH to ${hop.host}: ${err.message}`)))
    client.connect(config as never)
  })
}

function forward(client: Client, host: string, port: number): Promise<NodeJS.ReadWriteStream> {
  return new Promise((resolve, reject) =>
    client.forwardOut('127.0.0.1', 0, host, port, (err, stream) => (err ? reject(new Error(`SSH could not reach ${host}:${port}: ${err.message}`)) : resolve(stream)))
  )
}

/** Runs `fn` against the target, through its SSH tunnel when it has one. */
export async function withTunnel<T>(t: Target, fn: (t: Target) => Promise<T>): Promise<T> {
  if (!t.ssh || t.kind === 'sqlite') return fn(t)
  const ssh = await load()
  const target = endpoint(t)
  const clients: Client[] = []
  try {
    let sock: NodeJS.ReadWriteStream | undefined
    if (t.ssh.bastion) {
      const bastion = await connect(ssh, t.ssh.bastion)
      clients.push(bastion)
      sock = await forward(bastion, t.ssh.host, t.ssh.port ?? 22)
    }
    const main = await connect(ssh, t.ssh, sock)
    clients.push(main)
    const server = createServer((local) => {
      main.forwardOut('127.0.0.1', local.remotePort ?? 0, target.host, target.port, (err, stream) => {
        if (err) return local.destroy(err)
        local.pipe(stream).pipe(local)
        local.on('close', () => stream.destroy())
        stream.on('close', () => local.destroy())
      })
    })
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address() as AddressInfo
      return await fn({ ...t, host: '127.0.0.1', port, servername: target.host, ssh: undefined })
    } finally {
      server.close()
    }
  } finally {
    for (const c of clients.reverse()) c.end()
  }
}
