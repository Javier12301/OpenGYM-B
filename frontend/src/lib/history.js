// Pure helpers over the state object S (ported 1:1 from the vanilla app).
import { todayISO, isoOf, weekKey, fmtNum, uid } from './format.js'
import { isCardio, isBodyweightEq } from './exercises.js'
import { t } from './i18n.js'
import { is1RMRecord } from './onerm.js'
import { planWeek } from './plans.js'

// How an exercise is logged (issue #16). This used to be derived from the body part alone,
// which meant a plank or a farmer's carry could only be timed by filing it under cardio.
// A routine entry can now say so explicitly:
//   reps   — weight × reps      sets look like { w, r }
//   time   — a work duration    sets look like { sec, w }   (w = 0 for bodyweight)
//   cardio — duration + speed   sets look like { min, speed }
// An entry without `mode` behaves exactly as before, so every existing plan, workout and
// plan file is read unchanged and nothing needs migrating.
export function modeOf(cfg) {
  const m = cfg && cfg.mode
  if (m === 'reps' || m === 'time' || m === 'cardio') return m
  return isCardio(cfg && cfg.id) ? 'cardio' : 'reps'
}

// Two flags that ride on top of a mode rather than making new ones (issues #31/#32), because
// "bodyweight" and "per side" are true of a rep set and of a timed hold alike:
//   bodyweight — the exercise carries no load of its own, so `w` means *added* weight and is
//                asked for only once you say there is some. Seeded from the equipment field.
//                Spelled out rather than `bw`, which a workout already uses for the weigh-in
//                it was logged at — two different things one letter apart is a bug waiting.
//   side       — the exercise is unilateral. You still log what you did: 16, the total across
//                both sides. The split is derived for planning ("8 per side"), never entered
//                — a number that sometimes means one side and sometimes both is the thing
//                that made this ambiguous in the first place, and one rep count that always
//                means the same thing beats two that need a legend.
// Both are absent on every plan, workout and backup written before they existed, and absent
// reads as false, so nothing needs migrating.
export const isBw = cfg => (cfg && cfg.bodyweight != null ? !!cfg.bodyweight : isBodyweightEq(cfg && cfg.id))
export const isPerSide = cfg => !!(cfg && cfg.side)
// What one side did, for display only. Half of an odd total is shown as it falls (8.5) rather
// than rounded away: it means the sides were not even, which is worth seeing.
export const sideReps = reps => (reps || 0) / 2
// Unilateral work moves in pairs, so its rep target steps by two — 16, 18, 20 — and a total
// that stayed odd would put a rep on one side and not the other.
export const repStep = cfg => (isPerSide(cfg) ? 2 : 1)

// mm:ss for a work duration — seconds alone read badly past a minute ("90 s" vs "1:30").
export function fmtSec(sec) {
  const n = Math.max(0, Math.round(Number(sec) || 0))
  return Math.floor(n / 60) + ':' + String(n % 60).padStart(2, '0')
}

