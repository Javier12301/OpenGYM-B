import { describe, expect, it } from 'vitest'
import * as history from './history.js'
import { applyPrescription, nextPrescription, readSession } from './progression.js'
import { buildPlanBundle } from './plan-share.js'
import { commitDraft, draftFromImport } from './draft.js'
import { EXDB } from './exercises.js'

const ID = EXDB.find(e => e.bp !== 'cardio' && e.eq !== 'body weight' && !['upper legs', 'lower legs', 'back', 'hips', 'glutes'].includes(e.bp)).id
const NAME = 'dumbbell incline bench press'
const state = () => ({ unit: 'kg', workouts: [], exWeights: {}, routines: [] })
const cfg = {
  id: ID, mode: 'reps', sets: 5, reps: 8, repsMin: 6, weight: 70, prog: 'linear',
  setPlan: [
    { setType: 'warmup', reps: 12, weight: 20 },
    { setType: 'warmup', reps: 8, weight: 40 },
    {},
    { reps: 12, weight: 60 },
    { reps: 12, weight: 60 }
  ]
}
const plannedSets = [
  { w: 20, r: 12, done: false, setType: 'warmup' },
  { w: 40, r: 8, done: false, setType: 'warmup' },
  { w: 70, r: 8, done: false },
  { w: 60, r: 12, done: false },
  { w: 60, r: 12, done: false }
]

describe('effective set-plan rows', () => {
  it('uses row overrides, paired rep fallbacks, and leaves base fields untouched', () => {
    const input = { ...cfg, setPlan: [...cfg.setPlan, { reps: 10, repsMin: 10 }] }
    const before = structuredClone(input)
    expect(history.planRows(input)).toEqual([
      { setType: 'warmup', reps: 12, weight: 20 },
      { setType: 'warmup', reps: 8, weight: 40 },
      { setType: 'working', reps: 8, repsMin: 6, weight: 70 },
      { setType: 'working', reps: 12, weight: 60 },
      { setType: 'working', reps: 12, weight: 60 },
      { setType: 'working', reps: 10, weight: 70 }
    ])
    expect(input).toEqual(before)
  })

  it('uses legacy working rows for absent, empty, or non-reps plans', () => {
    const base = { id: ID, mode: 'reps', sets: 2, reps: 10, repsMin: 8, weight: 50 }
    const rows = [{ setType: 'working', reps: 10, repsMin: 8, weight: 50 }, { setType: 'working', reps: 10, repsMin: 8, weight: 50 }]
    expect(history.planRows(base)).toEqual(rows)
    expect(history.planRows({ ...base, setPlan: [] })).toEqual(rows)
    expect(history.planRows({ ...base, mode: 'time', setPlan: cfg.setPlan })).toEqual(rows)
    expect(history.planRows({ ...base, sets: 0 })).toEqual([rows[0]])
  })
})

describe('buildSets and prescription', () => {
  it('builds one typed set per row, ignoring exWeights', () => {
    const S = state()
    S.exWeights[ID] = { w: 100 }
    expect(history.buildSets(S, cfg)).toEqual(plannedSets)
  })

  it('carries only a same-index, same-type completed rep set', () => {
    const S = state()
    S.workouts = [{ d: '2026-01-01', entries: [{ id: ID, target: cfg, sets: [
      { w: 25, r: 13, done: true, setType: 'warmup' },
      { w: 45, r: 0, done: true, setType: 'warmup' },
      { w: 72, r: 9, done: true, setType: 'warmup' },
      { w: 62, r: 13, done: true },
      { w: 63, r: 13, done: true }
    ] }] }]
    S.exWeights[ID] = { w: 100 }
    expect(history.buildSets(S, cfg)).toEqual([
      { w: 25, r: 13, done: false, setType: 'warmup' },
      plannedSets[1], plannedSets[2],
      { w: 62, r: 13, done: false }, { w: 63, r: 13, done: false }
    ])
  })

  it('keeps the legacy buildSets preference for exWeights over history', () => {
    const S = state()
    S.exWeights[ID] = { w: 75 }
    S.workouts = [{ d: '2026-01-01', entries: [{ id: ID, sets: [{ w: 60, r: 10, done: true }] }] }]
    expect(history.buildSets(S, { id: ID, sets: 2, reps: 8, weight: 50 })).toEqual([
      { w: 75, r: 10, done: false }, { w: 75, r: 10, done: false }
    ])
  })

  it('offsets working loads, preserves warm-ups and done sets, and ignores rep/count suggestions', () => {
    const sets = [{ ...plannedSets[0], done: true }, plannedSets[1], plannedSets[2], plannedSets[3], { ...plannedSets[4], done: true }]
    expect(applyPrescription(sets, { kind: 'up', weight: 72.5, reps: 5, sets: 7 }, cfg)).toEqual([
      sets[0], sets[1],
      { w: 72.5, r: 8, done: false }, { w: 62.5, r: 12, done: false }, sets[4]
    ])
    expect(applyPrescription([{ w: 5, r: 8, done: false }, { w: 15, r: 8, done: false }], { kind: 'up', weight: 2.5 }, cfg)[0].w).toBe(0)
  })

  it('keeps legacy prescription reps and set growth when no plan is passed', () => {
    const sets = [{ w: 0, r: 10, done: false }, { w: 0, r: 10, done: false }]
    expect(applyPrescription(sets, { kind: 'up', weight: 0, reps: 11, sets: 3 })).toEqual([
      { w: 0, r: 11, done: false }, { w: 0, r: 11, done: false }, { w: 0, r: 11, done: false }
    ])
  })
})

