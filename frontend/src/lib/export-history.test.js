import { describe, expect, it } from 'vitest'
import { EXDB } from './exercises.js'
import { periodRange, selectWorkouts, toCSV, toJSON, toMarkdown } from './export-history.js'

const LIFT = EXDB.find(exercise => exercise.bp !== 'cardio' && exercise.eq !== 'body weight').id
const CARDIO = EXDB.find(exercise => exercise.bp === 'cardio').id
const BW = EXDB.find(exercise => exercise.eq === 'body weight').id
const TODAY = new Date('2026-08-31T12:00:00')
const S = workouts => ({ unit: 'kg', workouts })
const workout = (d, entries, name = 'Upper body') => ({ d, name, start: 1000, end: 61000, entries })
const reps = sets => ({ id: LIFT, target: { id: LIFT, mode: 'reps' }, sets })

describe('periodRange', () => {
  it('returns the current calendar month', () => expect(periodRange('month', {}, TODAY)).toEqual({ from: '2026-08-01', to: '2026-08-31' }))
  it('returns thirty inclusive days', () => expect(periodRange('30d', {}, TODAY)).toEqual({ from: '2026-08-02', to: '2026-08-31' }))
  it('returns the current and previous two calendar months', () => expect(periodRange('3m', {}, TODAY)).toEqual({ from: '2026-06-01', to: '2026-08-31' }))
  it('keeps a valid custom range', () => expect(periodRange('custom', { from: '2026-01-02', to: '2026-01-03' }, TODAY)).toEqual({ from: '2026-01-02', to: '2026-01-03' }))
  it('falls back safely for an invalid period', () => expect(periodRange('year', {}, TODAY)).toEqual(periodRange('30d', {}, TODAY)))
  it('falls back safely for malformed custom dates', () => expect(periodRange('custom', { from: 'no', to: '2026-01-01' }, TODAY)).toEqual(periodRange('30d', {}, TODAY)))
})

describe('selectWorkouts', () => {
  it('includes both inclusive boundaries in date order', () => {
    const selected = selectWorkouts(S([workout('2026-08-31', []), workout('2026-08-01', []), workout('2026-07-31', [])]), { from: '2026-08-01', to: '2026-08-31' })
    expect(selected.map(item => item.d)).toEqual(['2026-08-01', '2026-08-31'])
  })
  it('handles state without workouts', () => expect(selectWorkouts({}, { from: '2026-08-01', to: '2026-08-31' })).toEqual([]))
  it('rejects malformed ranges rather than throwing', () => expect(selectWorkouts(S([]), { from: 'bad', to: 'bad' })).toEqual([]))
})

describe('toCSV', () => {
  it('has exactly fifteen header columns, drops last', () => {
    const head = toCSV(S([]), []).split('\r\n')[0].split(',')
    expect(head).toHaveLength(15)
    expect(head[14]).toBe('drops')
  })
  it('escapes commas and quotes in workout names', () => {
    const csv = toCSV(S([]), [workout('2026-08-31', [reps([{ w: 60, r: 10, done: true }])], 'Push, "hard"')])
    expect(csv).toContain('"Push, ""hard"""')
  })
  it('exports reps fields', () => expect(toCSV(S([]), [workout('2026-08-31', [reps([{ w: 60, r: 10, rir: 2, done: true }])])])).toContain(',60,kg,10,2,,'))
  it('exports timed fields', () => {
    const csv = toCSV(S([]), [workout('2026-08-31', [{ id: LIFT, target: { mode: 'time' }, sets: [{ sec: 90, w: 5, done: true }] }])])
    expect(csv).toContain(',5,kg,,,,90,,')
  })
  it('exports cardio fields', () => {
    const csv = toCSV(S([]), [workout('2026-08-31', [{ id: CARDIO, target: { mode: 'cardio' }, sets: [{ min: 20, speed: 8, done: true }] }])])
    expect(csv).toContain(',kg,,,,,20,8')
  })
  it('creates fifteen fields for every data row', () => {
    const rows = toCSV(S([]), [workout('2026-08-31', [reps([{ w: 1, r: 1, done: true }]), { id: CARDIO, target: { mode: 'cardio' }, sets: [{ min: 20, speed: 8, done: true }] }])]).split('\r\n')
    expect(rows.slice(1).every(row => row.split(',').length === 15)).toBe(true)
  })
  it('drops go in their own trailing column, never as rows', () => {
    const csv = toCSV(S([]), [workout('2026-08-31', [reps([{ w: 100, r: 8, drops: [{ w: 80, r: 4 }, { w: 60, r: 5 }], done: true }])])])
    const rows = csv.split('\r\n')
    expect(rows).toHaveLength(2)
    expect(rows[1].endsWith(',80x4;60x5')).toBe(true)
  })
  it('handles empty selections', () => expect(toCSV({}, [])).toMatch(/^date,/))
})