// How hard a set felt, if the profile logs it at all. Two scales for the same thing, kept in
// their own fields: RIR counts the reps still in the tank, RPE reads the same effort off a
// 10-point scale from the top (RPE 8 ≈ RIR 2). A set logged on one scale is never silently
// rewritten as the other — switching the setting changes what new sets ask for, nothing else.
// `min`..`max` is the range the stepper walks. RIR bottoms out at 0 (a set taken to failure);
// RPE bottoms out at 6, since the scale is only meaningful for working sets and anything
// lighter is a warm-up nobody rates.
export const EFFORT = {
  rir: { f: 'rir', hd: 'RIR', step: 0.5, min: 0, max: 10 },
  rpe: { f: 'rpe', hd: 'RPE', step: 0.5, min: 6, max: 10 }
}
// One tap of an effort stepper. Empty is not 0 — an unlogged effort must not become "went to
// failure" from one stray tap — so − on an empty cell leaves it empty, and + starts at the
// bottom of the scale and walks up from there in even steps. Stepping back off the bottom
// clears the cell again, so a mistap is undoable. null means "nothing logged"; the caller
// stores that by dropping the key rather than writing a null.
export function stepEffort(kind, cur, dir) {
  const e = EFFORT[kind]
  if (!e) return cur ?? null
  if (cur == null) return dir < 0 ? null : e.min
  const n = Math.round((cur + dir * e.step) * 100) / 100
  if (dir < 0 && n < e.min) return null
  // only the ceiling is enforced on the way up: a value typed below the floor (nothing stops
  // someone entering RPE 3) still steps in even increments instead of snapping to the floor.
  return dir > 0 ? Math.min(e.max, n) : Math.max(e.min, n)
}
// A typed effort is capped but not floored — clamping up while someone types "10" would turn
// the first keystroke into the floor and fight the input.
export const capEffort = (kind, v) =>
  (v == null || !EFFORT[kind] ? v : Math.min(EFFORT[kind].max, v))
// Which scale a profile logs. `showRir` is the boolean this replaced and is only consulted
// when the profile has no answer of its own — an explicit 'none' has to win over it, or a
// backup or another device that still carries the old flag would switch the column back on.
export const effortOf = S => {
  const e = S && S.effort
  return e === 'none' || EFFORT[e] ? e : (S && S.showRir ? 'rir' : 'none')
}
// The "(RIR 2)" / "(RPE 8)" tail on a set summary, empty when nothing was logged.
const effortTail = s => {
  const k = s.rir != null ? 'rir' : s.rpe != null ? 'rpe' : null
  return k ? ` (${EFFORT[k].hd} ${fmtNum(s[k])})` : ''
}

// A set that was not ordinary working work says so wherever it is read back — the history
// sheet, the workout summary and the exported log all go through here.
const classTail = s => {
  const r = setResultOf(s)
  // The same marks the set rows use: ✗ for a set short of its target, words only for the rare one.
  if (r === 'failed') return ' ✗'
  if (r === 'invalid') return ' (' + t('invalid') + ')'
  return setTypeOf(s) === 'warmup' ? ' (' + t('warm-up') + ')' : ''
}

