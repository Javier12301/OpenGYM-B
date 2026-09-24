import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as drafts from './draft.js'
import { EXDB, EXIDX, registerCustom } from './exercises.js'
import { matchExercise } from './import-csv.js'

const picked = EXDB.filter(e => e.bp !== 'cardio' && matchExercise(e.n) === e.id).slice(0, 3)
const [A, B, C] = picked
const custom = { id: 'edit-test-custom', n: 'My Test Lift', bp: 'chest', tg: '', eq: 'custom', custom: true }
const cfg = (id, extra = {}) => ({ id, sets: 3, mode: 'reps', reps: 10, weight: 50, ...extra })
const routine = ex => ({ id: 'routine-1', name: 'Original', group: 'Strength', emoji: '💪', prog: 'linear', ex })
const reply = (exercises, name = 'Edited', extra = {}) => ({
  opengym_routine: 1, unit: 'kg', routines: [{ name, exercises }], ...extra
})
const edit = (raw, r, unit = 'kg') => drafts.draftFromEdit(raw, r, unit)
const state = r => ({
  routines: [{ ...routine([cfg(C.id)]), id: 'other-before' }, r, { ...routine([cfg(B.id)]), id: 'other-after' }], customEx: [],
  week: { 1: r.id }, plans: [{ id: 'plan-1', week: { 1: r.id, 3: r.id } }],
  activePlanId: 'plan-1', workouts: [{ d: '2026-01-01', routineId: r.id, entries: [] }]
})

beforeAll(() => {
  expect(picked).toHaveLength(3)
  for (const e of picked) expect(matchExercise(EXIDX[e.id].n)).toBe(e.id)
})
afterEach(() => registerCustom([]))

describe('routineToLlm', () => {
  it('exports names, ranges, row-local set plans, superset labels and optional fields without ids', () => {
    const r = routine([
      cfg(A.id, { key: 'a', sets: 4, reps: 12, repsMin: 8, alternatives: [B.id], prog: 'linear', inc: 2.5, bodyweight: false, side: true, sg: 'pair' }),
      cfg(B.id, { key: 'b', reps: 8, sg: 'pair' }),
      cfg(C.id, { key: 'c', sets: 4, reps: 8, repsMin: 6, weight: 70, setPlan: [
        { setType: 'warmup', reps: 12, weight: 20 }, { setType: 'warmup', reps: 8, weight: 40 },
        { reps: 8, repsMin: 6, weight: 70 }, { reps: 12, weight: 60 }
      ] })
    ])
    const before = structuredClone(r)
    const out = drafts.routineToLlm(r, 'kg')
    expect(out).toEqual({ opengym_routine: 1, unit: 'kg', routines: [{ name: 'Original', prog: 'linear', exercises: [
      { name: A.n, sets: 4, repsMin: 8, repsMax: 12, weight: 50, superset: 'A', alternatives: [B.n], prog: 'linear', inc: 2.5, bodyweight: false, side: true },
      { name: B.n, sets: 3, reps: 8, weight: 50, superset: 'A' },
      { name: C.n, sets: [
        { warmup: true, reps: 12, weight: 20 }, { warmup: true, reps: 8, weight: 40 },
        { repsMin: 6, repsMax: 8, weight: 70 }, { reps: 12, weight: 60 }
      ], repsMin: 6, repsMax: 8, weight: 70 }
    ] }] })
    expect(JSON.stringify(out)).not.toMatch(/"id"|"key"/)
    expect(r).toEqual(before)
  })

  it('exports timed and cardio exercise modes with their own units', () => {
    const cardio = EXDB.find(e => e.bp === 'cardio')
    const out = drafts.routineToLlm(routine([
      { id: A.id, mode: 'time', sets: 2, sec: 45, weight: 10 },
      { id: cardio.id, mode: 'cardio', sets: 1, min: 20, speed: 8 }
    ]), 'lb')
    expect(out.routines[0].exercises).toEqual([
      { name: A.n, mode: 'time', sets: 2, seconds: 45, weight: 10 },
      { name: cardio.n, mode: 'cardio', sets: 1, minutes: 20, speed: 8 }
    ])
  })
})

