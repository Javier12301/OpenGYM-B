import { describe, it, expect } from 'vitest'
import { merge3, canon, hasUnsynced, syncable, recordConflicts } from './sync-merge.js'

const w = (id, extra = {}) => ({ id, d: '2026-11-24', entries: [], ...extra })
const base = () => ({
  lang: 'es', unit: 'kg', restSec: 90,
  workouts: [w('w1'), w('w2')],
  routines: [{ id: 'r1', name: 'Push', ex: [] }],
  plans: [{ id: 'p1', name: 'Plan', week: { 1: 'r1' } }],
  customEx: [], bodyweight: [{ d: '2026-11-01', w: 80 }],
  exWeights: { '0025': { w: 40 } },
})
const ids = s => s.workouts.map(x => x.id)

describe('merge3 — one side changed', () => {
  it('nothing changed anywhere -> same state, no conflicts', () => {
    const r = merge3(base(), base(), base())
    expect(canon(r.state)).toBe(canon(base()))
    expect(r.conflicts).toEqual([])
  })
  it('workout added locally and another added remotely -> both kept, once each', () => {
    const l = base(); l.workouts.push(w('wL'))
    const rm = base(); rm.workouts.push(w('wR'))
    const r = merge3(base(), l, rm)
    expect(ids(r.state).sort()).toEqual(['w1', 'w2', 'wL', 'wR'])
    expect(r.conflicts).toEqual([])
  })
  it('the same new workout arriving from both sides is not duplicated', () => {
    const l = base(); l.workouts.push(w('wX', { vol: 100 }))
    const rm = base(); rm.workouts.push(w('wX', { vol: 100 }))
    expect(ids(merge3(base(), l, rm).state)).toEqual(['w1', 'w2', 'wX'])
  })
  it('deleted locally, untouched remotely -> stays deleted', () => {
    const l = base(); l.workouts = [w('w2')]
    expect(ids(merge3(base(), l, base()).state)).toEqual(['w2'])
  })
  it('deleted remotely, untouched locally -> deleted here too', () => {
    const rm = base(); rm.workouts = [w('w1')]
    expect(ids(merge3(base(), base(), rm).state)).toEqual(['w1'])
  })
  it('a setting changed remotely is adopted; one changed locally is kept', () => {
    const l = base(); l.restSec = 120
    const rm = base(); rm.lang = 'en'
    const r = merge3(base(), l, rm).state
    expect([r.restSec, r.lang]).toEqual([120, 'en'])
  })
  it('exWeights merge per exercise', () => {
    const l = base(); l.exWeights['0025'] = { w: 42.5 }
    const rm = base(); rm.exWeights['0100'] = { w: 20 }
    expect(merge3(base(), l, rm).state.exWeights).toEqual({ '0025': { w: 42.5 }, '0100': { w: 20 } })
  })
  it('bodyweight entries are matched by date', () => {
    const l = base(); l.bodyweight.push({ d: '2026-11-20', w: 79 })
    const rm = base(); rm.bodyweight.push({ d: '2026-11-21', w: 79.5 })
    expect(merge3(base(), l, rm).state.bodyweight.map(b => b.d).sort()).toEqual(['2026-11-01', '2026-11-20', '2026-11-21'])
  })
})

describe('merge3 — both sides changed the same record', () => {
  it('different edits: local wins and the remote version is recorded', () => {
    const l = base(); l.workouts[0] = w('w1', { vol: 1 })
    const rm = base(); rm.workouts[0] = w('w1', { vol: 2 })
    const r = merge3(base(), l, rm)
    expect(r.state.workouts[0].vol).toBe(1)
    expect(r.conflicts).toEqual([{ col: 'workouts', id: 'w1', kind: 'both-edited', remote: w('w1', { vol: 2 }) }])
  })
  it('identical edits are not a conflict', () => {
    const l = base(); l.lang = 'en'
    const rm = base(); rm.lang = 'en'
    expect(merge3(base(), l, rm).conflicts).toEqual([])
  })
  it('deleted here, edited there -> the edit survives', () => {
    const l = base(); l.workouts = [w('w2')]
    const rm = base(); rm.workouts[0] = w('w1', { vol: 9 })
    const r = merge3(base(), l, rm)
    expect(r.state.workouts.find(x => x.id === 'w1').vol).toBe(9)
    expect(r.conflicts[0].kind).toBe('deleted-here-edited-there')
  })
  it('edited here, deleted there -> the edit survives', () => {
    const l = base(); l.workouts[0] = w('w1', { vol: 9 })
    const rm = base(); rm.workouts = [w('w2')]
    const r = merge3(base(), l, rm)
    expect(r.state.workouts.find(x => x.id === 'w1').vol).toBe(9)
    expect(r.conflicts[0].kind).toBe('edited-here-deleted-there')
  })
  it('a routine edited on both devices keeps the other version as a visible copy', () => {
    const l = base(); l.routines[0] = { ...l.routines[0], name: 'Push A' }
    const rm = base(); rm.routines[0] = { ...rm.routines[0], name: 'Push B' }
    const r = merge3(base(), l, rm).state.routines
    expect(r.map(x => x.name)).toEqual(['Push A', 'Push B (conflicto)'])
    expect(r[1].id).toBe('r1-conflict')
  })
})

describe('merge3 — no clocks', () => {
  it('a local state stamped far in the future does not override remote changes', () => {
    const l = base(); l._ts = Date.now() + 10 * 365 * 864e5
    const rm = base(); rm.workouts.push(w('wR')); rm._ts = 1
    const r = merge3(base(), l, rm).state
    expect(ids(r)).toContain('wR')
    expect(r._ts).toBeUndefined()
  })
})

describe('merge3 — no base yet (first v2 sync of a device with edits)', () => {
  it('keeps everything from both sides; differing records go to local with a conflict', () => {
    const l = base(); l.workouts = [w('w1', { vol: 1 }), w('wL')]
    const rm = base(); rm.workouts = [w('w1', { vol: 2 }), w('wR')]
    const r = merge3(null, l, rm)
    expect(ids(r.state).sort()).toEqual(['w1', 'wL', 'wR'])
    expect(r.state.workouts.find(x => x.id === 'w1').vol).toBe(1)
    expect(r.conflicts).toHaveLength(1)
  })
})

describe('helpers', () => {
  it('device-only fields never sync', () => {
    expect(syncable({ a: 1, active: {}, _ts: 5, _conflicts: [] })).toEqual({ a: 1 })
  })
  it('hasUnsynced ignores key order and device-only fields', () => {
    expect(hasUnsynced({ b: 1, a: { y: 2, x: 1 }, _ts: 9 }, { a: { x: 1, y: 2 }, b: 1 })).toBe(false)
    expect(hasUnsynced({ a: 1 }, { a: 2 })).toBe(true)
    expect(hasUnsynced({ a: 1 }, null)).toBe(true)
  })
  it('conflict log is bounded and stamped', () => {
    let S = {}
    for (let i = 0; i < 40; i++) S = recordConflicts(S, [{ col: 'workouts', id: 'w' + i }], i)
    expect(S._conflicts).toHaveLength(30)
    expect(S._conflicts.at(-1)).toMatchObject({ id: 'w39', at: 39 })
  })
})
