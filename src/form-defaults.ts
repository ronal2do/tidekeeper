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
    color: 'none'
  }
}