describe('draftFromEdit and edit commit', () => {
  it('round-trips a mixed routine including a registered custom without changing state', () => {
    registerCustom([custom])
    const r = routine([
      cfg(A.id, { key: 'a', sets: 4, reps: 12, repsMin: 8, alternatives: [B.id], prog: 'linear', inc: 2.5 }),
      cfg(B.id, { key: 'b', reps: 8 }),
      cfg(C.id, { key: 'c', sets: 4, reps: 8, repsMin: 6, weight: 70, setPlan: [
        { setType: 'warmup', reps: 12, weight: 20 }, { setType: 'warmup', reps: 8, weight: 40 },
        { reps: 8, repsMin: 6, weight: 70 }, { reps: 12, weight: 60 }
      ] }),
      cfg(A.id, { key: 'd', sg: 'pair', bodyweight: true, repsMax: 20 }),
      cfg(B.id, { key: 'e', sg: 'pair', side: true }),
      cfg(custom.id, { key: 'f', sets: 2, reps: 15 })
    ])
    const s = { routines: [structuredClone(r)], customEx: [custom] }
    const raw = drafts.routineToLlm(r, 'kg')
    const d = edit(JSON.stringify(raw), r)
    expect(d).toMatchObject({ kind: 'edit', targetRoutineId: r.id, base: r.ex,
      routines: [{ include: true, name: r.name, days: [], ex: r.ex.map((_, was) => ({ was })) }] })
    expect(d.base).not.toBe(r.ex)
    expect(d.base[0]).not.toBe(r.ex[0])
    expect(d.routines[0].key).toEqual(expect.any(String))
    expect(drafts.commitDraft(s, d, { kind: 'edit' })).toEqual({ routineIds: [r.id] })
    expect(s.routines).toEqual([r])
  })

  it('keeps absent fields, applies one changed weight, and keeps the original name for an empty reply name', () => {
    const original = cfg(A.id, { key: 'keep', alternatives: [B.id], prog: 'linear', inc: 2.5,
      bodyweight: true, side: true, repsMax: 20, setPlan: [{ setType: 'warmup', reps: 5 }, { reps: 10, weight: 50 }] })
    const r = routine([original, cfg(B.id, { key: 'weight' })])
    const d = edit(reply([{ name: A.n }, { name: B.n, weight: 80 }], '  '), r)
    expect(d.routines[0].name).toBe('Original')
    expect(d.routines[0].ex).toEqual([{ ...original, was: 0 }, { ...r.ex[1], weight: 80, was: 1 }])
    expect(r.ex[1].weight).toBe(50)
  })

  it('resets null fields and flattens a set plan to its working-row count', () => {
    const r = routine([cfg(A.id, { sets: 4, sg: 'pair', alternatives: [B.id], prog: 'linear', inc: 2.5,
      bodyweight: true, side: true, weight: 50, setPlan: [
        { setType: 'warmup', reps: 5 }, { setType: 'warmup', reps: 3 }, { reps: 8 }, { reps: 10 }
      ] }), cfg(B.id, { sg: 'pair' })])
    const [a] = edit(reply([{ name: A.n, alternatives: null, superset: null, sets: null,
      weight: null, prog: null, inc: null, bodyweight: null, side: null }, { name: B.n }]), r).routines[0].ex
    expect(a).toMatchObject({ id: A.id, was: 0, sets: 2, weight: 0 })
    for (const field of ['alternatives', 'sg', 'setPlan', 'prog', 'inc', 'bodyweight', 'side']) expect(a).not.toHaveProperty(field)
  })

  it('replaces an explicit set plan and rep pair without losing opaque config', () => {
    const original = cfg(A.id, { key: 'opaque', sets: 2, reps: 12, repsMin: 8, repsMax: 25,
      setPlan: [{ setType: 'warmup', reps: 5 }, { reps: 12 }] })
    const r = routine([original])
    const flat = edit(reply([{ name: A.n, sets: 4, reps: 6 }]), r).routines[0].ex[0]
    expect(flat).toMatchObject({ id: A.id, was: 0, key: 'opaque', sets: 4, reps: 6, repsMax: 25 })
    expect(flat).not.toHaveProperty('setPlan')
    expect(flat).not.toHaveProperty('repsMin')
    const planned = edit(reply([{ name: A.n, sets: [{ warmup: true, reps: 5 }, { repsMin: 6, repsMax: 8, weight: 70 }] }]), r).routines[0].ex[0]
    expect(planned).toMatchObject({ id: A.id, was: 0, key: 'opaque', sets: 2,
      setPlan: [{ setType: 'warmup', reps: 5 }, { reps: 8, repsMin: 6, weight: 70 }] })
  })

  it('uses the first reply routine and matches a custom name against its own entries case-insensitively', () => {
    registerCustom([custom])
    const r = routine([cfg(custom.id, { key: 'own' })])
    const raw = reply([{ name: custom.n.toUpperCase(), weight: 80 }], 'First')
    raw.routines.push({ name: 'Ignored', exercises: [{ name: A.n }] })
    const d = edit(raw, r)
    expect(d.routines).toHaveLength(1)
    expect(d.routines[0].name).toBe('First')
    expect(d.routines[0].ex).toEqual([{ ...r.ex[0], weight: 80, was: 0 }])
  })

  it('pairs repeated ids by occurrence and orders entries like the reply', () => {
    const r = routine([cfg(A.id, { sets: 3, reps: 5, key: 'first' }), cfg(B.id, { key: 'middle' }), cfg(A.id, { sets: 1, reps: 20, key: 'last' })])
    const ex = edit(reply([{ name: A.n, sets: 5 }, { name: A.n }, { name: B.n }]), r).routines[0].ex
    expect(ex).toEqual([{ ...r.ex[0], sets: 5, was: 0 }, { ...r.ex[2], was: 2 }, { ...r.ex[1], was: 1 }])
    expect(ex[0]).not.toHaveProperty('setPlan')
  })

  it('exposes removed entries through base, then commits without them', () => {
    const r = routine([cfg(A.id), cfg(B.id), cfg(C.id)])
    const d = edit(reply([{ name: A.n }, { name: C.n }]), r)
    expect(d.base).toEqual(r.ex)
    expect(d.routines[0].ex.map(e => e.was)).toEqual([0, 2])
    const s = { routines: [structuredClone(r)], customEx: [] }
    drafts.commitDraft(s, d, { kind: 'edit' })
    expect(s.routines[0].ex).toEqual([r.ex[0], r.ex[2]])
    expect(s.routines[0].ex.every(e => !('was' in e))).toBe(true)
  })

  it('adds a resolved exercise and resolves a pending custom while dropping an undecided one', () => {
    const r = routine([cfg(A.id)])
    const raw = reply([{ name: A.n }, { name: C.n, sets: 2, reps: 8, weight: 30 },
      { name: 'New Test Lift XYZ', sets: 4, reps: 6 }, { name: 'Drop Test Lift XYZ', sets: 2 }])
    const d = edit(raw, r)
    expect(d.routines[0].ex[1]).toMatchObject({ id: C.id, sets: 2, reps: 8, weight: 30 })
    expect(d.routines[0].ex[1]).not.toHaveProperty('was')
    expect(d.routines[0].ex[2]).toMatchObject({ pending: { name: 'New Test Lift XYZ', raw: raw.routines[0].exercises[2] }, sets: 4, reps: 6 })
    expect(d.routines[0].ex[2]).not.toHaveProperty('was')
    d.routines[0].ex[2].pending.create = true
    const s = { routines: [structuredClone(r)], customEx: [] }
    drafts.commitDraft(s, d, { kind: 'edit' })
    expect(s.customEx).toHaveLength(1)
    expect(s.routines[0].ex.map(e => e.id)).toEqual([A.id, C.id, s.customEx[0].id])
    expect(s.routines[0].ex[2]).not.toHaveProperty('pending')
  })

  it('replaces only the target routine in place, preserving plans and workout references', () => {
    const r = routine([cfg(A.id)])
    const s = state(structuredClone(r))
    const neighbors = [s.routines[0], s.routines[2]]
    const untouched = structuredClone({ week: s.week, plans: s.plans, activePlanId: s.activePlanId, workouts: s.workouts })
    const d = edit(reply([{ name: A.n, weight: 80 }], 'Renamed'), r)
    expect(drafts.commitDraft(s, d, { kind: 'edit' })).toEqual({ routineIds: [r.id] })
    expect(s.routines).toHaveLength(3)
    expect([s.routines[0], s.routines[2]]).toEqual(neighbors)
    expect(s.routines[1]).toEqual({ ...r, name: 'Renamed', ex: [{ ...r.ex[0], weight: 80 }] })
    expect({ week: s.week, plans: s.plans, activePlanId: s.activePlanId, workouts: s.workouts }).toEqual(untouched)
  })

  it('converts a reply in pounds into the target kilograms once', () => {
    const r = routine([cfg(A.id, { weight: 50 })])
    const d = edit(reply([{ name: A.n, weight: 176 }], 'Edited', { unit: 'lb' }), r, 'kg')
    expect(d.routines[0].ex[0].weight).toBeCloseTo(79.8, 1)
  })

  it('rejects malformed or non-routine replies', () => {
    const r = routine([cfg(A.id)])
    for (const raw of ['{', { routines: [] }, { opengym_plan: 1, routines: [] }, { opengym_routine: 1, routines: {} }]) {
      expect(() => edit(raw, r)).toThrow()
    }
  })
})

