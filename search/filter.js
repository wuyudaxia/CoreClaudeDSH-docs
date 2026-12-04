// The site search without Pagefind's "shorter word" fallback (site/README.md, "Search").
//
// When no indexed word starts with a query word, Pagefind 1.6 answers with the pages of the
// longest indexed word that the query word starts with. The site's CLI references and code
// blocks hold one-letter words (-f, <f>, -q, X), so any made-up word starting with f, q or x got
// a page of "results" ("20 results for flurbish"). This wrapper drops a query
// word whose best result only marks such a word: a word of four or more letters and digits whose
// marked matches are all at most two characters long and start it. If no word is left, the search
// has no results. Real words, stems (running → run), file names and Chinese text are untouched.
//
// A command or option name joined by hyphens, dots or underscores ("--relay-key",
// "bastion-connect", "dev-ca.pem") is one name to a reader, but the Chinese index and query are
// segmented: Pagefind split "--relay-key" into relay and key and answered with every page holding
// both words anywhere, 47 pages of which 14 name the option, the connect guide 13th.
// When the query has such a name, the results are the pages whose text holds it as
// written (case aside, leading dashes aside): the guides and references before the history pages
// (changelog, ADRs), and in each the ones that name it most for their length first; if no page
// does, the results are left as they are. Any other query lists the pages whose title holds the
// whole query first (titleFirst): by count alone, "出网网关" listed five long pages before the
// gateway page.
// Plain ES module: served as is, and tested by site/scripts/search.test.mjs.

/** The words a result data marks (<mark>…</mark> in its excerpt and its sub results), normalized. */
export function markedWords(data) {
  const excerpts = [data?.excerpt ?? '', ...(data?.sub_results ?? []).map((s) => s.excerpt ?? '')]
  const out = []
  for (const e of excerpts)
    for (const m of e.matchAll(/<mark>([\s\S]*?)<\/mark>/g)) {
      const w = m[1]
        .replace(/&(?:lt|gt|amp|quot|#39|#x27);/g, ' ')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, '')
      if (w) out.push(w)
    }
  return out
}

/** Whether a query word's hits are only the fallback to a short word it starts with. */
export function isFallback(word, marks) {
  const w = word.toLowerCase()
  if (!/^[a-z0-9]{4,}$/.test(w) || marks.length === 0) return false
  return marks.every((m) => m.length <= 2 && m.length < w.length && w.startsWith(m))
}

// A name of letters and digits joined by -, . or _, with its leading dashes dropped.
const COMPOUND = /^-*([\p{L}\p{N}]+(?:[-._][\p{L}\p{N}]+)+)$/u

/** The joined names of a query ("--relay-key" → "relay-key"), lower case. */
export function compounds(term) {
  const out = []
  for (const w of String(term ?? '')
    .trim()
    .split(/\s+/)) {
    const m = COMPOUND.exec(w)
    if (m) out.push(m[1].toLowerCase())
  }
  return out
}

/** How often a text holds a name as written: not inside a longer word ("relay-keys"). */
export function literalCount(text, name) {
  const t = String(text ?? '').toLowerCase()
  let n = 0
  for (let at = t.indexOf(name); at >= 0; at = t.indexOf(name, at + 1)) {
    const before = t[at - 1] ?? ''
    const after = t[at + name.length] ?? ''
    if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) n++
  }
  return n
}

/** At most this many results are read to filter by a joined name (Pagefind loads each one). */
export const LITERAL_MAX = 300

/** A history page: a changelog section or an ADR, listed after the guides and references. */
export function isRecordPage(url) {
  return /\/reference\/(?:changelog|adr)\//.test(String(url ?? ''))
}

/**
 * How strongly a page is about a name it holds `n` times in `words` words: the count over the
 * square root of the page's length, so a long page that names it often in passing does not bury
 * the short guide about it (by count alone, "bastion-connect" listed a changelog
 * section and the live share guide before the connect guide, 6th).
 */
export function literalWeight(n, words) {
  return n / Math.sqrt(Math.max(Number(words) || 0, 100))
}

/**
 * The results whose page holds every joined name of the query as written: the guides and
 * references first, then the history pages (changelog, ADRs); in each, the ones that hold them
 * most for their length first (Pagefind's order otherwise); the results unchanged when none does.
 */
export async function literalResults(r, names) {
  if (!r || names.length === 0 || !Array.isArray(r.results) || r.results.length === 0) return r
  const scored = await Promise.all(
    r.results.slice(0, LITERAL_MAX).map(async (x, i) => {
      const d = await x.data()
      const text = `${d?.meta?.title ?? ''}\n${d?.content ?? ''}`
      const counts = names.map((n) => literalCount(text, n))
      const kept = { ...x, data: async () => d }
      const n = counts.every((c) => c > 0) ? counts.reduce((a, b) => a + b, 0) : 0
      return {
        x: kept,
        i,
        n,
        w: literalWeight(n, d?.word_count),
        record: isRecordPage(d?.url ?? x.url),
      }
    }),
  )
  const kept = scored
    .filter((s) => s.n > 0)
    .sort((a, b) => Number(a.record) - Number(b.record) || b.w - a.w || a.i - b.i)
  if (kept.length === 0) return r
  return { ...r, results: kept.map((s) => s.x), unfilteredResultCount: kept.length }
}

/**
 * Search with the fallback words dropped. `pf` is the Pagefind module. A phrase search ("…")
 * is passed on unchanged.
 */
export async function search(pf, term, options) {
  const r = await searchWords(pf, term, options)
  if (/["“”]/.test(String(term ?? ''))) return r
  const names = compounds(term)
  return names.length > 0 ? literalResults(r, names) : titleFirst(r, term)
}

/** The first results whose title is checked against the query (Pagefind loads each one). */
export const TITLE_MAX = 30

/**
 * The results with the pages whose title holds the whole query first (guides and references
 * before history pages), the rest in Pagefind's order. Pagefind ranks by how often a page names
 * the words, so "出网网关" listed five long pages before the gateway page, whose title it is.
 */
export async function titleFirst(r, term) {
  const norm = (t) =>
    String(t ?? '')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim()
  const q = norm(term)
  if (!r || q.length < 2 || !Array.isArray(r.results) || r.results.length < 2) return r
  const head = await Promise.all(
    r.results.slice(0, TITLE_MAX).map(async (x) => {
      const d = await x.data()
      return {
        x: { ...x, data: async () => d },
        hit: norm(d?.meta?.title).includes(q),
        record: isRecordPage(d?.url ?? x.url),
      }
    }),
  )
  if (!head.some((h) => h.hit)) return r
  const lead = head.filter((h) => h.hit).sort((a, b) => Number(a.record) - Number(b.record))
  const rest = head.filter((h) => !h.hit)
  return { ...r, results: [...lead, ...rest].map((h) => h.x).concat(r.results.slice(TITLE_MAX)) }
}

async function searchWords(pf, term, options) {
  const words = String(term ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (words.length === 0 || /["“”]/.test(term)) return pf.search(term, options)
  const keep = []
  for (const w of words) {
    if (!/^[a-z0-9]{4,}$/i.test(w)) {
      keep.push(w)
      continue
    }
    const r = await pf.search(w, options)
    const top = r?.results?.[0]
    if (!top || !isFallback(w, markedWords(await top.data()))) keep.push(w)
  }
  if (keep.length === words.length) return pf.search(term, options)
  if (keep.length > 0) return pf.search(keep.join(' '), options)
  const none = await pf.search(term, options)
  return none ? { ...none, results: [], unfilteredResultCount: 0 } : none
}
