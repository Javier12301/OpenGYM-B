// Routine drafts: everything that arrives from outside the app (an AI's JSON, a friend's plan
// file) becomes a draft first, and only `commitDraft` writes it into the real state.
//
// A draft is deliberately the same shape as `S.routines` plus a few review-only fields, so the
// routine editor can open it as it is. The review-only fields:
//   · routine.key / include / days — identity inside the draft, "import this one?", and the
//     weekdays it would be scheduled on (only ever applied by an explicit destination).
//   · ex.pending — a name the importer could not resolve. It stays WHERE IT WAS in the routine,
//     with its sets/reps parsed, until the user picks an equivalent (the entry gets an `id` and
//     loses `pending`), marks it to be created as their own exercise (`pending.create`), or
//     removes it. Unresolved alternatives are `{ name }` objects inside `alternatives`.
//
// Two halves, kept apart on purpose: parsing never touches a state, and committing never parses.

import { EXIDX, isCardio } from './exercises.js'
import { matchExercise } from './import-csv.js'
import { esToEn, guessBodyPart } from './import-es.js'
import { cleanupSg } from './history.js'
import { parsePlan, llmExercise, convWeight } from './plan-share.js'
import { addPlan, activePlan, scheduleRoutines } from './plans.js'
import { uid } from './format.js'
import { t } from './i18n.js'

/* ------------------------------ parse -> draft ------------------------------ */

const daysFrom = list => [...new Set((Array.isArray(list) ? list : []).map(Number)
  .filter(n => Number.isInteger(n) && n >= 0 && n <= 6))].sort((a, b) => a - b)

// Names -> ids, never guessed: anything matchExercise will not commit to stays a `{ name }`.
function resolveAlternatives(list, mainId) {
  const out = []
  ;(Array.isArray(list) ? list : []).forEach(raw => {
    const name = String(raw ?? '').trim()
    if (!name) return
    const id = matchExercise(name)
    if (id) { if (id !== mainId && !out.includes(id)) out.push(id) }
    else if (!out.some(a => typeof a === 'object' && a.name.toLowerCase() === name.toLowerCase())) out.push({ name })
  })
  return out
}

// One row of an AI-written per-set plan. Only what the row states is kept — a row is an override
// of the exercise's own numbers (see planRows), so an absent field must stay absent.
function setRow(raw, unit, targetUnit) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const n = v => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0)
  const top = n(r.repsMax ?? r.reps), lo = n(r.repsMin)
  const row = {}
  if (r.warmup === true || r.setType === 'warmup') row.setType = 'warmup'
  if (top) { row.reps = top; if (lo && lo < top) row.repsMin = lo }
  else if (lo) row.repsMin = lo
  if (r.weight != null && Number.isFinite(Number(r.weight)) && Number(r.weight) >= 0) row.weight = convWeight(Number(r.weight), unit, targetUnit)
  return row
}

// `"sets": [ {...}, ... ]` instead of a number: a per-set plan. The exercise's own reps/weight stay
// what the file said; when it said nothing, they come from the first working row, so a build
// that does not know about set plans still gets sensible numbers.
function withSetPlan(cfg, raw, unit, targetUnit) {
  if (!Array.isArray(raw.sets) || !raw.sets.length || cfg.mode !== 'reps') return cfg
  const setPlan = raw.sets.map(x => setRow(x, unit, targetUnit))
  const out = { ...cfg, sets: setPlan.length, setPlan }
  if (raw.reps == null && raw.repsMax == null && raw.repsMin == null && raw.weight == null) {
    const first = setPlan.find(x => x.setType !== 'warmup') || setPlan[0]
    if (first.reps) { out.reps = first.reps; if (first.repsMin) out.repsMin = first.repsMin; else delete out.repsMin }
    if (first.weight != null) out.weight = first.weight
  }
  return out
}