describe('edit review helpers', () => {
  it('tells new, changed and removed entries apart and restores a removed one in place', () => {
    const r = routine([cfg(A.id), cfg(B.id), cfg(C.id)])
    const d = edit(reply([{ name: A.n, weight: 60 }, { name: C.n }, { name: 'barbell full squat' }]), r)
    const [a, c] = d.routines[0].ex
    expect(drafts.editStatus(d, a)).toBe('changed')
    expect(drafts.editStatus(d, c)).toBe(null)
    expect(drafts.editStatus(d, d.routines[0].ex[2])).toBe('new')
    expect(drafts.removedOf(d).map(x => x.idx)).toEqual([1])
    drafts.restoreRemoved(d, 1)
    expect(d.routines[0].ex.map(e => e.was)).toEqual([0, 1, 2, undefined])
    expect(drafts.removedOf(d)).toEqual([])
  })
})

it('restoring a removed superset partner links it again', () => {
  const r = routine([cfg(A.id, { sg: 'g' }), cfg(B.id, { sg: 'g' }), cfg(C.id)])
  const d = edit(reply([{ name: A.n }, { name: C.n }]), r)
  expect(d.routines[0].ex[0].sg).toBeUndefined()
  drafts.restoreRemoved(d, 1)
  expect(d.routines[0].ex.map(e => e.sg)).toEqual(['g', 'g', undefined])
  expect(d.routines[0].ex.map(e => drafts.editStatus(d, e))).toEqual([null, null, null])
})

