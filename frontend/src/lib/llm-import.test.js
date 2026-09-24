import { describe, expect, it } from 'vitest'
import { applyResolutions, buildPlanBundle, parseAnyPlan, parseRoutineImport } from './plan-share.js'
import { LLM_CATALOG } from './llm-catalog.js'

const catalogName = (name) => LLM_CATALOG.find((exercise) => exercise.n === name).n
const bench = catalogName('dumbbell incline bench press')
const routine = (exercises, extra = {}) => ({ name: 'Monday - Chest', days: [1], exercises, ...extra })
const blob = (routines, extra = {}) => ({ opengym_routine: 1, unit: 'kg', routines, ...extra })
const reps = (extra = {}) => ({ name: bench, sets: 4, repsMin: 8, repsMax: 12, weight: 25, ...extra })

describe('parseRoutineImport', () => {
  it('parses a JSON routine blob into the import bundle shape', () => {
    const result = parseRoutineImport(JSON.stringify(blob([routine([reps()])], { name: 'Chest day' })))

    expect(result).toMatchObject({ name: 'Chest day', unit: 'kg', routineCount: 1, exerciseCount: 1, scheduledDays: 1, customEx: [], dropped: 0 })
    expect(result.routines[0]).toMatchObject({ id: 'llm0', name: 'Monday - Chest', ex: [{ sets: 4, mode: 'reps', reps: 12, repsMin: 8, weight: 25 }] })
    expect(result.week).toEqual({ 1: 'llm0' })
  })

  it('uses repsMax as the top of a rep range', () => {
    expect(parseRoutineImport(blob([routine([reps()])])).routines[0].ex[0]).toMatchObject({ reps: 12, repsMin: 8 })
  })

  it('omits repsMin when no lower bound is supplied', () => {
    const exercise = parseRoutineImport(blob([routine([reps({ repsMin: undefined })])])).routines[0].ex[0]
    expect(exercise.reps).toBe(12)
    expect(exercise).not.toHaveProperty('repsMin')
  })

  it('omits repsMin when it equals the top of the range', () => {
    const exercise = parseRoutineImport(blob([routine([reps({ repsMin: 12 })])])).routines[0].ex[0]
    expect(exercise).not.toHaveProperty('repsMin')
  })

  it('maps timed exercises to time mode and seconds', () => {
    const exercise = parseRoutineImport(blob([routine([{ name: bench, mode: 'time', sets: 3, seconds: 120 }])])).routines[0].ex[0]
    expect(exercise).toMatchObject({ sets: 3, mode: 'time', sec: 120, weight: 0 })
  })

  it('maps cardio exercises to minutes and speed', () => {
    const exercise = parseRoutineImport(blob([routine([{ name: bench, mode: 'cardio', minutes: 20, speed: 8 }])])).routines[0].ex[0]
    expect(exercise).toEqual({ id: exercise.id, sets: 3, min: 20, speed: 8 })
  })

  it('converts lb weights to kg', () => {
    const result = parseRoutineImport(blob([routine([reps({ weight: 22.046 })])], { unit: 'lb' }), 'kg')
    expect(result.routines[0].ex[0].weight).toBe(10)
  })

  it('converts kg weights to lb', () => {
    const result = parseRoutineImport(blob([routine([reps({ weight: 10 })])]), 'lb')
    expect(result.routines[0].ex[0].weight).toBe(22)
  })

  it('places unresolvable exercises in unresolved rather than the routine', () => {
    const result = parseRoutineImport(blob([routine([{ name: 'Machine Chest XYZ', sets: 3 }])]))
    expect(result.routines[0].ex).toEqual([])
    expect(result.unresolved).toEqual([{ name: 'Machine Chest XYZ', routine: 0, index: 0, raw: { name: 'Machine Chest XYZ', sets: 3 } }])
  })

  it('maps valid weekdays and ignores invalid day values', () => {
    const result = parseRoutineImport(blob([routine([reps()], { days: [0, 1, 6, -1, 7, 1.5, 'no'] })]))
    expect(result.week).toEqual({ 0: 'llm0', 1: 'llm0', 6: 'llm0' })
    expect(result.scheduledDays).toBe(3)
  })

  it('accepts a routine with no exercises', () => {
    const result = parseRoutineImport(blob([{ name: 'Empty routine' }]))
    expect(result.routines[0].ex).toEqual([])
  })

  it('ignores an exercise with no name', () => {
    expect(parseRoutineImport(blob([routine([{ sets: 3 }])])).routines[0].ex).toEqual([])
  })

  it('ignores an exercise whose name is only whitespace', () => {
    const result = parseRoutineImport(blob([routine([{ name: '   ', sets: 3 }])]))
    expect(result).toMatchObject({ exerciseCount: 0, unresolved: [] })
  })

  it.each([0, -3, 'abc'])('defaults invalid sets (%p) to a positive value', (sets) => {
    const exercise = parseRoutineImport(blob([routine([reps({ sets })])])).routines[0].ex[0]
    expect(exercise.sets).toBe(3)
  })

  it('treats an unknown mode as reps', () => {
    const exercise = parseRoutineImport(blob([routine([reps({ mode: 'strength-ish' })])])).routines[0].ex[0]
    expect(exercise).toMatchObject({ mode: 'reps', reps: 12 })
  })

  it('ignores null routines without throwing', () => {
    const result = parseRoutineImport(blob([null, routine([reps()])]))
    expect(result).toMatchObject({ routineCount: 1, exerciseCount: 1 })
  })

  it('throws when the routine marker is absent', () => {
    expect(() => parseRoutineImport({ routines: [] })).toThrow()
  })

  it('throws when routines is not an array', () => {
    expect(() => parseRoutineImport({ opengym_routine: 1, routines: {} })).toThrow()
  })
})

