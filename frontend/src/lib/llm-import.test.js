import { describe, expect, it } from 'vitest'
import { buildPlanBundle } from './plan-share.js'
import { draftFromImport } from './draft.js'
import { LLM_CATALOG } from './llm-catalog.js'

const catalogName = (name) => LLM_CATALOG.find((exercise) => exercise.n === name).n
const bench = catalogName('dumbbell incline bench press')
const routine = (exercises, extra = {}) => ({ name: 'Monday - Chest', days: [1], exercises, ...extra })
const blob = (routines, extra = {}) => ({ opengym_routine: 1, unit: 'kg', routines, ...extra })
const reps = (extra = {}) => ({ name: bench, sets: 4, repsMin: 8, repsMax: 12, weight: 25, ...extra })

// Parsing an AI file: every rule the old one-shot parser had still holds for the draft.
describe('draftFromImport (opengym_routine)', () => {
  it('parses a JSON routine blob into the import bundle shape', () => {
    const result = draftFromImport(JSON.stringify(blob([routine([reps()])], { name: 'Chest day' })))

    expect(result).toMatchObject({ kind: 'routine', name: 'Chest day', unit: 'kg', customEx: [], dropped: 0 })
    expect(result.routines).toHaveLength(1)
    expect(result.routines[0]).toMatchObject({ name: 'Monday - Chest', days: [1], ex: [{ sets: 4, mode: 'reps', reps: 12, repsMin: 8, weight: 25 }] })
  })

  it('uses repsMax as the top of a rep range', () => {
    expect(draftFromImport(blob([routine([reps()])])).routines[0].ex[0]).toMatchObject({ reps: 12, repsMin: 8 })
  })

  it('omits repsMin when no lower bound is supplied', () => {
    const exercise = draftFromImport(blob([routine([reps({ repsMin: undefined })])])).routines[0].ex[0]
    expect(exercise.reps).toBe(12)
    expect(exercise).not.toHaveProperty('repsMin')
  })

  it('omits repsMin when it equals the top of the range', () => {
    const exercise = draftFromImport(blob([routine([reps({ repsMin: 12 })])])).routines[0].ex[0]
    expect(exercise).not.toHaveProperty('repsMin')
  })

  it('maps timed exercises to time mode and seconds', () => {
    const exercise = draftFromImport(blob([routine([{ name: bench, mode: 'time', sets: 3, seconds: 120 }])])).routines[0].ex[0]
    expect(exercise).toMatchObject({ sets: 3, mode: 'time', sec: 120, weight: 0 })
  })

  it('maps cardio exercises to minutes and speed', () => {
    const exercise = draftFromImport(blob([routine([{ name: bench, mode: 'cardio', minutes: 20, speed: 8 }])])).routines[0].ex[0]
    expect(exercise).toEqual({ id: exercise.id, sets: 3, min: 20, speed: 8 })
  })

  it('converts lb weights to kg', () => {
    const result = draftFromImport(blob([routine([reps({ weight: 22.046 })])], { unit: 'lb' }), 'kg')
    expect(result.routines[0].ex[0].weight).toBe(10)
  })

  it('converts kg weights to lb', () => {
    const result = draftFromImport(blob([routine([reps({ weight: 10 })])]), 'lb')
    expect(result.routines[0].ex[0].weight).toBe(22)
  })

  it('keeps an unresolvable exercise in the routine as pending, never as a guessed id', () => {
    const result = draftFromImport(blob([routine([{ name: 'Machine Chest XYZ', sets: 3 }])]))
    expect(result.routines[0].ex).toHaveLength(1)
    expect(result.routines[0].ex[0]).toMatchObject({ sets: 3, pending: { name: 'Machine Chest XYZ', raw: { name: 'Machine Chest XYZ', sets: 3 } } })
    expect(result.routines[0].ex[0]).not.toHaveProperty('id')
  })

  it('maps valid weekdays and ignores invalid day values', () => {
    const result = draftFromImport(blob([routine([reps()], { days: [0, 1, 6, -1, 7, 1.5, 'no'] })]))
    expect(result.routines[0].days).toEqual([0, 1, 6])
  })

  it('accepts a routine with no exercises', () => {
    const result = draftFromImport(blob([{ name: 'Empty routine' }]))
    expect(result.routines[0].ex).toEqual([])
  })

  it('ignores an exercise with no name', () => {
    expect(draftFromImport(blob([routine([{ sets: 3 }])])).routines[0].ex).toEqual([])
  })

  it('ignores an exercise whose name is only whitespace', () => {
    const result = draftFromImport(blob([routine([{ name: '   ', sets: 3 }])]))
    expect(result.routines[0].ex).toEqual([])
  })

  it.each([0, -3, 'abc'])('defaults invalid sets (%p) to a positive value', (sets) => {
    const exercise = draftFromImport(blob([routine([reps({ sets })])])).routines[0].ex[0]
    expect(exercise.sets).toBe(3)
  })

  it('treats an unknown mode as reps', () => {
    const exercise = draftFromImport(blob([routine([reps({ mode: 'strength-ish' })])])).routines[0].ex[0]
    expect(exercise).toMatchObject({ mode: 'reps', reps: 12 })
  })

  it('ignores null routines without throwing', () => {
    const result = draftFromImport(blob([null, routine([reps()])]))
    expect(result.routines).toHaveLength(1)
    expect(result.routines[0].ex).toHaveLength(1)
  })

  it('throws when the routine marker is absent', () => {
    expect(() => draftFromImport({ routines: [] })).toThrow()
  })

  it('throws when routines is not an array', () => {
    expect(() => draftFromImport({ opengym_routine: 1, routines: {} })).toThrow()
  })
})

describe('draftFromImport format detection', () => {
  it('detects a routine import blob', () => {
    expect(draftFromImport(blob([routine([reps()])]))).toMatchObject({ kind: 'routine' })
  })

  it('detects a plan share blob built by buildPlanBundle', () => {
    const plan = buildPlanBundle({ routines: [{ id: 'r1', name: 'Plan', ex: [{ id: '0025', sets: 3, reps: 10 }] }], customEx: [], week: { 1: 'r1' } }, 'Shared')
    const draft = draftFromImport(plan)
    expect(draft).toMatchObject({ kind: 'plan', name: 'Shared', dropped: 0 })
    expect(draft.routines[0]).toMatchObject({ days: [1], ex: [{ id: '0025', sets: 3, reps: 10 }] })
  })
})
