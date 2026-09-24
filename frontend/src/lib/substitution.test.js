// Substitution attribution (E14/E15) and the PR-attribution helpers built on top of it.
// See the frozen contract in the task spec.
import { describe, it, expect } from 'vitest'
import { bestWeightFor, lastEntryFor, buildSets, prsForEntry, isPRSet } from './history.js'
import { sessionsFor } from './progression.js'
import { EXDB } from './exercises.js'

// Two distinct, real loaded (non-cardio, non-bodyweight) catalogue ids — one stands in for the
// planned exercise (a cable movement), the other for what was actually performed (dumbbells).
const LOADED = EXDB.filter(e => e.bp !== 'cardio' && e.eq !== 'body weight')
const PLANNED = LOADED[0].id
const PERFORMED = LOADED[1].id

describe('substitution attribution — E14/E15: weight logged on a substitute stays off the planned exercise', () => {
  // One workout where the routine asked for PLANNED but the set was actually done as
  // PERFORMED — exactly the shape doFinishWorkout persists for a substituted entry.
  const S = {
    workouts: [{
      d: '2026-01-01',
      entries: [{
        id: PERFORMED, plannedId: PLANNED, substituted: true, target: { id: PLANNED },
        sets: [{ w: 80, r: 8, done: true }]
      }]
    }],
    exWeights: {}
  }
  const cfg = { id: PERFORMED, sets: 1, reps: 8, weight: 80 }

  it('bestWeightFor sees the weight on the performed exercise', () => {
    expect(bestWeightFor(S, PERFORMED)).toBe(80)
  })
  it('lastEntryFor returns the entry for the performed exercise', () => {
    const last = lastEntryFor(S, PERFORMED)
    expect(last).not.toBeNull()
    expect(last.sets[0].w).toBe(80)
  })
  it('sessionsFor includes the session for the performed exercise', () => {
    expect(sessionsFor(S, PERFORMED, cfg)).toHaveLength(1)
  })

  it('bestWeightFor sees nothing on the planned exercise', () => {
    expect(bestWeightFor(S, PLANNED)).toBe(0)
  })
  it('lastEntryFor is null for the planned exercise', () => {
    expect(lastEntryFor(S, PLANNED)).toBeNull()
  })
  it('sessionsFor is empty for the planned exercise', () => {
    expect(sessionsFor(S, PLANNED, { id: PLANNED, sets: 1, reps: 8, weight: 80 })).toHaveLength(0)
  })
})

describe('prsForEntry', () => {
  it('null-safe: null entry returns no PR', () => {
    expect(prsForEntry({ workouts: [] }, null)).toEqual({ weight: false, e1rm: null })
  })
  it('null-safe: entry with no sets returns no PR', () => {
    expect(prsForEntry({ workouts: [] }, { id: PERFORMED, sets: [] })).toEqual({ weight: false, e1rm: null })
  })
  it('null-safe: S with no workouts at all does not throw', () => {
    const entry = { id: PERFORMED, sets: [{ w: 100, r: 5, done: true }] }
    expect(() => prsForEntry({}, entry)).not.toThrow()
  })

  it('the first ever session for an exercise counts as a weight PR', () => {
    const S = { workouts: [] }
    const entry = { id: PERFORMED, sets: [{ w: 100, r: 5, done: true }] }
    expect(prsForEntry(S, entry)).toEqual({ weight: true, e1rm: null })
  })

  it('a heavier top set than history beats the record: weight true, e1rm not double-counted', () => {
    const S = { workouts: [{ entries: [{ id: PERFORMED, sets: [{ w: 60, r: 5, done: true }] }] }] }
    const entry = { id: PERFORMED, sets: [{ w: 80, r: 5, done: true }] }
    const res = prsForEntry(S, entry)
    expect(res.weight).toBe(true)
    expect(res.e1rm).toBeNull()
  })

  it('no weight PR but a heavier estimate reports e1rm, not weight (same weight, more reps)', () => {
    const S = { workouts: [{ entries: [{ id: PERFORMED, sets: [{ w: 60, r: 5, done: true }] }] }] }
    const entry = { id: PERFORMED, sets: [{ w: 60, r: 10, done: true }] }
    const res = prsForEntry(S, entry)
    expect(res.weight).toBe(false)
    expect(res.e1rm).not.toBeNull()
    expect(res.e1rm.w).toBe(60)
  })

  it('E18 / no double-count: neither weight nor a worse-than-history estimate fire', () => {
    const S = { workouts: [{ entries: [{ id: PERFORMED, sets: [{ w: 100, r: 5, done: true }] }] }] }
    const entry = { id: PERFORMED, sets: [{ w: 50, r: 5, done: true }] }
    expect(prsForEntry(S, entry)).toEqual({ weight: false, e1rm: null })
  })

  it('a warm-up heavier than the record sets no PR', () => {
    const S = { workouts: [{ entries: [{ id: PERFORMED, sets: [{ w: 60, r: 5, done: true }] }] }] }
    const entry = { id: PERFORMED, sets: [{ w: 200, r: 5, done: true, setType: 'warmup' }] }
    expect(prsForEntry(S, entry)).toEqual({ weight: false, e1rm: null })
  })

  it('a failed set at record weight sets no PR', () => {
    const S = { workouts: [{ entries: [{ id: PERFORMED, sets: [{ w: 60, r: 5, done: true }] }] }] }
    const entry = { id: PERFORMED, sets: [{ w: 200, r: 5, done: true, result: 'failed' }] }
    expect(prsForEntry(S, entry)).toEqual({ weight: false, e1rm: null })
  })

  it('an invalid set sets no PR', () => {
    const S = { workouts: [{ entries: [{ id: PERFORMED, sets: [{ w: 60, r: 5, done: true }] }] }] }
    const entry = { id: PERFORMED, sets: [{ w: 200, r: 5, done: true, result: 'invalid' }] }
    expect(prsForEntry(S, entry)).toEqual({ weight: false, e1rm: null })
  })

  it('the contraexample: a completed working set at that same weight does set a PR', () => {
    const S = { workouts: [{ entries: [{ id: PERFORMED, sets: [{ w: 60, r: 5, done: true }] }] }] }
    const entry = { id: PERFORMED, sets: [{ w: 200, r: 5, done: true }] }
    expect(prsForEntry(S, entry).weight).toBe(true)
  })

  it('a legacy entry (no setType/result anywhere) behaves exactly as today: a heavier top set is a PR', () => {
    const S = { workouts: [{ entries: [{ id: PERFORMED, sets: [{ w: 60, r: 5, done: true }] }] }] }
    const entry = { id: PERFORMED, sets: [{ w: 70, r: 5, done: true }] }
    expect(prsForEntry(S, entry)).toEqual({ weight: true, e1rm: null })
  })

  it('E14/E15: a substituted entry attributes its PR to the exercise actually performed', () => {
    const S = { workouts: [{ entries: [{ id: PERFORMED, sets: [{ w: 60, r: 5, done: true }] }] }] }
    const entry = { id: PERFORMED, plannedId: PLANNED, substituted: true, sets: [{ w: 80, r: 5, done: true }] }
    expect(prsForEntry(S, entry).weight).toBe(true)
    // and the planned exercise's history must remain untouched by it
    expect(bestWeightFor(S, PLANNED)).toBe(0)
  })

  it('real path: a session built via buildSets and logged heavier than history sets a weight PR', () => {
    const S = { workouts: [{ entries: [{ id: PERFORMED, sets: [{ w: 60, r: 5, done: true }] }] }] }
    // exWeights makes buildSets seed the next session heavier than the logged history.
    S.exWeights = { [PERFORMED]: { w: 90 } }
    const cfg = { id: PERFORMED, sets: 1, reps: 5, weight: 60 }
    const built = buildSets(S, cfg)
    expect(built[0].w).toBe(90)
    const entry = { id: PERFORMED, target: cfg, sets: built.map(s => ({ ...s, done: true })) }
    expect(prsForEntry(S, entry)).toEqual({ weight: true, e1rm: null })
  })
})

