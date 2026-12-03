// Fase 3c: actual reps against the target, and what to do after a short set.
import { describe, it, expect } from 'vitest'
import { repFloorAt, shortfall, missAdvice } from './history.js'
import { EXDB } from './exercises.js'

const LIFT = EXDB.find(e => e.eq === 'barbell').id
const entry = (sets, target = { sets: 3, reps: 10, repsMin: 8 }) => ({ id: LIFT, target, sets })

describe('repFloorAt', () => {
  it('the bottom of the range, or the single target', () => {
    expect(repFloorAt(entry([]), 0)).toBe(8)
    expect(repFloorAt(entry([], { sets: 3, reps: 5 }), 2)).toBe(5)
  })
  it('a planned row has its own floor; sets past the plan fall back to the exercise', () => {
    const target = { reps: 10, repsMin: 8, setPlan: [{ setType: 'warmup', reps: 12 }, { reps: 5 }, { reps: 12, repsMin: 10 }] }
    const sets = [{ setType: 'warmup' }, {}, {}, {}]
    expect(repFloorAt(entry(sets, target), 1)).toBe(5)
    expect(repFloorAt(entry(sets, target), 2)).toBe(10)
    expect(repFloorAt(entry(sets, target), 3)).toBe(8)
  })
  it('timed and cardio have no rep floor', () => {
    expect(repFloorAt(entry([], { mode: 'time', sec: 45 }), 0)).toBe(0)
  })
})

describe('shortfall', () => {
  it('working sets under the floor only', () => {
    const e = entry([{ w: 60, r: 6 }, { w: 60, r: 8 }, { w: 60, r: 3, setType: 'warmup' }, { w: 60 }])
    expect([0, 1, 2, 3].map(i => shortfall(e, i))).toEqual([2, 0, 0, 0])
  })
})

describe('missAdvice', () => {
  it('nothing to say when the set made its floor', () => {
    expect(missAdvice(entry([{ w: 60, r: 9 }]), 0, 'kg')).toBe(null)
  })
  it('one or two short: keep the weight', () => {
    expect(missAdvice(entry([{ w: 60, r: 7 }]), 0, 'kg')).toEqual({ miss: 1, kind: 'keep' })
    expect(missAdvice(entry([{ w: 60, r: 6 }]), 0, 'kg')).toEqual({ miss: 2, kind: 'keep' })
  })
  it('three or more short: the weight that set predicts for the floor, on a loadable step', () => {
    // 62.5 × 5 → e1RM 72.9 → for 8 reps 57.6 → 57.5
    expect(missAdvice(entry([{ w: 62.5, r: 5 }]), 0, 'kg')).toEqual({ miss: 3, kind: 'lower', w: 57.5 })
    // lb steps of 5: 135 × 4 → e1RM 153 → for 8: 120.8 → 120
    expect(missAdvice(entry([{ w: 135, r: 4 }]), 0, 'lb')).toEqual({ miss: 4, kind: 'lower', w: 120 })
  })
  it('always at least one step lighter', () => {
    const a = missAdvice(entry([{ w: 2.5, r: 0 }]), 0, 'kg')
    expect(a.kind).toBe('lower')
    expect(a.w).toBeLessThan(2.5)
  })
  it('no load to lower: just the note', () => {
    expect(missAdvice(entry([{ w: 0, r: 4 }]), 0, 'kg')).toEqual({ miss: 4, kind: 'note' })
  })
})

describe('review fixes', () => {
  it('plan floors follow working-set order, so a compacted session still lines up', () => {
    const target = { reps: 10, setPlan: [{ setType: 'warmup', reps: 12 }, { reps: 5 }, { reps: 12 }] }
    // warm-up skipped and the entry compacted to the checked set only
    expect(repFloorAt(entry([{ w: 100, r: 5, done: true }], target), 0)).toBe(5)
    expect(shortfall(entry([{ w: 100, r: 5, done: true }], target), 0)).toBe(0)
  })
  it('per-side sets run Epley on one side\'s reps', () => {
    // 30 × 10 total = 5 a side, against a 16 total floor = 8 a side: 35 e1RM → 27.6 → 27.5
    const e = { id: LIFT, target: { sets: 3, reps: 16, side: true }, sets: [{ w: 30, r: 10 }] }
    expect(missAdvice(e, 0, 'kg')).toEqual({ miss: 6, kind: 'lower', w: 27.5 })
  })
})
