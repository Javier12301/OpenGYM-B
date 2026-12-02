// Fase 1.7 — ports of upstream fixes to the CSV importer (e737954e3 Smith machine, 9ec0008b0 #505).
import { describe, it, expect } from 'vitest'
import { matchExercise, parseWorkoutCSV, mergeImport } from './import-csv.js'
import { EXIDX } from './exercises.js'

describe('Smith-machine names', () => {
  it('resolve to a Smith exercise instead of a stray "smith lever …"', () => {
    for (const n of ['Bench Press (Smith Machine)', 'Smith Machine Bench Press', 'Overhead Press (Smith Machine)']) {
      const id = matchExercise(n)
      expect(id, n).toBeTruthy()
      expect(EXIDX[id].n.toLowerCase(), n).toContain('smith')
    }
  })
})

const HEVY = 'title,start_time,end_time,exercise_title,set_index,set_type,weight_kg,reps,rpe'

describe('two workouts on the same day (#505)', () => {
  const csv = [HEVY,
    'Morning,"1 Dec 2026, 07:00","1 Dec 2026, 07:40",Bench Press (Barbell),0,normal,60,10,',
    'Evening,"1 Dec 2026, 19:00","1 Dec 2026, 19:45",Squat (Barbell),0,normal,80,5,',
  ].join('\n')

  it('stay two workouts, in start order', () => {
    const p = parseWorkoutCSV(csv, { unit: 'kg' })
    expect(p.workouts.map(w => w.name)).toEqual(['Morning', 'Evening'])
    expect(p.workouts.every(w => w.d === '2026-12-01')).toBe(true)
    expect(new Set(p.workouts.map(w => w.id)).size).toBe(2)
  })

  it('both are imported into an empty day, neither into a day already in the history', () => {
    const p = parseWorkoutCSV(csv, { unit: 'kg' })
    const S = { workouts: [], customEx: [], exWeights: {} }
    expect(mergeImport(S, p).added).toBe(2)
    const again = { workouts: [{ id: 'x', d: '2026-12-01', start: 0, entries: [] }], customEx: [], exWeights: {} }
    expect(mergeImport(again, parseWorkoutCSV(csv, { unit: 'kg' })).added).toBe(0)
  })
})

describe('Codex review of Fase 1.6', () => {
  it("re-importing the app's own CSV keeps warm-ups as warm-ups", async () => {
    const { toCSV } = await import('./export-history.js')
    const S = { unit: 'kg', workouts: [{ id: 'w1', d: '2026-11-30', name: 'Push', start: Date.parse('2026-11-30T18:00:00'), end: Date.parse('2026-11-30T19:00:00'),
      entries: [{ id: '0025', target: { sets: 1, reps: 8 }, sets: [{ setType: 'warmup', w: 20, r: 10, done: true }, { w: 60, r: 8, done: true }] }] }] }
    const p = parseWorkoutCSV(toCSV(S, S.workouts), { unit: 'kg' })
    expect(p.workouts[0].entries[0].sets.map(s => s.setType || 'working')).toEqual(['warmup', 'working'])
  })
})
