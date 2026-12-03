// Fase 3b: drop sets as `set.drops: [{ w, r }]`. Volume counts every segment; records and
// progression read the set's own weight and reps only.
import { describe, it, expect } from 'vitest'
import { dropsOf, setVolume, workoutVolume, bestWeightFor, setLabel } from './history.js'
import { readSession } from './progression.js'
import { bestSetOf } from './onerm.js'
import { toJSON, toMarkdown } from './export-history.js'
import { EXDB } from './exercises.js'

const LIFT = EXDB.find(e => e.eq === 'barbell').id
const drop = (extra = {}) => ({ w: 100, r: 8, done: true, drops: [{ w: 80, r: 4 }, { w: 60, r: 5 }], ...extra })

describe('dropsOf / setVolume', () => {
  it('a set without drops is w×r, exactly as before', () => {
    expect(dropsOf({ w: 100, r: 8 })).toEqual([])
    expect(setVolume({ w: 100, r: 8 })).toBe(800)
  })
  it('drops add their own w×r', () => {
    expect(setVolume(drop())).toBe(800 + 320 + 300)
  })
  it('junk in drops is ignored, an empty rep count adds nothing', () => {
    expect(setVolume({ w: 10, r: 1, drops: [null, 'x', { w: 50 }] })).toBe(10)
    expect(dropsOf({ drops: 'nope' })).toEqual([])
  })
})

describe('workoutVolume', () => {
  it('counts the drops of counted sets, not of warm-ups or invalid sets', () => {
    const w = { entries: [{ id: LIFT, sets: [drop(), drop({ setType: 'warmup' }), drop({ result: 'invalid' }), drop({ done: false })] }] }
    expect(workoutVolume(w)).toBe(1420)
  })
})

describe('records and progression ignore the drops', () => {
  const heavyDrop = { w: 50, r: 8, done: true, drops: [{ w: 200, r: 10 }] }
  it('best weight and the 1RM estimate come from the set itself', () => {
    const S = { workouts: [{ entries: [{ id: LIFT, sets: [heavyDrop] }] }] }
    expect(bestWeightFor(S, LIFT)).toBe(50)
    expect(bestSetOf({ sets: [heavyDrop] })).toMatchObject({ w: 50, r: 8 })
  })
  it('a session short on reps is not rescued by its drops', () => {
    const entry = { id: LIFT, target: { sets: 1, reps: 10 }, sets: [{ w: 100, r: 6, done: true, drops: [{ w: 80, r: 4 }] }] }
    expect(readSession(entry).ok).toBe(false)
  })
})

describe('labels and export', () => {
  it('setLabel shows the drops after the set', () => {
    expect(setLabel(LIFT, drop())).toMatch(/^100×8 ↓80×4 ↓60×5$/)
  })
  it('JSON carries the drops on the set; Markdown lists them inline', () => {
    const S = { unit: 'kg' }
    const W = [{ d: '2026-08-31', name: 'X', entries: [{ id: LIFT, target: { mode: 'reps' }, sets: [drop()] }] }]
    expect(toJSON(S, W).workouts[0].exercises[0].sets[0].drops).toEqual([{ weight: 80, reps: 4 }, { weight: 60, reps: 5 }])
    expect(toMarkdown(S, W)).toContain('100kg × 8 ↓ 80kg × 4 ↓ 60kg × 5')
  })
})

// Codex review of Fase 3.
import { parseWorkoutCSV } from './import-csv.js'
import { toCSV } from './export-history.js'

describe('review fixes', () => {
  it('CSV export → import keeps the drops (decimal comma included) and their volume', () => {
    const W = [{ d: '2026-08-31', name: 'X', entries: [{ id: LIFT, target: { mode: 'reps' }, sets: [drop({ drops: [{ w: 82.5, r: 4 }] })] }] }]
    const back = parseWorkoutCSV(toCSV({ unit: 'kg' }, W), { unit: 'kg' })
    const set = back.workouts[0].entries[0].sets[0]
    expect(set.drops).toEqual([{ w: 82.5, r: 4 }])
    expect(back.workouts[0].vol).toBe(800 + 330)
  })
  it('Markdown keeps the drops of a weighted bodyweight set', () => {
    const BW = EXDB.find(e => e.eq === 'body weight').id
    const W = [{ d: '2026-08-31', name: 'X', entries: [{ id: BW, target: { mode: 'reps', bodyweight: true }, sets: [{ w: 10, r: 8, done: true, drops: [{ w: 5, r: 4 }] }] }] }]
    expect(toMarkdown({ unit: 'kg' }, W)).toContain('+10kg × 8 ↓ +5kg × 4')
  })
})