// One-line summary of a logged set. `cfg` carries the mode when the caller has it (a routine
// entry or a workout entry); passing an id alone keeps the old body-part behaviour.
export function setLabel(id, s, cfg) {
  const c = cfg || { id }
  const mode = modeOf(c)
  if (mode === 'cardio') return `${s.min || 0} min @ ${fmtNum(s.speed || 0)} km/h` + classTail(s)
  if (mode === 'time') return fmtSec(s.sec) + (s.w > 0 ? ` · ${fmtNum(s.w)}` : '') + classTail(s)
  // Bodyweight reads as what you did — "12", or "+10 × 12" once there is a belt involved —
  // rather than "0×12", which says a set was performed with no weight and means nothing.
  // A per-side set needs no mark here: the number logged is the total, the same as every
  // other set in the app.
  const reps = s.r || 0
  if (isBw({ ...c, id: c.id ?? id })) {
    const load = s.w > 0 ? `+${fmtNum(s.w)} × ` : ''
    return `${load}${reps}` + effortTail(s) + dropsTail(s) + classTail(s)
  }
  return `${fmtNum(s.w || 0)}×${reps}` + effortTail(s) + dropsTail(s) + classTail(s)
}
// Default config for a freshly added exercise.
export function defaultConfig(id, mode) {
  const m = mode || modeOf({ id })
  if (m === 'cardio') return { sets: 1, min: 20, speed: 8 }
  // Written only when it is true, so a barbell config is byte-for-byte what it was before
  // the flag existed and a plan file gains nothing it does not need.
  const bw = isBodyweightEq(id) ? { bodyweight: true } : {}
  if (m === 'time') return { sets: 3, sec: 45, weight: 0, mode: 'time', ...bw }
  return { sets: 3, reps: 10, weight: 0, mode: 'reps', ...bw }
}
// One-line summary of a planned exercise ("3 × 10 · 60 kg"), shared by the routine editor
// and the plan export so a mode is described the same way everywhere.
export function exLine(cfg, unit) {
  const mode = modeOf(cfg)
  const n = cfg.sets || 1
  // Added weight reads as added: "+10 kg" on a dip belt, "60 kg" on a barbell.
  const load = cfg.weight ? ' · ' + (isBw(cfg) ? '+' : '') + fmtNum(cfg.weight) + ' ' + unit : ''
  if (mode === 'cardio') return `${n} × ${cfg.min || 20} min @ ${fmtNum(cfg.speed || 8)} km/h`
  if (mode === 'time') return `${n} × ${fmtSec(cfg.sec || 45)}${load}`
  // A per-set plan reads as its working sets, with warm-ups counted in front: "2W + 3 × 6–12 · 60–70 kg".
  if (hasSetPlan(cfg)) {
    const rows = planRows(cfg)
    const work = workingRows(cfg).length ? workingRows(cfg) : rows
    const span = (a, b, f) => (a === b ? f(a) : `${f(a)}–${f(b)}`)
    const lo = Math.min(...work.map(r => r.repsMin || r.reps || 0)), hi = Math.max(...work.map(r => r.reps || 0))
    const wl = Math.min(...work.map(r => r.weight)), wh = Math.max(...work.map(r => r.weight))
    const kg = wh > 0 ? ' · ' + (isBw(cfg) ? '+' : '') + span(wl, wh, fmtNum) + ' ' + unit : ''
    const wu = rows.length - workingRows(cfg).length
    return `${wu ? wu + 'W + ' : ''}${work.length} × ${span(lo, hi, String)}${kg}`
  }
  // This is the line with room for it, so the split is spelled out: "3 × 16 · 8/side".
  const split = isPerSide(cfg) ? ' · ' + t('{0}/side', fmtNum(sideReps(cfg.reps))) : ''
  // A range reads as a range ("3 × 8–12"); a target of one collapses back to "3 × 10", which
  // is what every plan written before ranges existed still prints.
  const { min, max } = repRange(cfg)
  const reps = min && max && min !== max ? `${min}–${max}` : (max || cfg.reps)
  return `${n} × ${reps}${load}${split}`
}

// Drop superset ids that no longer have an adjacent partner (after unlink/reorder/remove).
export function cleanupSg(ex) {
  ex.forEach((e, i) => {
    if (e.sg && !(ex[i - 1]?.sg === e.sg || ex[i + 1]?.sg === e.sg)) delete e.sg
  })
}

// How a set is classified (issue: warm-ups, failed and mis-executed sets).
//
// Two independent axes rather than one enum, because they answer different questions:
//   setType — was this work, or a warm-up ramp?      working | warmup
//   result  — did it go the way it was supposed to?  completed | failed | invalid
// A warm-up can still be failed; a working set can be invalid (bad execution). Collapsing
// them into one field would have made "failed warm-up" unrepresentable.
//
// BOTH are optional and absent means working/completed, so every workout, plan file and
// backup written before this existed reads exactly as it did — nothing needs migrating.
export const setTypeOf = s => (s && s.setType === 'warmup' ? 'warmup' : 'working')
export const setResultOf = s => {
  const r = s && s.result
  return r === 'failed' || r === 'invalid' ? r : 'completed'
}
// A failed set was still performed under load, so the volume is real and the fatigue was
// real — it is only the *target* that was missed. An invalid one (bad form, wrong machine)
// is the opposite: it happened, it stays in the log, but it is not evidence of anything.
export const countsForVolume = s => setTypeOf(s) === 'working' && setResultOf(s) !== 'invalid'
// Progression judges the same sets it would count as work.
export const countsForProgress = countsForVolume
// A record has to be a working set that actually met its target. A warm-up is light by
// definition, and neither a failed nor an invalid set is a performance worth recording.
export const countsForPR = s => setTypeOf(s) === 'working' && setResultOf(s) === 'completed'

