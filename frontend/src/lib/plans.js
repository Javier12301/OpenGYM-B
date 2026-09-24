// Training plans (programs).
//
// A plan is a named weekly schedule: "Hipertrofia" trains Mon/Tue/Thu/Fri, "Musculación"
// Mon/Wed/Fri. Switching between them changes which routine each weekday resolves to and
// nothing else — no routine is deleted, no history is touched, and the plan you switched away
// from is still there with its own week intact.
//
// What moved and what did not:
//   · `week` (weekday -> routineId) moved INSIDE the plan. That is the thing a program is.
//   · `routines` stayed global. The same push day belongs to two programs more often than not,
//     and duplicating it would fork its history the moment one copy was edited.
//   · `dayPlan` (a specific date -> routine, or 'rest') stayed global. Moving one Tuesday's
//     session is a fact about that Tuesday, not about the program.
//
// `S.week` is deliberately never deleted. Older builds and every backup ever exported read it,
// and a migration that removes the field it migrated from cannot be rolled back.

import { uid } from './format.js'
import { t } from './i18n.js'

const list = S => (S && Array.isArray(S.plans) ? S.plans : [])

/**
 * Bring a state up to the plan model. Idempotent, non-destructive and never throws — it runs on
 * every load, including on states that have never seen it and on states that already have plans.
 */
export function migratePlans(S) {
  if (!S || typeof S !== 'object') return S
  // Every routine exercise gets a stable `key`, the identity of that slot in the routine. An
  // exercise can appear twice in one routine, so its id cannot say which of the two a workout
  // entry came from; the key can. Additive: nothing reads a missing key as anything but "new".
  // Derived from the routine and position rather than random, so a copy synced back by a build that
  // does not know about keys (and drops them) gets the same keys again.
  ;(Array.isArray(S.routines) ? S.routines : []).forEach(r => {
    const ex = r && Array.isArray(r.ex) ? r.ex : []
    const taken = new Set(ex.map(e => e && e.key).filter(Boolean))
    ex.forEach((e, i) => {
      if (!e || typeof e !== 'object' || e.key) return
      let k = 'k-' + r.id + '-' + i
      if (taken.has(k)) k = uid()
      taken.add(k)
      e.key = k
    })
  })
  if (list(S).length) {
    // Already migrated. Only repair a dangling pointer, which is cheaper than letting every
    // reader downstream cope with one.
    if (!S.plans.some(p => p && p.id === S.activePlanId)) S.activePlanId = S.plans[0].id
    return S
  }
  const plan = { id: uid(), name: t('My plan'), week: { ...(S.week || {}) } }
  S.plans = [plan]
  S.activePlanId = plan.id
  return S
}

/** The plan in force: the one pointed at, else the first, else none. */
export function activePlan(S) {
  const ps = list(S)
  if (!ps.length) return null
  return ps.find(p => p && p.id === S.activePlanId) || ps[0]
}

/** The weekly schedule to resolve against. Falls back to the legacy field pre-migration. */
export function planWeek(S) {
  const p = activePlan(S)
  if (p) return p.week || {}
  return (S && S.week) || {}
}

/** Make another plan the active one. Touches nothing else. */
export function switchPlan(S, planId) {
  if (!S) return S
  if (list(S).some(p => p && p.id === planId)) S.activePlanId = planId
  return S
}

/** A new, empty program. Empty rather than a copy: "same again" is not the usual reason. */
export function addPlan(S, name) {
  if (!S) return null
  const plan = { id: uid(), name: (name || '').trim() || t('New plan'), week: {} }
  S.plans = [...list(S), plan]
  return plan
}

/**
 * Remove a plan. Never the last one — a state with no plan has nowhere to resolve a weekday —
 * and never a routine or a workout, which belong to you rather than to the program that
 * happened to schedule them.
 */
export function removePlan(S, planId) {
  if (!S) return S
  const ps = list(S)
  if (ps.length <= 1 || !ps.some(p => p && p.id === planId)) return S
  S.plans = ps.filter(p => p.id !== planId)
  if (S.activePlanId === planId) S.activePlanId = S.plans[0].id
  return S
}

/**
 * The active plan's week as a MUTABLE object, for the handful of places that assign to it
 * (the weekday picker, the starter plan, deleting a routine, importing a shared schedule).
 *
 * Readers deliberately keep using `S.week`: it is mirrored from the active plan on every
 * persist by `syncLegacyWeek`, so the reminder scheduler, the sync payload, the printable plan
 * and the stats on the home screen did not have to learn about plans at all. Two ways to read
 * and one way to write is a smaller change than rewriting every reader — and `S.week` has to
 * keep being written regardless, because older builds and every exported backup read it.
 */
export function weekOf(S) {
  const p = activePlan(S)
  if (!p) return (S.week = S.week || {})
  return (p.week = p.week || {})
}

/** Mirror the active plan's week onto the legacy field. Called on every persist. */
export function syncLegacyWeek(S) {
  const p = activePlan(S)
  if (p) S.week = { ...(p.week || {}) }
  return S
}

/**
 * Schedule routines on a plan's week: `assign` maps routineId -> weekdays, and each listed
 * routine ends up on exactly those days (a day it held and is no longer given is cleared).
 * Days of routines not listed keep what they had. Used by imports and by collections, so
 * "add these routines to a plan" means one thing everywhere.
 */
export function scheduleRoutines(S, planId, assign) {
  const p = list(S).find(x => x && x.id === planId)
  const wk = p ? (p.week = p.week || {}) : weekOf(S)
  Object.keys(assign || {}).forEach(id => Object.keys(wk).forEach(d => { if (wk[d] === id) delete wk[d] }))
  Object.entries(assign || {}).forEach(([id, days]) => (days || []).forEach(d => { wk[d] = id }))
  return S
}

/* ------------------------------ collections ------------------------------ */
// A collection is a folder name on the routine (`routine.group`), not a record of its own:
// nothing can dangle, sync and plan files carry it for free, and emptying a folder is just
// clearing the field. Collections organise the library; plans still own the calendar.
// ponytail: one folder per routine; tags if a routine ever needs to live in two.

const fold = s => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** Distinct collection names, sorted. */
export const collectionsOf = routines =>
  [...new Set((routines || []).map(r => (r.group || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b))

/**
 * Routines grouped by collection, filtered by a search. Every word of the query must appear in
 * the routine name, its collection or one of its exercise names (`nameOf(id)`). Named groups
 * come first, alphabetically; routines without a collection come last under the name ''.
 */
export function groupRoutines(routines, query = '', nameOf = () => '') {
  const words = fold(query).split(/\s+/).filter(Boolean)
  const hit = r => !words.length || (h => words.every(w => h.includes(w)))(
    fold([r.name, r.group, ...(r.ex || []).map(e => (e.id ? nameOf(e.id) : ''))].join(' ')))
  const groups = new Map()
  ;(routines || []).filter(hit).forEach(r => {
    const g = (r.group || '').trim()
    if (!groups.has(g)) groups.set(g, [])
    groups.get(g).push(r)
  })
  return [...groups].map(([name, rs]) => ({ name, routines: rs }))
    .sort((a, b) => (!a.name - !b.name) || a.name.localeCompare(b.name))
}
