// The blank connection form. No Node imports: the panel loads this too.
import type { ConnectionForm } from './types'

export function emptyForm(): ConnectionForm {
  return {
    name: '',
    kind: 'postgres',
    mode: 'host',
    host: 'localhost',
    port: '5432',
    user: '',
    password: '',
    database: '',
    url: '',
    file: '',
    ssl: false,
    rejectUnauthorized: true,
    ca: '',
    readOnly: false,
    color: 'none',
    ssh: false,
    sshHost: '',
    sshPort: '22',
    sshUser: '',
    sshAuth: 'auto',
    sshPassword: '',
    sshKeyPath: '',
    sshPassphrase: '',
    bastion: false,
    bastionHost: '',
    bastionPort: '22',
    bastionUser: '',
    bastionAuth: 'auto',
    bastionPassword: '',
    bastionKeyPath: ''
  }
}

/** The port each database listens on unless told otherwise. */
export const DEFAULT_PORTS: Record<ConnectionForm['kind'], string> = {
  postgres: '5432',
  cockroach: '26257',
  mysql: '3306',
  mariadb: '3306',
  mssql: '1433',
  sqlite: ''
}