describe('parseAnyPlan', () => {
  it('detects a routine import blob', () => {
    expect(parseAnyPlan(blob([routine([reps()])]))).toMatchObject({ kind: 'routine', exerciseCount: 1 })
  })

  it('detects a plan share blob built by buildPlanBundle', () => {
    const plan = buildPlanBundle({ routines: [{ id: 'r1', name: 'Plan', ex: [{ id: '0025', sets: 3, reps: 10 }] }], customEx: [], week: { 1: 'r1' } }, 'Shared')
    expect(parseAnyPlan(plan)).toMatchObject({ kind: 'plan', name: 'Shared', routineCount: 1, exerciseCount: 1, unresolved: [] })
  })
})

describe('applyResolutions', () => {
  const unresolvedBundle = () => parseRoutineImport(blob([routine([{ name: 'Machine Chest XYZ', sets: 2, reps: 9 }])]))

  it('picks a known exercise into the unresolved exercise routine', () => {
    const result = applyResolutions(unresolvedBundle(), { 0: { action: 'pick', id: '0025' } })
    expect(result.routines[0].ex).toMatchObject([{ id: '0025', sets: 2, reps: 9 }])
    expect(result.exerciseCount).toBe(1)
  })

  it('creates a custom exercise with searchable tg and eq fields', () => {
    const result = applyResolutions(unresolvedBundle(), { 0: { action: 'create' } })
    const custom = result.customEx[0]
    expect(custom).toMatchObject({ n: 'machine chest xyz', tg: '', eq: 'custom', custom: true })
    expect(result.routines[0].ex[0].id).toBe(custom.id)
    expect(result.exerciseCount).toBe(1)
  })

  it('leaves ignored and unspecified resolutions unchanged', () => {
    const bundle = unresolvedBundle()
    const result = applyResolutions(bundle, { 0: { action: 'skip' }, 99: { action: 'pick', id: '0025' } })
    expect(result.routines[0].ex).toEqual([])
    expect(result.customEx).toEqual([])
    expect(result.exerciseCount).toBe(0)
  })

  it('does not mutate the supplied bundle', () => {
    const bundle = unresolvedBundle()
    const original = structuredClone(bundle)
    applyResolutions(bundle, { 0: { action: 'create' } })
    expect(bundle).toEqual(original)
  })
})