function routineDraft(r, ri, unit, targetUnit) {
  const ex = []
  ;(Array.isArray(r.exercises) ? r.exercises : []).forEach(e => {
    const name = String((e && (e.name ?? e.n)) || '').trim()
    if (!name) return
    const id = matchExercise(name)
    const cfg = withSetPlan(llmExercise(e || {}, unit, targetUnit), e || {}, unit, targetUnit)
    const out = id ? { id, ...cfg } : { pending: { name, raw: e }, ...cfg }
    const label = e && e.superset != null ? String(e.superset).trim() : ''
    if (label) out.sg = 'sg' + ri + '-' + label
    // Cardio has no alternatives list in the editor, so none is kept for it here either.
    const cardio = (e && e.mode === 'cardio') || (id && isCardio(id))
    const alts = cardio ? [] : resolveAlternatives(e && e.alternatives, id)
    if (alts.length) out.alternatives = alts
    ex.push(out)
  })
  cleanupSg(ex)
  return { key: 'd' + ri, include: true, name: String(r.name || '').trim() || t('Imported routine'), days: daysFrom(r.days), ex }
}

/** Parse an `opengym_routine` (AI) or `opengym_plan` (app) file into a draft. Throws if it is neither. */
export function draftFromImport(raw, targetUnit = 'kg') {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw
  if (data && data.opengym_routine) {
    if (!Array.isArray(data.routines)) throw new Error(t('this isn’t an openGym routine file'))
    const unit = data.unit === 'lb' ? 'lb' : 'kg'
    const routines = data.routines.filter(r => r && typeof r === 'object').map((r, ri) => routineDraft(r, ri, unit, targetUnit))
    // A weekday holds one routine. When the file gives the same day to two, the later one keeps
    // it — the same outcome committing would have had, now visible before anything is written.
    routines.forEach((r, i) => { r.days = r.days.filter(d => !routines.slice(i + 1).some(o => o.days.includes(d))) })
    return {
      kind: 'routine', name: String(data.name || '').trim(), group: String(data.name || '').trim(), unit, customEx: [], dropped: 0,
      routines
    }
  }
  const plan = parsePlan(data)
  // Loads are in the exporter's unit. Files from before it was recorded have no unit and are
  // taken as they are, which is what importing them always did.
  const from = data.unit === 'lb' || data.unit === 'kg' ? data.unit : targetUnit
  const conv = e => {
    if (from === targetUnit) return e
    const o = { ...e }
    if (o.weight) o.weight = convWeight(o.weight, from, targetUnit)
    if (Array.isArray(o.setPlan)) o.setPlan = o.setPlan.map(r => (r && r.weight ? { ...r, weight: convWeight(r.weight, from, targetUnit) } : r))
    return o
  }
  // A plan file's own custom exercises are not in the app's index until the import is committed,
  // so a cardio one would read as reps on the way through the editor. Its mode is made explicit.
  const cardioCustom = new Set(plan.customEx.filter(c => c.bp === 'cardio').map(c => c.id))
  return {
    kind: 'plan', name: plan.name, group: plan.name, unit: targetUnit, customEx: plan.customEx, dropped: plan.dropped,
    routines: plan.routines.map((r, ri) => ({
      ...r, key: 'd' + ri, include: true,
      days: daysFrom(Object.keys(plan.week).filter(d => plan.week[d] === r.id)),
      ex: r.ex.map(e => conv(cardioCustom.has(e.id) && !e.mode ? { ...e, mode: 'cardio' } : { ...e }))
    }))
  }
}

const isPendingAlt = a => a && typeof a === 'object'

/** How many decisions are still open in the routines that will be imported. */
export function pendingCount(draft) {
  let n = 0
  ;(draft.routines || []).filter(r => r.include !== false).forEach(r => (r.ex || []).forEach(e => {
    if (e.pending && !e.pending.create) n++
    ;(e.alternatives || []).forEach(a => { if (isPendingAlt(a) && !a.create) n++ })
  }))
  return n
}

/* ------------------------------ draft -> state ------------------------------ */

