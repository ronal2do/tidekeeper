import { assert, test } from 'orca/testing'
import { statementAt } from './statements'

const at = (text: string, marker = '|') => {
  const pos = text.indexOf(marker)
  const clean = text.replace(marker, '')
  const span = statementAt(clean, pos)
  return span && clean.slice(span.from, span.to)
}

test('picks the statement under the cursor', () => {
  assert.equal(at('select 1;\nselect |2;\nselect 3;'), 'select 2;')
  assert.equal(at('select 1;|\n\nselect 2;'), 'select 1;')
  assert.equal(at('select 1;\n\n|\nselect 2;'), 'select 1;')
  assert.equal(at('|select 1'), 'select 1')
})

test('ignores semicolons in strings, comments and dollar quotes', () => {
  assert.equal(at("select ';' as a, 1 -- x;y\n|from t;\nselect 2"), "select ';' as a, 1 -- x;y\nfrom t;")
  assert.equal(at('do $$ begin perform 1; end $$;|'), 'do $$ begin perform 1; end $$;')
  assert.equal(at('/* a; b */ select |1;'), '/* a; b */ select 1;')
})

test('skips trailing comments and blank text', () => {
  assert.equal(at('select 1;\n-- done|'), 'select 1;')
  assert.equal(at('  |  '), null)
})
