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
import { mergedInto } from './exercise-merge.js'
import { esToEn, guessBodyPart } from './import-es.js'
import { cleanupSg, hasSetPlan, modeOf } from './history.js'
import { POLICY_NAME } from './progression.js'
import { parsePlan, llmExercise, convWeight } from './plan-share.js'
import { addPlan, activePlan, scheduleRoutines } from './plans.js'
import { uid } from './format.js'
import { t } from './i18n.js'

/* ------------------------------ parse -> draft ------------------------------ */

// A chat reply often wraps the JSON in a ``` fence or a sentence despite being asked not to: take
// the outermost object. Anything that still is not JSON says so in the user's language.
function parseReply(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}')
  try { return JSON.parse(a >= 0 && b > a ? text.slice(a, b + 1) : text) }
  catch { throw new Error(t('That isn’t valid JSON — paste the whole reply.')) }
}

const daysFrom = list => [...new Set((Array.isArray(list) ? list : []).map(Number)
  .filter(n => Number.isInteger(n) && n >= 0 && n <= 6))].sort((a, b) => a - b)

// Names -> ids, never guessed: anything the matcher will not commit to stays a `{ name }`.
function resolveAlternatives(list, mainId, match = matchExercise) {
  const out = []
  ;(Array.isArray(list) ? list : []).forEach(raw => {
    const name = String(raw ?? '').trim()
    if (!name) return
    const id = match(name)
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

const nameOf = e => String((e && (e.name ?? e.n)) || '').trim()
const entriesOf = r => (Array.isArray(r.exercises) ? r.exercises : []).filter(e => e && typeof e === 'object' && nameOf(e))
const parseCfg = (e, unit, targetUnit) => withSetPlan(llmExercise(e, unit, targetUnit), e, unit, targetUnit)

// Per-exercise settings an AI may also state. Anything malformed is left out rather than guessed.
function optionalsOf(e, unit, targetUnit) {
  const o = {}
  if (typeof e.prog === 'string' && POLICY_NAME[e.prog]) o.prog = e.prog
  if (Number(e.inc) > 0) o.inc = e.mode === 'time' ? Number(e.inc) : convWeight(Number(e.inc), unit, targetUnit)
  if (typeof e.bodyweight === 'boolean') o.bodyweight = e.bodyweight
  if (e.side === true) o.side = true
  return o
}

function routineDraft(r, ri, unit, targetUnit, match = matchExercise) {
  const ex = []
  entriesOf(r).forEach(e => {
    const name = nameOf(e)
    const id = match(name)
    const cfg = { ...parseCfg(e, unit, targetUnit), ...optionalsOf(e, unit, targetUnit) }
    const out = id ? { id, ...cfg } : { pending: { name, raw: e }, ...cfg }
    const label = e.superset != null ? String(e.superset).trim() : ''
    if (label) out.sg = 'sg' + ri + '-' + label
    // Cardio has no alternatives list in the editor, so none is kept for it here either.
    const cardio = e.mode === 'cardio' || (id && isCardio(id))
    const alts = cardio ? [] : resolveAlternatives(e.alternatives, id, match)
    if (alts.length) out.alternatives = alts
    ex.push(out)
  })
  cleanupSg(ex)
  return { key: 'd' + ri, include: true, name: String(r.name || '').trim() || t('Imported routine'), days: daysFrom(r.days), ex }
}

/** Parse an `opengym_routine` (AI) or `opengym_plan` (app) file into a draft. Throws if it is neither. */
export function draftFromImport(raw, targetUnit = 'kg') {
  const data = typeof raw === 'string' ? parseReply(raw) : raw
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
  // One collection for the import, shown and editable on the review screen: the sender's when all
  // their routines shared one, else the plan's name.
  const groups = [...new Set(plan.routines.map(r => (r.group || '').trim()))]
  return {
    kind: 'plan', name: plan.name, group: groups.length === 1 && groups[0] ? groups[0] : plan.name, unit: targetUnit, customEx: plan.customEx, dropped: plan.dropped,
    routines: plan.routines.map((r, ri) => {
      const { group, ...rest } = r
      return {
        ...rest, key: 'd' + ri, include: true,
        days: daysFrom(Object.keys(plan.week).filter(d => plan.week[d] === r.id)),
        // Slot keys belong to whoever owns the routine; the recipient's are made on their side.
        ex: r.ex.map(({ key, ...e }) => conv(cardioCustom.has(e.id) && !e.mode ? { ...e, mode: 'cardio' } : e))
      }
    })
  }
}

/* ------------------------------ edit with AI ------------------------------ */
//
// An existing routine goes out as an `opengym_routine` (names, never ids), comes back from the AI,
// and is opened as a one-routine draft aimed at that routine. The reply is not trusted to repeat
// everything: each returned exercise is paired with the one it was (same exercise, same
// occurrence - so a routine that does an exercise twice pairs them in order) and merged field by
// field. A field the reply leaves out keeps its value; `null` clears it; a value replaces it.

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k)
const OPTIONALS = ['prog', 'inc', 'bodyweight', 'side']

// reps is the top of the range in this app; the AI format spells a range as repsMin/repsMax.
const repsToLlm = (reps, lo) => (lo > 0 && lo < reps ? { repsMin: lo, repsMax: reps } : { reps })

/** One routine as the AI format, so it can be pasted into a chat and edited there. */
export function routineToLlm(routine, unit = 'kg') {
  const labels = {}
  const exercises = (routine.ex || []).map(e => {
    const o = { name: (EXIDX[e.id] || {}).n || e.id }
    const mode = modeOf(e)
    if (mode === 'cardio') Object.assign(o, { mode: 'cardio', sets: e.sets }, e.min != null ? { minutes: e.min } : {}, e.speed != null ? { speed: e.speed } : {})
    else if (mode === 'time') Object.assign(o, { mode: 'time', sets: e.sets }, e.sec != null ? { seconds: e.sec } : {}, e.weight != null ? { weight: e.weight } : {})
    else {
      o.sets = hasSetPlan(e)
        ? e.setPlan.map(r => ({
          ...(r.setType === 'warmup' ? { warmup: true } : {}),
          ...(r.reps > 0 ? repsToLlm(r.reps, r.repsMin) : r.repsMin > 0 ? { repsMin: r.repsMin } : {}),
          ...(r.weight != null ? { weight: r.weight } : {})
        }))
        : e.sets
      if (e.reps != null) Object.assign(o, repsToLlm(e.reps, e.repsMin))
      if (e.weight != null) o.weight = e.weight
    }
    if (e.sg) o.superset = labels[e.sg] ??= (n => LETTERS[n % 26] + (n >= 26 ? Math.floor(n / 26) : ''))(Object.keys(labels).length)
    if (Array.isArray(e.alternatives) && e.alternatives.length) o.alternatives = e.alternatives.map(a => (EXIDX[a] || {}).n || a)
    OPTIONALS.forEach(k => { if (e[k] != null) o[k] = e[k] })
    return o
  })
  return { opengym_routine: 1, unit, routines: [{ name: routine.name, ...(routine.prog ? { prog: routine.prog } : {}), exercises }] }
}

// One returned exercise `e` over the original config `o`. `p` is the same exercise as parsed for a
// new entry - its resolved superset id and alternatives are reused here.
function mergeEx(o, e, p, unit, targetUnit) {
  const was = modeOf(o)
  const mode = has(e, 'mode') ? (e.mode === 'time' || e.mode === 'cardio' || e.mode === 'reps' ? e.mode : modeOf({ id: o.id })) : was
  // Parsed as the mode it will have, so a reply that only says "seconds": 60 reads as a hold.
  const q = parseCfg({ ...e, mode }, unit, targetUnit)
  let m = structuredClone(o)
  if (mode !== was) {
    // A different mode is a different prescription: its numbers come from the reply, and only
    // what does not depend on the mode is carried over.
    const keep = {}
    ;['key', 'sg', 'alternatives', 'bodyweight', 'prog', 'inc'].forEach(k => { if (o[k] !== undefined) keep[k] = o[k] })
    m = { id: o.id, ...keep, ...q }
    if (mode === 'cardio' && !isCardio(o.id)) m.mode = 'cardio'
  } else {
    if (has(e, 'sets')) {
      if (Array.isArray(e.sets) && q.setPlan) { m.setPlan = q.setPlan; m.sets = q.sets }
      else if (e.sets === null) {
        if (m.setPlan) m.sets = Math.max(1, m.setPlan.filter(r => r.setType !== 'warmup').length)
        delete m.setPlan
      } else { m.sets = q.sets; delete m.setPlan }
    }
    // reps and repsMin are one pair: a reply that restates the top restates the range too. One
    // that only touches the bottom leaves the top alone.
    if (has(e, 'reps') || has(e, 'repsMax')) {
      m.reps = q.reps
      if (q.repsMin) m.repsMin = q.repsMin; else delete m.repsMin
    } else if (has(e, 'repsMin')) {
      const lo = Math.round(Number(e.repsMin))
      if (lo > 0 && lo < (m.reps || 0)) m.repsMin = lo; else delete m.repsMin
    }
    // A bodyweight rep ceiling below the new target would say "add a set" on day one.
    if (m.repsMax > 0 && m.repsMax < m.reps) m.repsMax = m.reps
    if (has(e, 'weight')) m.weight = e.weight === null ? 0 : (q.weight || 0)
    if (has(e, 'seconds') || has(e, 'sec')) m.sec = q.sec
    if (has(e, 'minutes') || has(e, 'min')) m.min = q.min
    if (has(e, 'speed')) m.speed = q.speed
  }
  if (has(e, 'superset')) { if (p.sg) m.sg = p.sg; else delete m.sg }
  if (has(e, 'alternatives')) { if (p.alternatives) m.alternatives = p.alternatives; else delete m.alternatives }
  OPTIONALS.forEach(k => {
    if (!has(e, k)) return
    if (e[k] === null || (k === 'side' && e[k] === false)) delete m[k]
    else if (p[k] !== undefined) m[k] = p[k]
  })
  return m
}

/**
 * Parse an AI reply to `routineToLlm(routine)` into a draft that edits `routine` in place.
 * Entries paired with an original carry `was` (its index in routine.ex); `base` is the routine
 * as it was, so the review can say what is new, what changed and what was dropped.
 */
export function draftFromEdit(raw, routine, targetUnit = 'kg') {
  const data = typeof raw === 'string' ? parseReply(raw) : raw
  const src = data && data.opengym_routine && Array.isArray(data.routines) ? data.routines.find(r => r && typeof r === 'object') : null
  if (!src) throw new Error(t('this isn’t an openGym routine file'))
  // The routine went out in the user's unit, so a reply that drops the field meant that one.
  const unit = data.unit === 'lb' || data.unit === 'kg' ? data.unit : targetUnit
  const orig = routine.ex || []
  // The routine's own exercises first: a custom exercise only this user has is not in the
  // matcher's dataset, and must still pair with itself.
  const own = new Map()
  orig.forEach(e => [e.id, ...(e.alternatives || [])].forEach(id => {
    const n = EXIDX[id] && EXIDX[id].n
    if (n && !own.has(n.toLowerCase())) own.set(n.toLowerCase(), id)
  }))
  const match = name => own.get(name.toLowerCase()) || matchExercise(name)
  // Superset ids from the reply get a fresh namespace, so a label cannot land on an id a group the
  // reply did not mention is still using.
  const parsed = routineDraft(src, 'e' + uid(), unit, targetUnit, match)
  const replies = entriesOf(src)
  const seen = {}
  // A reply with no exercise list at all only meant to change the routine itself.
  const ex = !Array.isArray(src.exercises) ? orig.map((o, i) => ({ ...structuredClone(o), was: i })) : parsed.ex.map((p, i) => {
    if (!p.id) return p
    const k = seen[p.id] = (seen[p.id] || 0) + 1
    const at = orig.map((o, idx) => (o.id === p.id ? idx : -1)).filter(idx => idx >= 0)[k - 1]
    if (at == null) return p
    return { ...mergeEx(orig[at], replies[i], p, unit, targetUnit), was: at }
  })
  // A superset the reply kept together keeps its old id, so an unchanged routine commits unchanged.
  const reused = new Set()
  ;[...new Set(ex.map(e => e.sg).filter(Boolean))].forEach(sg => {
    const olds = [...new Set(ex.filter(e => e.sg === sg).map(e => (e.was != null ? orig[e.was].sg : null)))]
    const old = olds.length === 1 ? olds[0] : null
    if (old && old !== sg && !reused.has(old) && !ex.some(e => e.sg === old)) {
      reused.add(old)
      ex.forEach(e => { if (e.sg === sg) e.sg = old })
    }
  })
  cleanupSg(ex)
  const prog = !has(src, 'prog') ? routine.prog : (typeof src.prog === 'string' && POLICY_NAME[src.prog] ? src.prog : src.prog === null ? undefined : routine.prog)
  return {
    kind: 'edit', targetRoutineId: routine.id, name: routine.name, group: '', unit, customEx: [], dropped: 0,
    base: structuredClone(orig),
    routines: [{ key: 'd0', include: true, name: String(src.name || '').trim() || routine.name, emoji: routine.emoji, ...(prog ? { prog } : {}), days: [], ex }]
  }
}

// Key order and absent-vs-undefined do not make a config different.
const canon = v => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().filter(k => x[k] !== undefined).map(k => [k, x[k]])) : x))

