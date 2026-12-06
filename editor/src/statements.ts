// Splits SQL into statements on `;`, skipping quotes, comments and Postgres dollar quotes, so
// Ctrl+Enter can run the statement under the cursor.

export type Span = { from: number; to: number }

export function statementSpans(text: string): Span[] {
  const spans: Span[] = []
  let start = 0
  let i = 0
  while (i < text.length) {
    const c = text[i]
    const next = text[i + 1]
    if (c === "'" || c === '"' || c === '`') {
      i = text.indexOf(c, i + 1)
      if (i < 0) break
      i++
    } else if (c === '-' && next === '-') {
      i = text.indexOf('\n', i)
      if (i < 0) break
    } else if (c === '/' && next === '*') {
      i = text.indexOf('*/', i + 2)
      if (i < 0) break
      i += 2
    } else if (c === '$') {
      const tag = /^\$[A-Za-z_]*\$/.exec(text.slice(i))
      if (tag) {
        i = text.indexOf(tag[0], i + tag[0].length)
        if (i < 0) break
        i += tag[0].length
      } else i++
    } else if (c === ';') {
      spans.push({ from: start, to: i + 1 })
      start = i + 1
      i++
    } else i++
  }
  if (start < text.length) spans.push({ from: start, to: text.length })
  return spans
}

/** True when the text holds only whitespace and comments. */
function blank(text: string): boolean {
  return text.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, '').trim() === ''
}

/**
 * The statement the cursor is in, trimmed. A cursor right after a `;` or on a blank line after
 * a statement means that statement, as in most SQL clients.
 */
export function statementAt(text: string, pos: number): Span | null {
  const spans = statementSpans(text)
    .filter((s) => !blank(text.slice(s.from, s.to)))
    .map((s) => {
      const inner = text.slice(s.from, s.to)
      return { from: s.from + inner.length - inner.trimStart().length, to: s.from + inner.trimEnd().length }
    })
  if (!spans.length) return null
  // The last statement starting at or before the cursor; whitespace before a statement belongs
  // to the one above it.
  let pick = spans[0]
  for (const s of spans) {
    if (s.from <= pos) pick = s
    else break
  }
  return pick
}
