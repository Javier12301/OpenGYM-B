// Share a weekly plan.
//
// Two jobs:
//  1. A small, self-contained file a friend can import into THEIR openGym — just the
//     routines + the week schedule + the custom exercises those routines use. It never
//     carries workouts, weigh-ins or settings, and importing MERGES (adds routines with
//     fresh ids) so nothing the friend already has is touched.
//  2. A clean, printable page (Save as PDF) where a single exercise never splits across
//     a page break — each exercise, and each routine that fits, stays in one place.

import { EXIDX, isBodyweightEq } from './exercises.js'
import { matchExercise } from './import-csv.js'
import { esToEn, guessBodyPart } from './import-es.js'
import { modeOf, fmtSec, isBw, isPerSide, sideReps } from './history.js'
import { uid, todayISO, DAYN, fmtNum, exCount } from './format.js'
import { t } from './i18n.js'
import { weekOf } from './plans.js'

const PLAN_FMT = 1
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]   // Mon-first, matching the Plan screen

// Keep only the meaningful config fields, so the file stays small and readable.
function cleanEx(e) {
  const o = { id: e.id, sets: e.sets }
  const mode = modeOf(e)
  if (mode === 'cardio') {
    if (e.min != null) o.min = e.min
    if (e.speed != null) o.speed = e.speed
  } else if (mode === 'time') {
    // Written out even though 'reps' is the fallback for a non-cardio id: a plan file that
    // dropped the mode would turn a 45-second plank into a 45-rep one at the other end.
    o.mode = 'time'
    if (e.sec != null) o.sec = e.sec
    if (e.weight) o.weight = e.weight
  } else {
    if (e.reps != null) o.reps = e.reps
    if (e.weight) o.weight = e.weight
  }
  // How the exercise is logged travels too (issues #31/#32) — the bodyweight flag only when
  // it disagrees with the catalogue, since agreeing is what the other end already assumes.
  if (e.bodyweight != null && e.bodyweight !== isBodyweightEq(e.id)) o.bodyweight = e.bodyweight
  // Only on reps work — `side` counts reps, and a timed hold has none to split.
  if (e.side && mode !== 'time' && mode !== 'cardio') o.side = true
  // Progression settings travel with the plan — a shared Greyskull routine that arrives
  // without its rule is just a list of weights.
  if (e.prog) o.prog = e.prog
  if (e.inc > 0) o.inc = e.inc
  if (e.repsMin != null) o.repsMin = e.repsMin
  if (e.repsMax != null) o.repsMax = e.repsMax
  if (e.sg) o.sg = e.sg
  // The swaps you are willing to make travel with the plan: a shared routine that arrives
  // without them makes you rebuild the list the first time a machine is busy.
  if (Array.isArray(e.alternatives) && e.alternatives.length) o.alternatives = [...e.alternatives]
  return o
}

/** Build the shareable bundle: every routine, the week schedule, referenced customs. */
export function buildPlanBundle(S, name) {
  const routines = (S.routines || []).map(r => ({
    id: r.id, name: r.name, emoji: r.emoji, ...(r.prog ? { prog: r.prog } : {}), ex: (r.ex || []).map(cleanEx)
  }))
  const usedIds = new Set(routines.flatMap(r => r.ex.map(e => e.id)))
  const customEx = (S.customEx || [])
    .filter(c => usedIds.has(c.id))
    .map(c => ({ id: c.id, n: c.n, bp: c.bp, ...(c.desc ? { desc: c.desc } : {}) }))
  const week = {}
  WEEK_ORDER.forEach(d => { if (S.week?.[d]) week[d] = S.week[d] })
  return { opengym_plan: PLAN_FMT, exported: todayISO(), name: name || '', week, routines, customEx }
}

/**
 * Validate + normalise an imported file. Throws with a friendly message if it isn't one.
 *
 * Every exercise id has to resolve — either to the built-in library or to a custom
 * exercise carried in the same file. An id that resolves to neither (a hand-edited file,
 * an export from a build with a different exercise dataset) is dropped here: kept, it
 * would sit invisibly in the routine and only surface as a blank screen when the routine
 * is trained.
 */