/** For an edit draft: 'new', 'changed' or null (unchanged) for one of its entries. */
export function editStatus(draft, e) {
  if (!draft || draft.kind !== 'edit') return null
  if (e.was == null) return 'new'
  const { was, ...cfg } = e
  return canon(cfg) === canon(draft.base[was]) ? null : 'changed'
}

/** For an edit draft: the original entries nothing in the draft points at any more. */
export const removedOf = draft => (draft && draft.kind === 'edit'
  ? draft.base.map((ex, idx) => ({ ex, idx })).filter(({ idx }) => !draft.routines[0].ex.some(e => e.was === idx))
  : [])

/** Put a removed original back, ahead of the first entry that came after it. Mutates the draft. */
export function restoreRemoved(draft, idx) {
  const ex = draft.routines[0].ex
  if (ex.some(e => e.was === idx) || !draft.base[idx]) return
  const at = ex.findIndex(e => e.was > idx)
  ex.splice(at < 0 ? ex.length : at, 0, { ...structuredClone(draft.base[idx]), was: idx })
  // Its superset partners lost the link when it left (a group of one is no group); give it back
  // to the ones that still have none.
  const sg = draft.base[idx].sg
  if (sg) ex.forEach(e => { if (e.was != null && !e.sg && draft.base[e.was].sg === sg) e.sg = sg })
  cleanupSg(ex)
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
    if (same) return mergedInto(s, same.id)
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
    if (same) { exIdMap[c.id] = mergedInto(s, same.id); return }
    const nid = uid()
    exIdMap[c.id] = nid
    s.customEx.push({ id: nid, n: c.n, bp: c.bp, tg: '', eq: 'custom', custom: true, ...(c.desc ? { desc: c.desc } : {}) })
  })
  const known = id => !!EXIDX[id] || s.customEx.some(c => c.id === id)

  const exOf = r => {
    const ex = []
    ;(r.ex || []).forEach(e => {
      const { pending, was, ...cfg } = e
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
    return ex
  }

  // An AI edit lands on the routine it came from: same id, so its history and every plan that
  // schedules it stay pointed at it.
  if (draft.kind === 'edit') {
    const r = draft.routines[0]
    const target = s.routines.find(x => x.id === draft.targetRoutineId)
    if (!r || !target) return { routineIds: [] }
    target.name = r.name || target.name
    target.ex = exOf(r)
    if (r.emoji !== undefined) target.emoji = r.emoji
    if (r.prog) target.prog = r.prog; else delete target.prog
    return { routineIds: [target.id] }
  }

  const written = []
  ;(draft.routines || []).filter(r => r.include !== false).forEach(r => {
    const ex = exOf(r)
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
