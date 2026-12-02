import { describe, it, expect } from 'vitest'
import { loadOfWorkouts, loadOfActive } from './muscles.js'
import { EXDB } from './exercises.js'

const LIFT = EXDB.find(e => e.bp !== 'cardio').id

describe('muscle load counts working sets only (Fase 1.6)', () => {
  const sets = [{ done: true, setType: 'warmup' }, { done: true, result: 'invalid' }, { done: true }, { done: false }]
  it('finished workouts', () => {
    const one = loadOfWorkouts([{ entries: [{ id: LIFT, sets: [{ done: true }] }] }])
    const mixed = loadOfWorkouts([{ entries: [{ id: LIFT, sets }] }])
    expect(mixed).toEqual(one)
  })
  it('the workout in progress', () => {
    expect(loadOfActive({ entries: [{ id: LIFT, sets }] })).toEqual(loadOfActive({ entries: [{ id: LIFT, sets: [{ done: true }] }] }))
  })
})

describe('planned load counts working rows only (Codex review)', () => {
  it('a planned warm-up row is not counted', async () => {
    const { loadOfRoutine } = await import('./muscles.js')
    const withWarm = loadOfRoutine({ ex: [{ id: LIFT, sets: 3, reps: 8, setPlan: [{ setType: 'warmup' }, {}, {}] }] })
    const two = loadOfRoutine({ ex: [{ id: LIFT, sets: 2, reps: 8 }] })
    expect(withWarm).toEqual(two)
  })
})