export function parsePlan(raw) {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw
  if (!data || !data.opengym_plan || !Array.isArray(data.routines)) {
    throw new Error(t('this isn’t an openGym plan file'))
  }
  const customEx = (Array.isArray(data.customEx) ? data.customEx : []).filter(c => c && c.id)
  const known = new Set(customEx.map(c => c.id))
  let dropped = 0
  const routines = data.routines.filter(r => r && Array.isArray(r.ex)).map(r => ({
    ...r,
    ex: r.ex.filter(e => {
      const ok = !!e && (known.has(e.id) || !!EXIDX[e.id])
      if (!ok) dropped++
      return ok
    })
  }))
  return {
    name: (data.name || '').trim(),
    routines,
    week: data.week || {},
    customEx,
    dropped,
    routineCount: routines.length,
    exerciseCount: routines.reduce((n, r) => n + r.ex.length, 0),
    scheduledDays: WEEK_ORDER.filter(d => data.week?.[d]).length
  }
}

/**
 * Merge a parsed bundle into a draft state `s` (call inside store.update).
 *  - customs: reuse one you already have with the same name + body part, else add it fresh
 *  - routines: always added as NEW routines (fresh ids) — never overwrites yours
 *  - schedule: optional; when on, the shared week REPLACES yours (days the shared plan
 *    leaves empty become rest days — a half-overwritten week would silently mix two plans)
 */
export function mergePlan(s, bundle, { schedule } = {}) {
  s.customEx = s.customEx || []
  const exIdMap = {}
  bundle.customEx.forEach(c => {
    const same = s.customEx.find(x => (x.n || '').toLowerCase() === (c.n || '').toLowerCase() && x.bp === c.bp)
    if (same) { exIdMap[c.id] = same.id; return }
    const nid = uid()
    exIdMap[c.id] = nid
    // Same shape the custom-exercise editor writes (`tg`/`eq` present, even if empty).
    // A bundle only carries {id,n,bp,desc}, and pushing that verbatim put a record with no
    // `tg` into the catalogue — which is what made the exercise search throw on the next
    // keystroke. The search is null-safe now; this keeps the bad record from existing.
    s.customEx.push({ id: nid, n: c.n, bp: c.bp, tg: '', eq: 'custom', custom: true, ...(c.desc ? { desc: c.desc } : {}) })
  })
  const ridMap = {}
  bundle.routines.forEach(r => {
    const nid = uid()
    ridMap[r.id] = nid
    s.routines.push({
      id: nid,
      name: r.name || t('Shared routine'),
      emoji: r.emoji,
      ...(r.prog ? { prog: r.prog } : {}),
      ex: (r.ex || []).map(e => {
        const out = { ...e, id: exIdMap[e.id] || e.id }
        // Alternatives are exercise ids too, so they go through the same remap — a custom
        // exercise that arrived under a fresh id would otherwise leave a dangling reference.
        // Anything that still resolves to nothing is dropped rather than kept as a dead entry.
        if (Array.isArray(e.alternatives)) {
          const alts = e.alternatives.map(id => exIdMap[id] || id).filter(id => !!EXIDX[id] || Object.values(exIdMap).includes(id))
          if (alts.length) out.alternatives = alts; else delete out.alternatives
        }
        return out
      })
    })
  })
  if (schedule) {
    const wk = weekOf(s)
    WEEK_ORDER.forEach(d => { delete wk[d] })
    Object.entries(bundle.week || {}).forEach(([d, oldId]) => {
      if (ridMap[oldId]) wk[d] = ridMap[oldId]
    })
  }
  return { routines: bundle.routines.length }
}

/* --------------------------- import from an LLM --------------------------- */
//
// A second, deliberately looser input format. `opengym_plan` files are written BY this app and
// carry exercise ids; an LLM has no way to know an id, so `opengym_routine` files carry names
// and OpenGYM resolves them.
//
// Resolution reuses `matchExercise` from the CSV importer rather than a second algorithm: it
// already normalises accents, translates the Spanish vocabulary, expands shorthand, and — the
// part worth having — REFUSES to guess when a name is ambiguous. A name it cannot resolve
// becomes an `unresolved` entry for the preview to ask about, never a silent best guess.
const LB_PER_KG = 2.2046226218

const round1 = v => Math.round(v * 10) / 10
const convWeight = (w, from, to) => {
  if (!(w > 0) || !from || from === to) return w || 0
  return round1(to === 'kg' ? w / LB_PER_KG : w * LB_PER_KG)
}

