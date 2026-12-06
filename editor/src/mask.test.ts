import { assert, test } from 'orca/testing'
import { maskDetail, shownDetail } from './mask'

test('masks who and where, keeps port, database and SSL', () => {
  assert.equal(maskDetail('neondb_owner@ep-patient-sound-b295najm-pooler.c-6.eu-central-1.aws.neon.tech:5432/neondb · SSL'), '*****@*****:5432/neondb · SSL')
  assert.equal(maskDetail('app@localhost:3306/shop · via jump → db-box'), '*****@*****:3306/shop · via *****')
  assert.equal(maskDetail('stg.example.com/app'), '*****/app')
  assert.equal(maskDetail('root@127.0.0.1:26257/defaultdb'), '*****@*****:26257/defaultdb')
  assert.equal(shownDetail({ kind: 'sqlite', detail: 'prisma/dev.db' }, false), 'prisma/dev.db')
  assert.equal(shownDetail({ kind: 'postgres', detail: 'me@db:5432/x' }, true), 'me@db:5432/x')
})