describe('toJSON', () => {
  const range = { from: '2026-08-01', to: '2026-08-31' }
  it('writes the export envelope for an empty selection', () => expect(toJSON({}, [], range)).toEqual({ opengym_history: 1, unit: 'kg', period: range, workouts: [] }))
  it('writes duration and resolved exercise details', () => {
    const result = toJSON(S([]), [workout('2026-08-31', [reps([{ w: 60, r: 10, rir: 2, done: true }])])], range)
    expect(result.workouts[0]).toMatchObject({ date: '2026-08-31', durationSec: 60, exercises: [{ exerciseId: LIFT, name: EXDB.find(exercise => exercise.id === LIFT).n, sets: [{ set: 1, setType: 'working', result: 'completed', weight: 60, reps: 10, rir: 2 }] }] })
  })
  it('writes each classification explicitly', () => {
    const sets = [{ setType: 'warmup', done: true }, { result: 'failed', done: true }, { result: 'invalid', done: true }]
    expect(toJSON(S([]), [workout('2026-08-31', [reps(sets)])], range).workouts[0].exercises[0].sets.map(set => [set.setType, set.result])).toEqual([['warmup', 'completed'], ['working', 'failed'], ['working', 'invalid']])
  })
  it('uses a null period for malformed input', () => expect(toJSON(S([]), [], {}).period).toBeNull())
  it('keeps unknown exercises exportable', () => expect(toJSON(S([]), [workout('2026-08-31', [{ id: 'gone', sets: [{ done: true }] }])], range).workouts[0].exercises[0].name).toBeTruthy())
  it('omits mode-inapplicable keys', () => expect(toJSON(S([]), [workout('2026-08-31', [{ id: CARDIO, target: { mode: 'cardio' }, sets: [{ min: 20, speed: 8, done: true }] }])], range).workouts[0].exercises[0].sets[0]).not.toHaveProperty('weight'))
})

describe('toMarkdown', () => {
  const range = { from: '2026-08-01', to: '2026-08-31' }
  it('formats ordinary rep sets', () => expect(toMarkdown(S([]), [workout('2026-08-31', [reps([{ w: 25, r: 10, done: true }])])], range)).toContain('- 25kg × 10'))
  it('formats timed sets', () => expect(toMarkdown(S([]), [workout('2026-08-31', [{ id: LIFT, target: { mode: 'time' }, sets: [{ sec: 90, done: true }] }])], range)).toContain('- 1:30'))
  it('formats cardio sets', () => expect(toMarkdown(S([]), [workout('2026-08-31', [{ id: CARDIO, target: { mode: 'cardio' }, sets: [{ min: 20, speed: 8, done: true }] }])], range)).toContain('- 20 min @ 8 km/h'))
  it('formats bodyweight and added weight', () => {
    const entry = { id: BW, target: { id: BW, mode: 'reps', bodyweight: true }, sets: [{ r: 12, done: true }, { w: 10, r: 12, done: true }] }
    expect(toMarkdown(S([]), [workout('2026-08-31', [entry])], range)).toContain('- 12\n- +10kg × 12')
  })
  it('adds warmup, failed and invalid markers', () => {
    const output = toMarkdown(S([]), [workout('2026-08-31', [reps([{ w: 1, r: 1, done: true, setType: 'warmup' }, { w: 1, r: 1, done: true, result: 'failed' }, { w: 1, r: 1, done: true, result: 'invalid' }])])], range)
    expect(output).toContain('[warmup]')
    expect(output).toContain('[failed]')
    expect(output).toContain('[invalid]')
  })
  it('skips incomplete sets, empty exercises and empty workouts', () => expect(toMarkdown(S([]), [workout('2026-08-31', [reps([{ done: false }])])], range)).not.toContain('## 2026-08-31'))
  it('handles missing optional fields', () => expect(toMarkdown({}, [workout('2026-08-31', [{ id: 'missing', sets: [{ done: true }] }])], range)).toContain('Unknown exercise'))
})

