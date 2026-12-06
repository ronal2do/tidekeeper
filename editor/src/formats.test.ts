import { assert, test } from 'orca/testing'
import { autoMap, parseCsv, parseJsonRows, serialize, toMarkdown, toTsv } from './formats'

const result = { columns: ['id', 'name', 'note'], rows: [[1, "O'Neil", null], [2, 'a,"b"', 'line\nbreak']] as (string | number | null)[][] }

test('exports CSV, JSON and SQL', () => {
  assert.equal(serialize(result, 'csv'), 'id,name,note\r\n1,O\'Neil,\r\n2,"a,""b""","line\nbreak"\r\n')
  assert.deepEqual(JSON.parse(serialize(result, 'json')), [
    { id: 1, name: "O'Neil", note: null },
    { id: 2, name: 'a,"b"', note: 'line\nbreak' }
  ])
  assert.equal(
    serialize(result, 'sql', '"public"."pods"'),
    `INSERT INTO "public"."pods" ("id", "name", "note") VALUES (1, 'O''Neil', NULL);\nINSERT INTO "public"."pods" ("id", "name", "note") VALUES (2, 'a,"b"', 'line\nbreak');\n`
  )
})

test('reads back the CSV it writes, and semicolon CSV', () => {
  assert.deepEqual(parseCsv(serialize(result, 'csv')), {
    columns: ['id', 'name', 'note'],
    rows: [
      ['1', "O'Neil", ''],
      ['2', 'a,"b"', 'line\nbreak']
    ]
  })
  assert.deepEqual(parseCsv('﻿a;b\n1;2\n'), { columns: ['a', 'b'], rows: [['1', '2']] })
})

test('reads JSON rows and maps columns by name', () => {
  assert.deepEqual(parseJsonRows('[{"a":1,"b":{"x":1}},{"a":null,"c":true}]'), {
    columns: ['a', 'b', 'c'],
    rows: [
      ['1', '{"x":1}', null],
      [null, null, 'true']
    ]
  })
  assert.throws(() => parseJsonRows('{"a":1}'), /array of objects/)
  assert.deepEqual(autoMap(['Pod Name', 'SIZE', 'extra'], ['pod_name', 'size']), ['pod_name', 'size', null])
})

test('copies as Markdown and as Excel cells', () => {
  const r = { columns: ['a', 'b|c'], rows: [[1, 'x|y\nz'], [null, 'tab\there']] as (string | number | null)[][] }
  assert.equal(toMarkdown(r), '| a | b\\|c |\n| --- | --- |\n| 1 | x\\|y<br>z |\n| NULL | tab\there |')
  assert.equal(toTsv(r), 'a\tb|c\r\n1\t"x|y\nz"\r\n\t"tab\there"')
})