it('reads a reply wrapped in a markdown fence and rejects non-JSON with a message', () => {
  const r = routine([cfg(A.id)])
  const text = 'Here you go:\n```json\n' + JSON.stringify(reply([{ name: A.n, weight: 80 }])) + '\n```'
  expect(edit(text, r).routines[0].ex[0].weight).toBe(80)
  expect(() => edit('not json', r)).toThrow(/JSON/)
})

describe('F5 review fixes', () => {
  const commit = (r, d) => { const s = { routines: [structuredClone(r)], customEx: [] }; drafts.commitDraft(s, d, { kind: 'edit' }); return s.routines[0] }
  it('a reply without an exercises list keeps every exercise', () => {
    const r = routine([cfg(A.id)])
    expect(commit(r, edit({ opengym_routine: 1, routines: [{ name: 'Renamed' }] }, r)).ex).toEqual(r.ex)
  })
  it('a new superset label never joins a kept group', () => {
    const r = routine([cfg(A.id, { sg: 'sg0-A' }), cfg(B.id, { sg: 'sg0-A' }), cfg(C.id), cfg(C.id, { reps: 5 })])
    const d = edit(reply([{ name: A.n }, { name: B.n }, { name: C.n, superset: 'A' }, { name: C.n, superset: 'A' }]), r)
    const sg = d.routines[0].ex.map(e => e.sg)
    expect(sg[0]).toBe(sg[1])
    expect(sg[2]).toBe(sg[3])
    expect(sg[2]).not.toBe(sg[0])
  })
  it('clearing only repsMin keeps the top; side:false turns per-side off', () => {
    const r = routine([cfg(A.id, { reps: 12, repsMin: 8, side: true })])
    const e = edit(reply([{ name: A.n, repsMin: null, side: false }]), r).routines[0].ex[0]
    expect(e.reps).toBe(12)
    expect(e.repsMin).toBeUndefined()
    expect(e.side).toBeUndefined()
  })
  it('switching to cardio keeps the explicit mode; a reply without unit is in the user unit', () => {
    const r = routine([cfg(A.id)])
    const e = edit(reply([{ name: A.n, mode: 'cardio', minutes: 20, speed: 8 }]), r).routines[0].ex[0]
    expect(e.mode).toBe('cardio')
    const lb = edit({ opengym_routine: 1, routines: [{ exercises: [{ name: A.n, weight: 110 }] }] }, r, 'lb').routines[0].ex[0]
    expect(lb.weight).toBe(110)
  })
  it('converts an increment with the weight unit and lifts a stale bodyweight ceiling', () => {
    const r = routine([cfg(A.id, { weight: 0, reps: 10, repsMax: 12, bodyweight: true })])
    const e = edit({ opengym_routine: 1, unit: 'lb', routines: [{ exercises: [{ name: A.n, reps: 15, inc: 5 }] }] }, r, 'kg').routines[0].ex[0]
    expect(e.inc).toBeCloseTo(2.3, 1)
    expect(e.repsMax).toBe(15)
  })
})