// Actual reps against the target (Fase 3). The floor of set i is its own plan row when the
// exercise has one, else the bottom of the exercise's range — computed, never stored, so every
// set ever logged can be read against it and nothing had to be migrated.
export function repFloorAt(entry, i) {
  const cfg = { ...((entry && entry.target) || {}), id: entry && entry.id }
  if (modeOf(cfg) !== 'reps') return 0
  // Matched by working-set ordinal, not by position: a session that skipped or dropped its
  // warm-ups (or was compacted by a swap) still lines its working sets up with the working rows.
  if (hasSetPlan(cfg)) {
    const k = ((entry && entry.sets) || []).slice(0, i).filter(x => setTypeOf(x) === 'working').length
    const row = planRows(cfg).filter(r => r.setType === 'working')[k]
    if (row) return row.repsMin > 0 ? row.repsMin : (row.reps || 0)
  }
  return repRange(cfg).min
}
/** Reps a working set fell short of its floor by; 0 when it made it or has no target. */
export function shortfall(entry, i) {
  const s = entry && entry.sets && entry.sets[i]
  if (!s || setTypeOf(s) !== 'working' || s.r == null) return 0
  const floor = repFloorAt(entry, i)
  return floor > 0 ? Math.max(0, floor - (s.r || 0)) : 0
}
/**
 * What to do after a set came up short, the way a coach would autoregulate: a rep or two is a
 * normal off set, keep the weight; three or more says the load is wrong today, so the weight
 * that set itself predicts for the floor (Epley, rounded down to a loadable step).
 * → null | { miss, kind: 'keep' | 'lower' | 'note', w? }   ('note': nothing to lower)
 */
export function missAdvice(entry, i, unit) {
  const miss = shortfall(entry, i)
  if (!miss) return null
  const s = entry.sets[i]
  if (!(s.w > 0)) return { miss, kind: 'note' }
  if (miss <= 2) return { miss, kind: 'keep' }
  const step = unit === 'lb' ? 5 : 2.5
  // Epley reads reps against one limb: a per-side set logs the total, so both halve.
  const per = isPerSide({ ...(entry.target || {}), id: entry.id }) ? 2 : 1
  const floor = repFloorAt(entry, i) / per
  let w = Math.floor(s.w * (1 + (s.r || 0) / per / 30) / (1 + floor / 30) / step) * step
  if (w >= s.w) w = s.w - step
  return { miss, kind: 'lower', w: Math.max(0, Math.round(w * 100) / 100) }
}

/** Row labels for a list of sets: warm-ups read "W" and working sets are numbered on their own,
 *  so one warm-up gives W, 1, 2 instead of W, 2, 3. */
export const setNumbers = sets => {
  let n = 0
  return (sets || []).map(s => (setTypeOf(s) === 'warmup' ? 'W' : String(++n)))
}

/** Working sets the plan asks for that the session does not have, e.g. after a planned set was
 *  re-marked as a warm-up. Progression judges the session on its working sets, so without a
 *  warning that session would quietly read as a miss. */
export function missingWorkingSets(entry) {
  const target = { ...((entry && entry.target) || {}), id: entry && entry.id }
  if (modeOf(target) === 'cardio') return 0
  const planned = hasSetPlan(target) ? planRows(target).filter(r => r.setType === 'working').length : (target.sets || 0)
  const have = ((entry && entry.sets) || []).filter(countsForProgress).length
  return Math.max(0, planned - have)
}

// The rep target as a range. `reps` alone (every plan written before ranges existed) is a
// range of one, which is why nothing had to be migrated. `repsMax` was already the ceiling
// for bodyweight progression and `reps` was already the top of the range for the double
// policy, so both keep their meaning here rather than being renamed underneath the data.
export function repRange(cfg) {
  const c = cfg || {}
  const max = c.repsMax > 0 ? c.repsMax : (c.reps > 0 ? c.reps : 0)
  const min = c.repsMin > 0 ? Math.min(c.repsMin, max) : max
  return { min, max }
}