describe('finished planned sessions', () => {
  const finished = (backoffReps = 12) => {
    const S = state()
    S.workouts = [{ d: '2026-01-01', entries: [{ id: ID, target: structuredClone(cfg), sets: plannedSets.map((s, i) => ({ ...s, r: i === 4 ? backoffReps : s.r, done: true })) }] }]
    return S
  }

  it('advances top and back-offs together after all working rows hit their own targets', () => {
    const S = finished()
    expect(readSession(S.workouts[0].entries[0], cfg).ok).toBe(true)
    const p = nextPrescription(S, cfg, { prog: 'linear' })
    expect(p).toMatchObject({ kind: 'up', weight: 72.5 })
    expect(applyPrescription(history.buildSets(S, cfg), p, cfg)).toEqual([
      plannedSets[0], plannedSets[1],
      { w: 72.5, r: 8, done: false },
      { w: 62.5, r: 12, done: false }, { w: 62.5, r: 12, done: false }
    ])
  })

  it('does not advance when a back-off is short or a working set is missing', () => {
    const S = finished(11)
    expect(readSession(S.workouts[0].entries[0], cfg).ok).toBe(false)
    expect(nextPrescription(S, cfg, { prog: 'linear' }).kind).not.toBe('up')
    S.workouts[0].entries[0].sets.pop()
    expect(readSession(S.workouts[0].entries[0], cfg).ok).toBe(false)
  })

  it('excludes warm-ups from volume, progress and PR eligibility', () => {
    const S = finished()
    const workout = S.workouts[0]
    expect(history.workoutVolume(workout)).toBe(70 * 8 + 60 * 12 * 2)
    expect(history.countsForProgress(workout.entries[0].sets[0])).toBe(false)
    expect(history.countsForPR(workout.entries[0].sets[0])).toBe(false)
    expect(history.countsForPR(workout.entries[0].sets[2])).toBe(true)
  })
})

describe('display and import', () => {
  it('summarizes planned warm-ups and working loads without changing the legacy line', () => {
    const line = history.exLine(cfg, 'kg')
    for (const part of ['2W', '3 ×', '60', '70']) expect(line).toContain(part)
    expect(history.exLine({ id: ID, sets: 3, reps: 10, weight: 60 }, 'kg')).toBe('3 × 10 · 60 kg')
  })

  it('round-trips setPlan through sharing, draft review and commit', () => {
    const S = state()
    S.routines = [{ id: 'r1', name: 'Strength', ex: [cfg] }]
    const bundle = buildPlanBundle(S, 'Shared')
    expect(bundle.routines[0].ex[0].setPlan).toEqual(cfg.setPlan)
    const draft = draftFromImport(bundle)
    expect(draft.routines[0].ex[0].setPlan).toEqual(cfg.setPlan)
    commitDraft(S, draft, { kind: 'library' })
    expect(S.routines.at(-1).ex[0].setPlan).toEqual(cfg.setPlan)
  })

  it('imports AI array sets with both warm-up spellings and first-working-row base values', () => {
    const raw = { opengym_routine: 1, unit: 'kg', routines: [{ name: 'Strength', exercises: [{
      name: NAME,
      sets: [
        { warmup: true, reps: 12, weight: 20 },
        { setType: 'warmup', reps: 8, weight: 40 },
        { repsMin: 6, repsMax: 8, weight: 70 },
        { reps: 12, weight: 60 }, { reps: 12, weight: 60 }
      ]
    }] }] }
    expect(draftFromImport(raw).routines[0].ex[0]).toMatchObject({
      sets: 5, reps: 8, weight: 70,
      setPlan: [
        { setType: 'warmup', reps: 12, weight: 20 },
        { setType: 'warmup', reps: 8, weight: 40 },
        { reps: 8, repsMin: 6, weight: 70 },
        { reps: 12, weight: 60 }, { reps: 12, weight: 60 }
      ]
    })
  })

  it('uses explicit top-level base values and converts row weights from lb', () => {
    const raw = { opengym_routine: 1, unit: 'lb', routines: [{ name: 'Strength', exercises: [{
      name: NAME, repsMax: 10, repsMin: 7, weight: 44.092, sets: [
        { warmup: true, reps: 12, weight: 22.046 },
        { repsMin: 6, repsMax: 8, weight: 66.139 }
      ]
    }] }] }
    const ex = draftFromImport(raw, 'kg').routines[0].ex[0]
    expect(ex).toMatchObject({ sets: 2, reps: 10, repsMin: 7, weight: 20 })
    expect(ex.setPlan).toEqual([
      { setType: 'warmup', reps: 12, weight: 10 },
      { reps: 8, repsMin: 6, weight: 30 }
    ])
  })

  it('keeps numeric AI sets as a legacy config without setPlan', () => {
    const raw = { opengym_routine: 1, unit: 'kg', routines: [{ name: 'Strength', exercises: [{ name: NAME, sets: 3, repsMin: 8, repsMax: 12, weight: 25 }] }] }
    const ex = draftFromImport(raw).routines[0].ex[0]
    expect(ex).toMatchObject({ sets: 3, mode: 'reps', reps: 12, repsMin: 8, weight: 25 })
    expect(ex).not.toHaveProperty('setPlan')
  })
})