describe('isPRSet', () => {
  it('null-safe: null entry, missing sets and out-of-range indices return false without throwing', () => {
    const S = { workouts: [] }
    expect(isPRSet(S, null, 0)).toBe(false)
    expect(isPRSet(S, { id: PERFORMED }, 0)).toBe(false)
    expect(isPRSet(S, { id: PERFORMED, sets: [{ w: 60, r: 5, done: true }] }, -1)).toBe(false)
    expect(isPRSet(S, { id: PERFORMED, sets: [{ w: 60, r: 5, done: true }] }, 5)).toBe(false)
  })

  it('flags each set that raises the running record, in order, against an empty history', () => {
    const S = { workouts: [] }
    const entry = {
      id: PERFORMED,
      sets: [
        { w: 60, r: 5, done: true }, // first done PR-eligible set, base 0 -> PR
        { w: 70, r: 5, done: true }, // beats every prior set (60) -> PR
        { w: 65, r: 5, done: true }  // below the running max (70) -> not a PR
      ]
    }
    expect(isPRSet(S, entry, 0)).toBe(true)
    expect(isPRSet(S, entry, 1)).toBe(true)
    expect(isPRSet(S, entry, 2)).toBe(false)
  })

  it('only the set that clears history-plus-prior-sets is flagged, not an earlier lighter one', () => {
    const S = { workouts: [{ entries: [{ id: PERFORMED, sets: [{ w: 65, r: 5, done: true }] }] }] }
    const entry = {
      id: PERFORMED,
      sets: [
        { w: 60, r: 5, done: true }, // does not beat history (65) -> not a PR
        { w: 70, r: 5, done: true }  // beats history and the prior set -> PR
      ]
    }
    expect(isPRSet(S, entry, 0)).toBe(false)
    expect(isPRSet(S, entry, 1)).toBe(true)
  })

  it('a warm-up, a failed set and an invalid set are never PR sets even if heaviest', () => {
    const S = { workouts: [] }
    const entry = {
      id: PERFORMED,
      sets: [
        { w: 200, r: 5, done: true, setType: 'warmup' },
        { w: 200, r: 5, done: true, result: 'failed' },
        { w: 200, r: 5, done: true, result: 'invalid' },
        { w: 60, r: 5, done: true } // the only PR-eligible set
      ]
    }
    expect(isPRSet(S, entry, 0)).toBe(false)
    expect(isPRSet(S, entry, 1)).toBe(false)
    expect(isPRSet(S, entry, 2)).toBe(false)
    expect(isPRSet(S, entry, 3)).toBe(true)
  })

  it('a not-done set is never a PR set, even at record weight', () => {
    const S = { workouts: [] }
    const entry = { id: PERFORMED, sets: [{ w: 200, r: 5, done: false }] }
    expect(isPRSet(S, entry, 0)).toBe(false)
  })

  it('E14/E15: a PR set on a substituted entry is judged against the performed exercise, not the planned one', () => {
    // The planned exercise has a heavy history; the performed one has none. If isPRSet ever
    // looked up plannedId instead of id, this heavy set would wrongly fail to be a PR.
    const S = { workouts: [{ entries: [{ id: PLANNED, sets: [{ w: 500, r: 5, done: true }] }] }] }
    const entry = { id: PERFORMED, plannedId: PLANNED, substituted: true, sets: [{ w: 80, r: 5, done: true }] }
    expect(isPRSet(S, entry, 0)).toBe(true)
  })
})