// Per-set planning (warm-ups, a top set, back-offs). `cfg.setPlan` is an optional list of rows,
// each an OVERRIDE of the exercise's own fields: whatever a row leaves out falls back to
// reps/repsMin/weight, which are never rewritten from the rows and stay what an older build —
// or a routine without a plan — reads. reps and repsMin fall back as a pair, so a row that says
// "12" is a single target rather than inheriting the exercise's lower bound. Reps work only.
export const hasSetPlan = cfg =>
  !!(cfg && Array.isArray(cfg.setPlan) && cfg.setPlan.length && modeOf(cfg) === 'reps')

/** The rows a session is built from, with fallbacks applied. One row per set, plan or not. */
export function planRows(cfg) {
  const c = cfg || {}
  const pair = (reps, lo) => ({ reps, ...(lo > 0 && lo < reps ? { repsMin: lo } : {}) })
  const base = { ...pair(c.reps, c.repsMin), weight: c.weight || 0 }
  if (!hasSetPlan(c)) return Array.from({ length: Math.max(1, c.sets || 1) }, () => ({ setType: 'working', ...base }))
  return c.setPlan.map(row => {
    const r = row || {}
    const own = r.reps > 0 || r.repsMin > 0
    // A row that only moves the bottom of the range keeps the exercise's top.
    const reps = own ? (r.reps > 0 ? r.reps : Math.max(r.repsMin, base.reps || 0)) : base.reps
    return {
      setType: r.setType === 'warmup' ? 'warmup' : 'working',
      ...(own ? pair(reps, r.repsMin) : pair(reps, base.repsMin)),
      weight: typeof r.weight === 'number' && r.weight >= 0 ? r.weight : base.weight
    }
  })
}
const workingRows = cfg => planRows(cfg).filter(r => r.setType === 'working')

export function lastEntryFor(S, exId) {
  const ws = (S && S.workouts) || []
  for (let i = ws.length - 1; i >= 0; i--) {
    const en = (ws[i].entries || []).find(e => e.id === exId)
    // `target` is what the session prescribed; finished workouts carry it so labels and the
    // progression engine can read a session back the way it was logged. Older workouts have
    // none — modeOf() falls back to the body part for them, which is what they were.
    if (en && en.sets.some(s => s.done)) return { d: ws[i].d, sets: en.sets.filter(s => s.done), target: en.target || null }
  }
  return null
}
export function bestWeightFor(S, exId) {
  let best = 0
  ;((S && S.workouts) || []).forEach(w => (w.entries || []).forEach(e => {
    if (e.id === exId) {
      e.sets.forEach(s => { if (s.done && countsForPR(s) && s.w > best) best = s.w })
      if (e.topW && e.topW > best) best = e.topW
    }
  }))
  return best
}
/* ---------------------------------------------------------------- records -- */
// PRs used to be worked out once, at the end of a session — the one moment they are least
// useful, since the set that earned it was twenty minutes ago. These are the same two rules
// `doFinishWorkout` applied, pulled out so the active workout can ask the question the instant
// a set is checked off. One definition of a record instead of two that can drift apart.
//
// Everything here keys off `entry.id`, which is always the exercise ACTUALLY performed. A
// substituted entry therefore sets a record for the substitute, never for the exercise the
// routine had asked for.

// The heaviest set in this entry allowed to set a record. Warm-ups, failed and invalid sets
// are excluded: a record has to be work that met its target.
const prBestOf = entry =>
  Math.max(0, ...((entry && entry.sets) || []).filter(s => s.done && countsForPR(s)).map(s => s.w || 0))