// One LLM exercise object -> a routine-exercise config, in the shape the rest of the app
// already understands. Everything is clamped and defaulted: this input was generated by a
// language model and cannot be trusted to be well-formed.
export function llmExercise(raw, unit, target) {
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d)
  const mode = raw.mode === 'time' ? 'time' : raw.mode === 'cardio' ? 'cardio' : 'reps'
  const sets = Math.max(1, Math.round(num(raw.sets, 3)))
  if (mode === 'cardio') return { sets, min: Math.round(num(raw.minutes ?? raw.min, 20)), speed: num(raw.speed, 8) }
  if (mode === 'time') return { sets, mode: 'time', sec: Math.round(num(raw.seconds ?? raw.sec, 45)), weight: convWeight(num(raw.weight, 0), unit, target) }
  // `reps` is the top of the range everywhere in this app, so repsMax lands there and repsMin
  // is written only when it is genuinely below it.
  const top = Math.max(1, Math.round(num(raw.repsMax ?? raw.reps, 10)))
  const bottom = Math.max(1, Math.round(num(raw.repsMin, top)))
  const out = { sets, mode: 'reps', reps: top, weight: convWeight(num(raw.weight, 0), unit, target) }
  if (bottom < top) out.repsMin = bottom
  return out
}

/**
 * Parse an LLM-generated routine file into the same bundle shape `mergePlan` already consumes,
 * plus the list of names that could not be resolved.
 *
 * `targetUnit` is the unit the app is in: weights arrive in the file's own unit and are
 * converted once, here, rather than being silently taken as kilograms.
 */
export function parseRoutineImport(raw, targetUnit = 'kg') {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw
  if (!data || !data.opengym_routine || !Array.isArray(data.routines)) {
    throw new Error(t('this isn’t an openGym routine file'))
  }
  const unit = data.unit === 'lb' ? 'lb' : 'kg'
  const unresolved = []
  const week = {}
  const routines = data.routines.filter(r => r && typeof r === 'object').map((r, ri) => {
    const ex = []
    ;(Array.isArray(r.exercises) ? r.exercises : []).forEach((e, ei) => {
      const name = String((e && (e.name ?? e.n)) || '').trim()
      if (!name) return
      const id = matchExercise(name)
      if (!id) { unresolved.push({ name, routine: ri, index: ei, raw: e }); return }
      ex.push({ id, ...llmExercise(e || {}, unit, targetUnit) })
    })
    const id = 'llm' + ri
    // Days are optional and only ever *offered* — applying them is a separate, unticked choice
    // in the preview, because importing a routine must not silently rewrite your calendar.
    ;(Array.isArray(r.days) ? r.days : []).forEach(d => {
      const n = Number(d)
      if (Number.isInteger(n) && n >= 0 && n <= 6) week[n] = id
    })
    return { id, name: String(r.name || '').trim() || t('Imported routine'), ex }
  })
  return {
    name: String(data.name || '').trim(),
    routines, week, customEx: [], unresolved, unit,
    dropped: 0,
    routineCount: routines.length,
    exerciseCount: routines.reduce((n, r) => n + r.ex.length, 0),
    scheduledDays: WEEK_ORDER.filter(d => week[d]).length
  }
}

/** Detect which of the two formats a pasted blob is, and parse it accordingly. */
export function parseAnyPlan(raw, targetUnit = 'kg') {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw
  if (data && data.opengym_routine) return { kind: 'routine', ...parseRoutineImport(data, targetUnit) }
  return { kind: 'plan', unresolved: [], ...parsePlan(data) }
}

/**
 * Apply the preview's decisions to a parsed bundle before it is merged.
 *
 * `choices` maps an unresolved index to either `{ action:'pick', id }` (use this exercise),
 * `{ action:'create' }` (make it a custom exercise) or anything else, meaning ignore it. It is
 * applied as a transformation rather than in place so the preview can be reopened and changed
 * without the parse having to be redone.
 */
