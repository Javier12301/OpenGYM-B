// Set classification (warm-up / working, completed / failed / invalid) and its ripple
// effects on volume, PRs and progression. See the frozen contract in the task spec.
import { describe, it, expect } from 'vitest'
import {
  repRange, setTypeOf, setResultOf, countsForVolume, countsForProgress, countsForPR,
  workoutVolume, setsDone, setsDoneActive, effectiveSets, bestWeightFor, buildSets
} from './history.js'
import { readSession } from './progression.js'
import { bestSetOf, is1RMRecord } from './onerm.js'
import { EXDB } from './exercises.js'

const LIFT = EXDB.find(e => e.bp !== 'cardio' && e.eq !== 'body weight').id

describe('repRange', () => {
  it('reads the legacy single-target shape', () => {
    expect(repRange({ reps: 10 })).toEqual({ min: 10, max: 10 })
  })
  it('reads the existing double-progression shape (reps = top, repsMin = bottom)', () => {
    expect(repRange({ reps: 12, repsMin: 8 })).toEqual({ min: 8, max: 12 })
  })
  it('reads the new explicit repsMin/repsMax shape', () => {
    expect(repRange({ repsMin: 8, repsMax: 12 })).toEqual({ min: 8, max: 12 })
  })
  it('never lets min exceed max', () => {
    expect(repRange({ repsMin: 20, repsMax: 12 })).toEqual({ min: 12, max: 12 })
  })
  it('falls back to zero when there is no rep target at all', () => {
    expect(repRange({ sets: 3 })).toEqual({ min: 0, max: 0 })
  })
  it('does not throw on missing config', () => {
    expect(repRange(null)).toEqual({ min: 0, max: 0 })
    expect(repRange(undefined)).toEqual({ min: 0, max: 0 })
  })
})

describe('setTypeOf / setResultOf defaults', () => {
  it('reads an absent or unknown setType as working', () => {
    expect(setTypeOf({})).toBe('working')
    expect(setTypeOf({ setType: 'nonsense' })).toBe('working')
    expect(setTypeOf({ setType: 'warmup' })).toBe('warmup')
  })
  it('reads an absent or unknown result as completed', () => {
    expect(setResultOf({})).toBe('completed')
    expect(setResultOf({ result: 'nonsense' })).toBe('completed')
    expect(setResultOf({ result: 'failed' })).toBe('failed')
    expect(setResultOf({ result: 'invalid' })).toBe('invalid')
  })
})

// The E11/E12/E13 matrix: warm-up, failed working, invalid — what each counts toward.
describe('countsForVolume / countsForProgress / countsForPR', () => {
  it('E11: a warm-up set counts for nothing', () => {
    const s = { setType: 'warmup', result: 'completed' }
    expect(countsForVolume(s)).toBe(false)
    expect(countsForProgress(s)).toBe(false)
    expect(countsForPR(s)).toBe(false)
  })
  it('E12: a failed working set still counts for volume and progress, but never a PR', () => {
    const s = { setType: 'working', result: 'failed' }
    expect(countsForVolume(s)).toBe(true)
    expect(countsForProgress(s)).toBe(true)
    expect(countsForPR(s)).toBe(false)
  })
  it('E13: an invalid working set counts for nothing', () => {
    const s = { setType: 'working', result: 'invalid' }
    expect(countsForVolume(s)).toBe(false)
    expect(countsForProgress(s)).toBe(false)
    expect(countsForPR(s)).toBe(false)
  })
  it('a completed working set counts for everything (the contraexample to E11/E12/E13)', () => {
    const s = { setType: 'working', result: 'completed' }
    expect(countsForVolume(s)).toBe(true)
    expect(countsForProgress(s)).toBe(true)
    expect(countsForPR(s)).toBe(true)
  })
})

describe('workoutVolume / effectiveSets — only counted sets contribute', () => {
  const w = {
    entries: [{
      id: LIFT,
      sets: [
        { w: 100, r: 10, done: true, setType: 'working', result: 'completed' },   // counts
        { w: 100, r: 10, done: true, setType: 'warmup' },                          // E11 excluded
        { w: 100, r: 10, done: true, setType: 'working', result: 'failed' },       // E12 counts (volume)
        { w: 100, r: 10, done: true, setType: 'working', result: 'invalid' },      // E13 excluded
        { w: 100, r: 10, done: false, setType: 'working', result: 'completed' }    // not done, excluded
      ]
    }]
  }
  it('workoutVolume sums weight×reps only for done sets that count for volume', () => {
    // two counted sets of 100×10 = 2000
    expect(workoutVolume(w)).toBe(2000)
  })
  it('effectiveSets counts only the done sets that count for volume', () => {
    expect(effectiveSets(w)).toBe(2)
  })
  it('setsDone stays a plain done-row counter, warm-ups and invalid sets included', () => {
    expect(setsDone(w)).toBe(4)
  })
  it('setsDoneActive stays a plain done-row counter too', () => {
    const A = { entries: w.entries }
    expect(setsDoneActive(A)).toBe(4)
  })
})

describe('bestWeightFor — only sets counting for PR set the best weight', () => {
  it('ignores a warm-up and a failed set, keeps a completed working set', () => {
    const S = {
      workouts: [{
        entries: [{
          id: LIFT,
          sets: [
            { w: 100, r: 5, done: true, setType: 'warmup' },                        // excluded
            { w: 90, r: 5, done: true, setType: 'working', result: 'failed' },       // excluded
            { w: 80, r: 5, done: true, setType: 'working', result: 'completed' }     // counted
          ]
        }]
      }]
    }
    expect(bestWeightFor(S, LIFT)).toBe(80)
  })
  it('still respects e.topW', () => {
    const S = { workouts: [{ entries: [{ id: LIFT, sets: [], topW: 120 }] }] }
    expect(bestWeightFor(S, LIFT)).toBe(120)
  })
})