describe('review fixes (F3-F4)', () => {
  const done = (sets) => sets.map(s => ({ ...s, done: true }))
  it('a flat session does not flatten a newly planned top set and back-offs', () => {
    const S = state()
    S.workouts = [{ d: '2026-01-01', entries: [{ id: ID, target: { id: ID, mode: 'reps', sets: 3, reps: 8, weight: 60 }, sets: done([{ w: 60, r: 8 }, { w: 60, r: 8 }, { w: 60, r: 8 }]) }] }]
    const plan = { ...cfg, setPlan: [{ setType: 'warmup', reps: 12, weight: 20 }, { reps: 6, weight: 70 }, { reps: 12, weight: 60 }] }
    expect(history.buildSets(S, plan).map(s => s.w)).toEqual([20, 70, 60])
  })
  it('a row with only repsMin keeps the base top', () => {
    expect(history.planRows({ id: ID, mode: 'reps', reps: 12, repsMin: 8, weight: 50, setPlan: [{ repsMin: 6 }] }))
      .toEqual([{ setType: 'working', reps: 12, repsMin: 6, weight: 50 }])
  })
  it('bodyweight per-set plans apply the rep step to every working set', () => {
    const bw = { id: ID, mode: 'reps', sets: 2, reps: 10, weight: 0, setPlan: [{ reps: 10 }, { reps: 8 }] }
    const S = state()
    S.workouts = [{ d: '2026-01-01', entries: [{ id: ID, target: bw, sets: done([{ w: 0, r: 10 }, { w: 0, r: 8 }]) }] }]
    const p = nextPrescription(S, bw, { prog: 'linear' })
    expect(p.kind).toBe('up')
    expect(applyPrescription(history.buildSets(S, bw), p, bw).map(s => s.r)).toEqual([11, 9])
  })
  it('greyskull judges the double jump against the final working row', () => {
    const g = { id: ID, mode: 'reps', sets: 2, reps: 8, weight: 70, prog: 'greyskull', setPlan: [{ reps: 8 }, { reps: 12 }] }
    const S = state()
    S.workouts = [{ d: '2026-01-01', entries: [{ id: ID, target: g, sets: done([{ w: 70, r: 8 }, { w: 70, r: 16 }]) }] }]
    expect(readSession(S.workouts[0].entries[0]).goal).toBe(12)
  })
  it('plan files carry their unit and loads convert on import', () => {
    const S = { ...state(), routines: [{ id: 'r1', name: 'A', ex: [{ ...cfg }] }] }
    const bundle = buildPlanBundle(S, 'P')
    expect(bundle.unit).toBe('kg')
    const e = draftFromImport(bundle, 'lb').routines[0].ex[0]
    expect(e.weight).toBeCloseTo(154.3, 1)
    expect(e.setPlan[0].weight).toBeCloseTo(44.1, 1)
    const legacy = { ...bundle }; delete legacy.unit
    expect(draftFromImport(legacy, 'lb').routines[0].ex[0].weight).toBe(70)
  })
})