/** Did this entry set a record, and of which kind? `{ weight, e1rm }`. */
export function prsForEntry(S, entry) {
  const none = { weight: false, e1rm: null }
  if (!S || !entry || !entry.id) return none
  const mx = prBestOf(entry)
  const weight = mx > 0 && mx > bestWeightFor(S, entry.id)
  // A heavier estimate without a heavier top set is its own kind of progress — same weight for
  // more reps — so it is reported separately and never stacked on top of a load PR.
  return { weight, e1rm: weight ? null : (is1RMRecord(S, entry.id, entry) || null) }
}

/** Is set `i` the one that just set a new weight record? Drives the trophy on the row. */
export function isPRSet(S, entry, i) {
  if (!S || !entry) return false
  const sets = entry.sets || []
  const s = sets[i]
  if (!s || !s.done || !countsForPR(s)) return false
  const w = s.w || 0
  if (!(w > 0) || w <= bestWeightFor(S, entry.id)) return false
  // Only the first set to reach the new best wears the trophy; matching it later is not a
  // further record.
  return !sets.some((o, j) => j < i && o.done && countsForPR(o) && (o.w || 0) >= w)
}

export function effectiveRoutineId(S, iso) {
  const ov = (S.dayPlan || {})[iso]
  // A one-off override is about a date, not about a program, so it still wins over whichever
  // plan is active — moving this Tuesday's session should survive switching programs.
  if (ov === 'rest') return null
  if (ov && (S.routines || []).some(r => r.id === ov)) return ov
  const wd = new Date(iso + 'T12:00:00').getDay()
  // The active plan's week, falling back to the legacy global `week` for a state that has not
  // been migrated yet (a backup restored from an older build, mid-boot, a test fixture).
  return planWeek(S)[wd] || null
}
export function effectiveRoutine(S, iso) {
  const id = effectiveRoutineId(S, iso)
  return id ? S.routines.find(r => r.id === id) || null : null
}
export function buildSets(S, cfg) {
  const last = lastEntryFor(S, cfg.id)
  const n = Math.max(1, cfg.sets || 1)
  const mode = modeOf(cfg)
  const sets = []
  // Last time's set at the same position, falling back to its final set when the plan grew.
  const prevAt = i => (last ? (last.sets[i] || last.sets[last.sets.length - 1]) : null)

  if (mode === 'cardio') {
    for (let i = 0; i < n; i++) {
      const prev = prevAt(i)
      sets.push({ min: prev ? prev.min : (cfg.min || 20), speed: prev ? prev.speed : (cfg.speed || 8), done: false })
    }
    return sets
  }
  if (mode === 'time') {
    for (let i = 0; i < n; i++) {
      // Only carry a previous value over when it came from a timed set — switching an
      // exercise from reps to time must not seed the duration from a rep count.
      const prev = prevAt(i)
      const carried = prev && prev.sec > 0 ? prev : null
      sets.push({ sec: carried ? carried.sec : (cfg.sec || 45), w: carried ? (carried.w || 0) : (cfg.weight || 0), done: false })
    }
    return sets
  }
  // A planned scheme: one set per row, warm-ups marked as such so every counter downstream
  // already leaves them out. Last session's set at the same position carries over only when it
  // was the same kind of set; the "top weight" memory (exWeights) is one number and would flatten
  // a top set and its back-offs into one, so it is not consulted here.
  // What was logged is only a better start than the plan when it was logged against that same
  // row — after a flat session, or once a row is re-planned, the row itself is the start.
  const was = last && last.target && hasSetPlan(last.target) ? planRows(last.target) : []
  if (hasSetPlan(cfg)) return planRows(cfg).map((row, i) => {
    const prev = last && last.sets[i]
    const same = was[i] && was[i].setType === row.setType && was[i].reps === row.reps && was[i].repsMin === row.repsMin && was[i].weight === row.weight
    const carry = same && prev && prev.r > 0 && setTypeOf(prev) === row.setType ? prev : null
    const s = { w: carry ? carry.w : row.weight, r: carry ? carry.r : row.reps, done: false }
    if (row.setType === 'warmup') s.setType = 'warmup'
    return s
  })
  const conf = S.exWeights[cfg.id]
  for (let i = 0; i < n; i++) {
    const prev = prevAt(i)
    const usable = prev && prev.r > 0 ? prev : null
    const w = conf && conf.w > 0 ? conf.w : (usable ? usable.w : cfg.weight)
    sets.push({ w, r: usable ? usable.r : cfg.reps, done: false })
  }
  return sets
}
// Drop sets (Fase 3): `set.drops` is an optional list of { w, r } segments done straight after
// the set at a lower weight. Absent on every set written before, and ignored by older builds.
// The segments are real work, so they add to volume; they are not a performance at a load you
// chose, so records and progression read the set's own w/r only and never look in here.
export const dropsOf = s => (s && Array.isArray(s.drops) ? s.drops.filter(d => d && typeof d === 'object') : [])
export const setVolume = s => dropsOf(s).reduce((v, d) => v + (d.w || 0) * (d.r || 0), (s.w || 0) * (s.r || 0))
const dropsTail = s => dropsOf(s).map(d => ` ↓${fmtNum(d.w || 0)}×${d.r || 0}`).join('')

