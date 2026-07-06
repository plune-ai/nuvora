/**
 * Full-text search query semantics (#33).
 *
 * The user's raw text can't go straight into `messages_fts MATCH ?`: even as a bound
 * parameter, FTS5 interprets the string's CONTENT as a query expression, so bare
 * operators (`AND`/`OR`/`NOT`/`NEAR`/`*`/`"`/`:`/`(`) would either change the query
 * shape or raise `fts5: syntax error`. {@link buildMatchQuery} neutralises that by
 * turning input into quoted prefix terms — the only place FTS syntax is constructed.
 *
 * This is a pure module (no engine) so it unit-tests under Vitest; the SQL that
 * consumes the string — plus the {@link SearchFilters} narrowing — lives in
 * `dao.messages.search` and is covered end-to-end against node:sqlite in
 * test/search.test.ts.
 */

/**
 * Turn raw user input into a safe FTS5 MATCH expression, or `null` when it holds no
 * searchable term (empty / whitespace only) — callers treat `null` as "no results".
 *
 * Each whitespace-separated term becomes a double-quoted string with a trailing `*`,
 * i.e. a prefix query: `foo bar` → `"foo"* "bar"*`. Quoting makes every FTS operator
 * in the term literal text (no syntax errors, no query-shape surprises); embedded
 * quotes are escaped by doubling. Terms are space-joined → implicit AND (all must match).
 */
export function buildMatchQuery(raw: string): string | null {
  const terms = raw.trim().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return null
  return terms.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' ')
}
