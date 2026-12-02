// One text-search implementation for exercises, shared by every selector.
//
// There used to be two copies of the same expression (the library and the exercise picker),
// and both read `e.tg`/`e.eq` straight. Every path that *creates* an exercise writes those
// as at least '' — except `mergePlan`, which built customs out of `{id,n,bp,desc}` alone. So
// importing a shared plan was enough to put a record with no `tg` into the catalogue, and the
// next keystroke in the search box took the app down through the ErrorBoundary. Reading is
// null-safe here, and the origin was fixed too: a guard that only holds in one of two places
// is not a fix.
//
// Matching runs through `wordsOf`, the same normaliser the CSV importer resolves names with,
// so the search box inherits accent folding, the Spanish vocabulary (`esToEn`), the shorthand
// expansions (bb -> barbell, machine -> lever) and the stopword list for free — "press banca"
// and "polea triceps" find the English records without translating the ~1300-name dataset.
import { wordsOf } from './import-csv.js'
import { exName, getLang } from './i18n.js'

// wordsOf runs a few dozen regexes; over the whole catalogue on every keystroke that is worth
// caching. Keyed on the record itself, so a custom exercise edited into a new object simply
// gets a new entry and the old one is collected.
const HAY = new WeakMap()

function haystack(ex) {
  // Both names are searchable: the English one and the one on screen. The cache entry is per
  // language, so switching language does not keep serving the old name.
  const lang = getLang()
  let h = HAY.get(ex)
  if (h === undefined || h.lang !== lang) {
    const shown = exName(ex)
    h = { lang, s: wordsOf([ex.n, shown !== ex.n ? shown : '', ex.bp, ex.tg, ex.eq, ex.desc].filter(Boolean).join(' ')).join(' ') }
    HAY.set(ex, h)
  }
  return h.s
}

/**
 * Does this exercise match what was typed?
 *
 * Every word of the query has to appear somewhere in the record (name, body part, target,
 * equipment, description) — AND rather than OR, so "cable triceps" narrows instead of
 * widening. An empty or all-stopword query matches everything, which is what an empty search
 * box should do.
 */
export function matchesExerciseQuery(ex, query) {
  if (!ex || typeof ex !== 'object') return false
  const q = wordsOf(query)
  if (!q.length) return true
  const h = haystack(ex)
  return q.every(w => h.includes(w))
}