export function workoutVolume(w) {
  let v = 0
  // No special case for unilateral work: a per-side set logs its total, so both sides are
  // already in the rep count that arrives here.
  // Warm-ups and invalid sets are excluded: counting a ramp-up as training volume is how a
  // light day starts reading as a heavy one.
  w.entries.forEach(e => e.sets.forEach(s => { if (s.done && countsForVolume(s)) v += setVolume(s) }))
  return v
}
// Working sets actually performed — what the statistics mean by "sets". `setsDone` below
// stays a plain count of checked rows, because during a session the progress bar is counting
// the list on screen, warm-ups included.
export function effectiveSets(w) {
  let n = 0
  w.entries.forEach(e => e.sets.forEach(s => { if (s.done && countsForVolume(s)) n++ }))
  return n
}
export function setsDone(w) {
  let n = 0
  w.entries.forEach(e => e.sets.forEach(s => { if (s.done) n++ }))
  return n
}
export function setsDoneActive(A) {
  let n = 0
  if (A) A.entries.forEach(e => e.sets.forEach(s => { if (s.done) n++ }))
  return n
}
export const lastBW = S => (S.bodyweight.length ? S.bodyweight[S.bodyweight.length - 1] : null)

// Group consecutive items sharing a superset id (sg) into "units" of indices.
// items may be routine exercises ({sg}) or active-workout entries ({sg}).
export function supersetUnits(items) {
  const units = []
  items.forEach((e, i) => {
    const prev = items[i - 1]
    if (i > 0 && e.sg && prev && prev.sg && e.sg === prev.sg) units[units.length - 1].push(i)
    else units.push([i])
  })
  return units
}
export function unitOf(units, idx) { return units.find(u => u.includes(idx)) || [idx] }

/* ----------------------- supersets during a workout -----------------------
   These move entries and relabel `sg`; they never touch an entry's sets, so nothing already
   logged changes owner. The pointer `cur` follows the entry it pointed at. Both mutate `active`
   (call inside store.update) and return false when they refuse. */

const finished = e => e.sets.length > 0 && e.sets.every(s => s.done)
// One sg per run of entries: when a move leaves a group in two runs, the later run is relabelled.
function splitRuns(ex) {
  const seen = new Set()
  supersetUnits(ex).forEach(u => {
    const sg = ex[u[0]].sg
    if (!sg || u.length < 2) return
    if (seen.has(sg)) { const n = 'sg' + uid(); u.forEach(i => { ex[i].sg = n }) }
    seen.add(sg)
  })
}
const keepCur = (active, move) => {
  const at = active.entries[active.cur]
  move()
  cleanupSg(active.entries)
  splitRuns(active.entries)
  const i = active.entries.indexOf(at)
  active.cur = i >= 0 ? i : 0
}