describe('export-history — mode is resolved the way the app resolves it', () => {
  // Regression: reading `entry.target` alone loses the exercise id, and modeOf() falls back to
  // the body part when the config does not name a mode. defaultConfig() for a cardio exercise
  // writes {sets,min,speed} with NO mode, so this is the shape real cardio history has.
  const cardioS = {
    unit: 'kg',
    workouts: [{
      d: '2026-08-20', name: 'Cardio', start: 0, end: 60000,
      entries: [{ id: '0685', target: { sets: 1, min: 20, speed: 8 }, sets: [{ min: 20, speed: 8, done: true }] }]
    }]
  }
  const ws = cardioS.workouts

  it('CSV keeps minutes and speed for a cardio entry with no explicit mode', () => {
    const row = toCSV(cardioS, ws).split('\r\n')[1].split(',')
    expect(row[12]).toBe('20')   // minutes
    expect(row[13]).toBe('8')    // speed
  })
  it('Markdown renders a cardio set as duration @ speed', () => {
    expect(toMarkdown(cardioS, ws, { from: '2026-08-01', to: '2026-08-31' })).toContain('20 min @ 8 km/h')
  })
  it('JSON carries minutes and speed', () => {
    const set = toJSON(cardioS, ws, { from: '2026-08-01', to: '2026-08-31' }).workouts[0].exercises[0].sets[0]
    expect(set.minutes).toBe(20)
    expect(set.speed).toBe(8)
  })
})

describe('export-history — an export is the log of what happened', () => {
  const S = {
    unit: 'kg',
    workouts: [{
      d: '2026-08-20', name: 'Push', start: 0, end: 60000,
      entries: [{ id: '0025', target: { sets: 2, reps: 10, mode: 'reps' },
        sets: [{ w: 60, r: 10, done: true }, { w: 60, r: 10, done: false }] }]
    }]
  }
  const range = { from: '2026-08-01', to: '2026-08-31' }
  it('CSV omits sets that were never checked off', () => {
    expect(toCSV(S, S.workouts).split('\r\n').length).toBe(2)   // header + the one done set
  })
  it('JSON omits sets that were never checked off', () => {
    expect(toJSON(S, S.workouts, range).workouts[0].exercises[0].sets.length).toBe(1)
  })
})

describe('set numbers in exports (Fase 1.6)', () => {
  it('CSV and JSON number working sets on their own and mark warm-ups W', () => {
    const S = { unit: 'kg', workouts: [{ id: 'w1', d: '2026-11-30', name: 'Push', start: 0, end: 60000,
      entries: [{ id: LIFT, target: { sets: 2, reps: 8 }, sets: [
        { setType: 'warmup', w: 20, r: 10, done: true }, { w: 60, r: 8, done: true }, { w: 60, r: 8, done: false }, { w: 60, r: 7, done: true }] }] }] }
    const csvSets = toCSV(S, S.workouts).split('\r\n').slice(1).map(r => r.split(',')[3])
    expect(csvSets).toEqual(['W', '1', '2'])
    const json = toJSON(S, S.workouts)
    expect(json.workouts[0].exercises[0].sets.map(s => s.label)).toEqual(['W', '1', '2'])
    expect(json.workouts[0].exercises[0].sets.map(s => s.set)).toEqual([1, 2, 3])
  })
})
