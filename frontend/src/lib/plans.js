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