/**
 * Write the draft's included routines into `s` (call inside store.update) and schedule them
 * according to `dest`. The only place a draft touches the real state.
 *   dest.kind 'library' — routines only, no calendar is touched
 *             'plan'    — each routine's chosen weekdays are set on the active plan; other days keep theirs
 *             'newPlan' — a new plan scheduled from the chosen days; made active only if dest.activate
 */
export function commitDraft(s, draft, dest = { kind: 'library' }) {
  s.customEx = s.customEx || []
  s.routines = s.routines || []

  // A custom exercise per distinct name, reusing one the user already has.
  const customFor = name => {
    const n = name.toLowerCase()
    const same = s.customEx.find(c => (c.n || '').toLowerCase() === n)
    if (same) return same.id
    const id = 'c' + uid()
    // Same shape the custom-exercise editor writes — `tg`/`eq` present so every reader,
    // the exercise search included, can treat it like any other record.
    s.customEx.push({ id, n, bp: guessBodyPart(esToEn(n)), tg: '', eq: 'custom', custom: true })
    return id
  }

  // Customs carried by a plan file, only those an imported routine still uses: reuse one with the
  // same name + body part, else add it fresh.
  const used = new Set()
  ;(draft.routines || []).filter(r => r.include !== false).forEach(r => (r.ex || []).forEach(e => {
    if (e.id && !e.pending) used.add(e.id)
    ;(e.alternatives || []).forEach(a => { if (typeof a === 'string') used.add(a) })
  }))
  const exIdMap = {}
  ;(draft.customEx || []).filter(c => used.has(c.id)).forEach(c => {
    const same = s.customEx.find(x => (x.n || '').toLowerCase() === (c.n || '').toLowerCase() && x.bp === c.bp)
    if (same) { exIdMap[c.id] = same.id; return }
    const nid = uid()
    exIdMap[c.id] = nid
    s.customEx.push({ id: nid, n: c.n, bp: c.bp, tg: '', eq: 'custom', custom: true, ...(c.desc ? { desc: c.desc } : {}) })
  })
  const known = id => !!EXIDX[id] || s.customEx.some(c => c.id === id)

  const written = []
  ;(draft.routines || []).filter(r => r.include !== false).forEach(r => {
    const ex = []
    ;(r.ex || []).forEach(e => {
      const { pending, ...cfg } = e
      let id = cfg.id ? (exIdMap[cfg.id] || cfg.id) : null
      if (pending) id = pending.create ? customFor(pending.name) : null
      if (!id) return
      const out = { ...cfg, id }
      if (Array.isArray(e.alternatives)) {
        const alts = []
        e.alternatives.forEach(a => {
          const aid = isPendingAlt(a) ? (a.create ? customFor(a.name) : null) : (exIdMap[a] || a)
          if (aid && aid !== id && known(aid) && !alts.includes(aid)) alts.push(aid)
        })
        if (alts.length) out.alternatives = alts; else delete out.alternatives
      }
      ex.push(out)
    })
    cleanupSg(ex)
    // The file's name becomes the collection by default, so an imported program stays together.
    const group = (r.group ?? draft.group ?? '').trim()
    const routine = { id: uid(), name: r.name || t('Imported routine'), emoji: r.emoji, ...(r.prog ? { prog: r.prog } : {}), ...(group ? { group } : {}), ex }
    s.routines.push(routine)
    written.push({ id: routine.id, days: r.days || [] })
  })

  const result = { routineIds: written.map(w => w.id) }
  const assign = Object.fromEntries(written.map(w => [w.id, w.days]))
  if (dest.kind === 'plan') scheduleRoutines(s, activePlan(s)?.id, assign)
  else if (dest.kind === 'newPlan') {
    const plan = addPlan(s, dest.planName || draft.name)
    scheduleRoutines(s, plan.id, assign)
    result.planId = plan.id
    if (dest.activate) s.activePlanId = plan.id
  }
  return result
}
