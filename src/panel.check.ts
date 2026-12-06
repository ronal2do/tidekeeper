// `orca plugin check` renders the panel once per scenario, each with the worker on a fresh
// host. The workspace context decides what the worker finds.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  'no workspace': { results: { 'workspace.readContext': null } },
  'one saved': {
    results: { 'workspace.readContext': null },
    storage: {
      connections: [{ id: 'saved:1', name: 'Staging', kind: 'postgres', detail: 'me@stg:5432/app', source: 'saved' }]
    }
  }
})