export function applyResolutions(bundle, choices, targetUnit = 'kg') {
  const out = { ...bundle, routines: bundle.routines.map(r => ({ ...r, ex: [...r.ex] })), customEx: [...(bundle.customEx || [])] }
  ;(bundle.unresolved || []).forEach((u, i) => {
    const c = choices[i]
    if (!c || (c.action !== 'pick' && c.action !== 'create')) return
    let id = c.id
    if (c.action === 'create') {
      id = 'c' + uid()
      // Same shape the custom-exercise editor writes — `tg`/`eq` present so every reader,
      // the exercise search included, can treat it like any other record.
      out.customEx.push({ id, n: u.name.toLowerCase(), bp: guessBodyPart(esToEn(u.name.toLowerCase())), tg: '', eq: 'custom', custom: true })
    }
    if (!id) return
    const r = out.routines[u.routine]
    if (r) r.ex.push({ id, ...llmExercise(u.raw || {}, bundle.unit || 'kg', targetUnit) })
  })
  out.exerciseCount = out.routines.reduce((n, r) => n + r.ex.length, 0)
  return out
}

/* ------------------------------- printable PDF ------------------------------- */

const esc = str => String(str == null ? '' : str)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// One exercise's scheme, e.g. "3 × 10 · 60 kg", "3 × 0:45" or "2 × 20 min @ 8 km/h".
function scheme(e, unit) {
  const sets = e.sets || 1
  const mode = modeOf(e)
  if (mode === 'cardio') {
    const body = `${e.min || 20} min @ ${fmtNum(e.speed || 8)} km/h`
    return sets > 1 ? `${sets} × ${body}` : body
  }
  let s = mode === 'time' ? `${sets} × ${fmtSec(e.sec || 45)}` : `${sets} × ${e.reps ?? 10}`
  if (e.weight) s += ` · ${isBw(e) ? '+' : ''}${fmtNum(e.weight)} ${unit}`
  // A printed plan is read at the rack, so the split earns its four characters.
  if (mode !== 'time' && isPerSide(e)) s += ` · ${t('{0}/side', fmtNum(sideReps(e.reps ?? 10)))}`
  return s
}

// Group consecutive exercises sharing a superset id into rendered units.
function units(ex) {
  const out = []
  ex.forEach((e, i) => {
    const prev = ex[i - 1]
    if (i > 0 && e.sg && prev?.sg === e.sg) out[out.length - 1].push(e)
    else out.push([e])
  })
  return out
}

function routineHTML(r, unit) {
  const rows = units(r.ex).map(u => {
    const items = u.map(e => {
      const ex = EXIDX[e.id]
      const name = ex ? ex.n : t('Unknown exercise')
      const part = ex && ex.bp && ex.bp !== 'cardio' ? `<span class="part">${esc(ex.bp)}</span>` : ''
      return `<div class="ex"><div class="ex-n">${esc(name)}${part}</div><div class="ex-s">${esc(scheme(e, unit))}</div></div>`
    }).join('')
    return u.length > 1
      ? `<div class="ss"><div class="ss-tag">${esc(t('Superset'))}</div><div class="ss-items">${items}</div></div>`
      : items
  }).join('')
  const count = exCount(r.ex.length)
  return `<section class="routine">
    <div class="r-head"><h2>${esc(r.name)}</h2><span class="r-count">${esc(count)}</span></div>
    <div class="ex-list">${rows || `<div class="ex empty">${esc(t('No exercises yet.'))}</div>`}</div>
  </section>`
}

function weekHTML(S) {
  const rows = WEEK_ORDER.map(d => {
    const r = S.routines.find(x => x.id === S.week?.[d])
    const val = r ? esc(r.name) : `<span class="rest">${esc(t('Rest'))}</span>`
    return `<div class="w-row"><div class="w-day">${esc(t(DAYN[d]))}</div><div class="w-r">${val}</div></div>`
  }).join('')
  return `<div class="week">${rows}</div>`
}