/** Put the chosen entries back-to-back as one superset, where the first of them stands. */
export function regroupEntries(active, indices) {
  const es = active.entries
  const idx = [...new Set(indices)].filter(i => es[i]).sort((a, b) => a - b)
  // A finished exercise has nothing left to do back-to-back with anything.
  if (idx.length < 2 || idx.some(i => finished(es[i]))) return false
  keepCur(active, () => {
    const chosen = idx.map(i => es[i])
    const old = es[idx[0]].sg
    const sg = 'sg' + uid()
    chosen.forEach(e => { e.sg = sg })
    const rest = es.filter(e => !chosen.includes(e))
    // Right after whatever preceded the first one - or, when that one came out of a superset,
    // after what is left of it, so the old group is not cut in two.
    const before = rest.indexOf(es[idx[0] - 1])
    const tail = old ? rest.reduce((n, e, k) => (e.sg === old && k >= before ? k : n), before) : before
    const at = tail + 1
    active.entries = [...rest.slice(0, at), ...chosen, ...rest.slice(at)]
  })
  return true
}

/** Take one entry out of its superset; the others stay together. */
export function ungroupEntry(active, i) {
  const es = active.entries
  const e = es[i]
  if (!e || !e.sg) return false
  keepCur(active, () => {
    const unit = unitOf(supersetUnits(es), i)
    const last = unit[unit.length - 1]
    delete e.sg
    // Leaving from the middle would split the rest in two; it steps out after the group instead.
    if (i !== last) { es.splice(i, 1); es.splice(last, 0, e) }
  })
  return true
}

/**
 * Write the workout's order and supersets back onto its routine. Entries map to routine slots by
 * `slotKey` alone — never by exercise id, which repeats. Returns the entries that could not be
 * placed (added during the session, or whose slot is gone), so the caller can say so.
 */
export function saveStructure(routine, entries) {
  const ex = routine.ex || []
  const seen = new Set()
  const mapped = [], missing = []
  entries.forEach(e => {
    const slot = e.slotKey && !seen.has(e.slotKey) ? ex.find(x => x.key === e.slotKey) : null
    if (slot) { seen.add(e.slotKey); mapped.push({ e, slot }) }
    else if (!e.slotKey || !seen.has(e.slotKey)) missing.push(e)
  })
  const ids = {}
  mapped.forEach(m => {
    if (m.e.sg) m.slot.sg = ids[m.e.sg] ??= 'sg' + uid()
    else delete m.slot.sg
  })
  // The mapped slots in the workout's order. A slot the workout did not have follows the mapped
  // slot it used to follow - after that slot's whole superset, so no group is cut in two.
  const order = mapped.map(m => m.slot)
  const after = new Map(), lead = []
  let anchor = null
  ex.forEach(s => {
    if (order.includes(s)) anchor = s
    else if (anchor) after.set(anchor, [...(after.get(anchor) || []), s])
    else lead.push(s)
  })
  const out = [...lead]
  let carry = []
  order.forEach((s, i) => {
    out.push(s)
    carry = carry.concat(after.get(s) || [])
    const next = order[i + 1]
    if (!(s.sg && next && next.sg === s.sg)) { out.push(...carry); carry = [] }
  })
  out.push(...carry)
  ex.splice(0, ex.length, ...out)
  cleanupSg(ex)
  return { saved: mapped.length, missing }
}

export function streakWeeks(S) {
  if (!S.workouts.length) return 0
  const weeks = new Set(S.workouts.map(w => weekKey(w.d)))
  let streak = 0
  const cur = new Date()
  for (let i = 0; i < 520; i++) {
    const wk = weekKey(isoOf(cur))
    if (weeks.has(wk)) streak++
    else if (i > 0) break
    cur.setDate(cur.getDate() - 7)
  }
  return streak
}
