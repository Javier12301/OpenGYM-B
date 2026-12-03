import { describe, it, expect, vi } from 'vitest'
import { mergedInto, duplicateOf, duplicates, mergeExercise, applyExerciseMerges } from './exercise-merge.js'
import { registerCustom, allExercises } from './exercises.js'
import { runSyncCycle } from './sync-engine.js'

const custom = (id, n) => ({ id, n, bp: 'chest', tg: '', eq: 'custom', custom: true })
const state = () => {
  const customEx = [custom('c1', 'Bench Press (Barbell)'), custom('c2', 'Mi press raro'), custom('c3', 'mi press raro')]
  registerCustom(customEx)
  return {
    customEx,
    workouts: [{ id: 'w1', d: '2026-01-01', entries: [{ id: 'c1', sets: [{ w: 80, r: 5, done: true }] }, { id: '0025', sets: [] }] }],
    routines: [{ id: 'r1', ex: [{ id: 'c1', alternatives: ['0025', 'c2'] }] }],
    exWeights: { c1: { w: 80 }, '0025': { w: 70 } },
    favEx: { c1: 1 },
    exAlias: { c1: ['banca'] },
  }
}

describe('duplicateOf', () => {
  it('a custom that is a catalogue exercise under an importer name', () => {
    const s = state()
    expect(duplicateOf(s, s.customEx[0])).toBe('0025')
  })
  it('two customs with the same words', () => {
    const s = state()
    expect(duplicateOf(s, s.customEx[1])).toBe('c3')
    expect(duplicates(s).map(d => d.id)).toEqual(['c1', 'c2', 'c3'])
  })
  it('catalogue exercises and merged customs are never flagged', () => {
    const s = state()
    expect(duplicateOf(s, { id: '0025', n: 'barbell bench press' })).toBe(null)
    s.customEx[0].merged = '0025'
    expect(duplicateOf(s, s.customEx[0])).toBe(null)
  })
})

describe('mergeExercise', () => {
  it('moves history, routines, weight, star and names; keeps the record, hidden', () => {
    const s = state()
    expect(mergeExercise(s, 'c1', '0025')).toBe(true)
    expect(s.workouts[0].entries.map(e => e.id)).toEqual(['0025', '0025'])
    expect(s.routines[0].ex[0]).toEqual({ id: '0025', alternatives: ['c2'] })
    expect(s.exWeights).toEqual({ '0025': { w: 80 } })
    expect(s.favEx).toEqual({ '0025': 1 })
    expect(s.exAlias).toEqual({ '0025': ['Bench Press (Barbell)', 'banca'] })
    expect(s.customEx[0]).toMatchObject({ id: 'c1', merged: '0025' })
    expect(s.exMerged).toEqual({ c1: '0025' })
    expect(allExercises(s).some(e => e.id === 'c1')).toBe(false)
  })
  it('the better working weight wins', () => {
    const s = state(); s.exWeights.c1 = { w: 60 }
    mergeExercise(s, 'c1', '0025')
    expect(s.exWeights['0025']).toEqual({ w: 70 })
  })
  it('refuses catalogue sources, self merges and cycles', () => {
    const s = state()
    expect(mergeExercise(s, '0025', 'c1')).toBe(false)
    expect(mergeExercise(s, 'c2', 'c2')).toBe(false)
    mergeExercise(s, 'c2', 'c3')
    expect(mergeExercise(s, 'c3', 'c2')).toBe(false)
    expect(mergedInto(s, 'c2')).toBe('c3')
  })
})

describe('applyExerciseMerges', () => {
  it('returns the same state when nothing is recorded or nothing names the source', () => {
    const s = state()
    expect(applyExerciseMerges(s)).toBe(s)
    const t = { ...s, exMerged: { zz: '0025' } }
    expect(applyExerciseMerges(t)).toBe(t)
  })
  it('follows chains and only replaces the records it touched', () => {
    const s = { ...state(), exMerged: { c1: 'c2', c2: '0025' } }
    const out = applyExerciseMerges(s)
    expect(out.workouts[0].entries[0].id).toBe('0025')
    expect(out.routines[0].ex[0].id).toBe('0025')
    expect(s.workouts[0].entries[0].id).toBe('c1')          // the input is not mutated
  })
})

describe('sync: a workout logged on another device against the merged exercise', () => {
  it('lands on the target after the next cycle', async () => {
    // Device A merged c1 → 0025 and pushed. Device B, still on the old base, logs w2 on c1.
    const base = { lang: 'es', customEx: [custom('c1', 'Bench Press (Barbell)')], workouts: [], routines: [] }
    const a = structuredClone(base); a.customEx[0].merged = '0025'; a.exMerged = { c1: '0025' }
    const srv = { state: a, rev: 2 }
    const transport = {
      pull: vi.fn(async () => ({ state: structuredClone(srv.state), rev: srv.rev })),
      push: vi.fn(async (st, rev) => { srv.state = structuredClone(st); srv.rev = rev + 1; return { status: 'ok', rev: srv.rev } }),
    }
    const b = structuredClone(base); b._sid = 's'
    b.workouts.push({ id: 'w2', d: '2026-01-02', entries: [{ id: 'c1', sets: [{ w: 90, r: 3, done: true }] }] })
    const store = { loadBase: async () => ({ rev: 1, state: base, sid: 's' }), legacyDirty: async () => false }
    const r = await runSyncCycle({ local: b, transport, store, newRequestId: () => 'x' })
    expect(r.ok).toBe(true)
    expect(r.state.workouts[0].entries[0].id).toBe('0025')
    expect(srv.state.workouts[0].entries[0].id).toBe('0025')
    expect(r.state.exMerged).toEqual({ c1: '0025' })
  })
})