describe('readSession — progress-counted sets only, failed is always a miss', () => {
  const T = { sets: 3, reps: 5 }
  it('drops a warm-up row before judging: does not make the session look short', () => {
    const entry = {
      id: LIFT, target: T,
      sets: [
        { w: 20, r: 8, done: true, setType: 'warmup' },
        { w: 60, r: 5, done: true },
        { w: 60, r: 5, done: true },
        { w: 60, r: 5, done: true }
      ]
    }
    expect(readSession(entry, T).ok).toBe(true)
  })
  it('drops a warm-up row before judging: does not make the session look complete on its own', () => {
    const entry = {
      id: LIFT, target: T,
      sets: [{ w: 20, r: 8, done: true, setType: 'warmup' }]
    }
    expect(readSession(entry, T).ok).toBe(false)
  })
  it('a failed set is a miss even when its logged reps meet the goal', () => {
    const entry = {
      id: LIFT, target: T,
      sets: [
        { w: 60, r: 5, done: true },
        { w: 60, r: 5, done: true },
        { w: 60, r: 5, done: true, result: 'failed' }
      ]
    }
    expect(readSession(entry, T).ok).toBe(false)
  })
  it('the contraexample: three completed working sets that all meet the goal are a hit', () => {
    const entry = {
      id: LIFT, target: T,
      sets: [
        { w: 60, r: 5, done: true },
        { w: 60, r: 5, done: true },
        { w: 60, r: 5, done: true }
      ]
    }
    expect(readSession(entry, T).ok).toBe(true)
  })
})

describe('onerm — only PR-counted sets can set a record', () => {
  it('bestSetOf ignores a warm-up and a failed set', () => {
    const entry = {
      sets: [
        { w: 100, r: 5, done: true, setType: 'warmup' },
        { w: 90, r: 5, done: true, result: 'failed' },
        { w: 60, r: 5, done: true }
      ]
    }
    const best = bestSetOf(entry)
    expect(best.w).toBe(60)
  })
  it('is1RMRecord never fires off a warm-up or failed set even if heavier', () => {
    const S = { workouts: [] }
    const entry = {
      sets: [
        { w: 200, r: 5, done: true, setType: 'warmup' },
        { w: 150, r: 5, done: true, result: 'failed' },
        { w: 60, r: 5, done: true }
      ]
    }
    const rec = is1RMRecord(S, LIFT, entry)
    expect(rec.w).toBe(60)
  })
})

// Every existing workout/set in the wild has no setType and no result: nothing here should
// change for that data.
describe('legacy round trip — no setType/result behaves exactly as before', () => {
  const w = {
    entries: [{
      id: LIFT,
      sets: [
        { w: 60, r: 10, done: true },
        { w: 60, r: 10, done: true },
        { w: 60, r: 10, done: false }
      ]
    }]
  }
  it('workoutVolume counts every done set', () => {
    expect(workoutVolume(w)).toBe(1200)
  })
  it('effectiveSets matches workoutVolume-contributing sets for legacy data', () => {
    expect(effectiveSets(w)).toBe(2)
  })
  it('setsDone counts every done row, same as effectiveSets for legacy data', () => {
    expect(setsDone(w)).toBe(2)
  })
  it('bestWeightFor picks up a legacy set', () => {
    const S = { workouts: [w] }
    expect(bestWeightFor(S, LIFT)).toBe(60)
  })
  it('readSession judges a legacy session the same as before', () => {
    const T = { sets: 3, reps: 10 }
    const entry = { id: LIFT, target: T, sets: w.entries[0].sets }
    expect(readSession(entry, T).ok).toBe(false) // third set never checked off
  })
  it('bestSetOf and is1RMRecord read a legacy set as a working, completed set', () => {
    const entry = { sets: [{ w: 60, r: 5, done: true }] }
    expect(bestSetOf(entry).w).toBe(60)
    const rec = is1RMRecord({ workouts: [] }, LIFT, entry)
    expect(rec.w).toBe(60)
  })
})

// Real path: build sets the way the app does (buildSets) and judge them the way the app does
// (readSession), instead of hand-writing set objects.
describe('real path: buildSets -> log -> readSession', () => {
  it('a session built and fully logged at the prescribed reps is a hit', () => {
    const S = { workouts: [], exWeights: {} }
    const cfg = { id: LIFT, sets: 3, reps: 10, weight: 60, mode: 'reps' }
    const built = buildSets(S, cfg)
    expect(built).toHaveLength(3)
    const logged = built.map(s => ({ ...s, done: true }))
    const entry = { id: LIFT, target: cfg, sets: logged }
    expect(readSession(entry, cfg).ok).toBe(true)
  })
  it('the same real-path session with one set short of goal is a miss', () => {
    const S = { workouts: [], exWeights: {} }
    const cfg = { id: LIFT, sets: 3, reps: 10, weight: 60, mode: 'reps' }
    const built = buildSets(S, cfg)
    const logged = built.map((s, i) => ({ ...s, r: i === 2 ? 5 : s.r, done: true }))
    const entry = { id: LIFT, target: cfg, sets: logged }
    expect(readSession(entry, cfg).ok).toBe(false)
  })
})