/** Full self-contained HTML for the print/PDF view. */
export function planPrintHTML(S, owner) {
  const unit = S.unit || 'kg'
  const routines = (S.routines || []).filter(r => r.ex && r.ex.length)
  const body = routines.length
    ? routines.map(r => routineHTML(r, unit)).join('')
    : `<p class="none">${esc(t('No routines yet.'))}</p>`
  const sub = [owner, todayISO()].filter(Boolean).map(esc).join(' · ')
  return `<!doctype html><html><head><meta charset="utf-8">
<title>${esc(t('Weekly Training Plan'))}</title>
<style>
  @page { margin: 16mm 15mm; }
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body {
    margin: 0; color: #16181d; background: #fff;
    font: 14px/1.5 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-variant-numeric: tabular-nums;
  }
  .doc { max-width: 720px; margin: 0 auto; }
  header { border-bottom: 2px solid #16181d; padding-bottom: 12px; margin-bottom: 20px; }
  header .kicker { font-size: 11px; letter-spacing: .14em; text-transform: uppercase; color: #6a7a3a; font-weight: 700; }
  header h1 { font-size: 27px; letter-spacing: -.02em; margin: 3px 0 0; }
  header .sub { color: #6b7180; font-size: 13px; margin-top: 4px; }

  h3.block { font-size: 12px; letter-spacing: .1em; text-transform: uppercase; color: #8a90a0; margin: 0 0 8px; font-weight: 700; }

  .week { border: 1px solid #e4e6ec; border-radius: 10px; overflow: hidden; margin-bottom: 26px; break-inside: avoid; page-break-inside: avoid; }
  .w-row { display: flex; align-items: baseline; padding: 8px 14px; border-top: 1px solid #eef0f4; }
  .w-row:first-child { border-top: 0; }
  .w-day { width: 116px; font-weight: 600; color: #16181d; flex: none; }
  .w-r { text-transform: capitalize; }
  .rest, .w-r .rest { color: #a2a8b6; text-transform: none; }

  .routine { break-inside: avoid; page-break-inside: avoid; margin-bottom: 20px; padding: 14px 16px; border: 1px solid #e4e6ec; border-radius: 12px; }
  .r-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; border-bottom: 1px solid #eef0f4; padding-bottom: 8px; margin-bottom: 8px; break-after: avoid; page-break-after: avoid; }
  .r-head h2 { font-size: 18px; letter-spacing: -.01em; margin: 0; text-transform: capitalize; }
  .r-count { font-size: 12px; color: #8a90a0; white-space: nowrap; }

  .ex-list { display: flex; flex-direction: column; }
  .ex { display: flex; align-items: baseline; justify-content: space-between; gap: 14px; padding: 6px 0; break-inside: avoid; page-break-inside: avoid; }
  .ex + .ex, .ss + .ex, .ex + .ss { border-top: 1px solid #f2f3f6; }
  .ex-n { text-transform: capitalize; font-weight: 500; }
  .ex-n .part { text-transform: capitalize; color: #9aa0ae; font-weight: 400; font-size: 12px; margin-left: 8px; }
  .ex-s { color: #3d424e; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .ex.empty, .none { color: #a2a8b6; }

  .ss { break-inside: avoid; page-break-inside: avoid; border-left: 3px solid #cfe08a; padding-left: 12px; margin: 4px 0; }
  .ss-tag { font-size: 10px; letter-spacing: .08em; text-transform: uppercase; color: #6a7a3a; font-weight: 700; padding-top: 4px; }
  .ss .ex:first-of-type { padding-top: 2px; }

  footer { margin-top: 26px; padding-top: 10px; border-top: 1px solid #eef0f4; color: #a2a8b6; font-size: 11px; text-align: center; }
</style></head>
<body><div class="doc">
  <header>
    <div class="kicker">openGym</div>
    <h1>${esc(t('Weekly Training Plan'))}</h1>
    ${sub ? `<div class="sub">${sub}</div>` : ''}
  </header>
  <h3 class="block">${esc(t('Week schedule'))}</h3>
  ${weekHTML(S)}
  <h3 class="block">${esc(t('Routines'))}</h3>
  ${body}
  <footer>${esc(t('Made with openGym'))} · opengym.duarte-santos.ch</footer>
</div></body></html>`
}

/**
 * Render the plan and open the browser's print dialog (→ Save as PDF).
 * Uses a hidden iframe so we never navigate away or trip a popup blocker.
 */
export function printPlan(S, owner) {
  const ifr = document.createElement('iframe')
  ifr.setAttribute('aria-hidden', 'true')
  ifr.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;'
  document.body.appendChild(ifr)
  const cleanup = () => { try { ifr.remove() } catch (e) { /* */ } }
  const run = () => {
    const w = ifr.contentWindow
    if (!w) { cleanup(); return }
    w.onafterprint = cleanup
    setTimeout(cleanup, 60000)   // safety net if afterprint never fires
    w.focus()
    try { w.print() } catch (e) { cleanup() }
  }
  const doc = ifr.contentWindow.document
  doc.open(); doc.write(planPrintHTML(S, owner)); doc.close()
  // Give the iframe a tick to lay out before printing.
  if (doc.readyState === 'complete') setTimeout(run, 120)
  else ifr.onload = () => setTimeout(run, 120)
}
