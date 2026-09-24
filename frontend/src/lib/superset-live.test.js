import { describe, expect, it } from 'vitest'
import { regroupEntries, ungroupEntry, saveStructure } from './history.js'
import { migratePlans } from './plans.js'

const set = done => ({ w: 50, r: 10, done })
const entry = (id, slotKey, sets = [set(false), set(false)], extra = {}) => ({ id, ...(slotKey ? { slotKey } : {}), sets, ...extra })
const ids = a => a.entries.map(e => e.id)
const groups = a => a.entries.map(e => e.sg || null)

describe('regroupEntries', () => {
  it('pulls non-adjacent pending entries together where the first stands, keeping sets and cur', () => {
    const logged = [set(true), set(false)]
    const a = { cur: 3, entries: [entry('ext', 'k1', logged), entry('press', 'k2'), entry('curl', 'k3'), entry('add', 'k4')] }
    const cur = a.entries[3]
    expect(regroupEntries(a, [0, 2])).toBe(true)
    expect(ids(a)).toEqual(['ext', 'curl', 'press', 'add'])
    expect(a.entries[0].sg).toBeTruthy()
    expect(a.entries[0].sg).toBe(a.entries[1].sg)
    expect(a.entries[0].sets).toBe(logged)
    expect(a.entries[a.cur]).toBe(cur)
  })
  it('builds a tri-set and refuses a finished entry or a single pick', () => {
    const a = { cur: 0, entries: [entry('a'), entry('b'), entry('c'), entry('d', null, [set(true)])] }
    expect(regroupEntries(a, [1])).toBe(false)
    expect(regroupEntries(a, [0, 3])).toBe(false)
    expect(groups(a)).toEqual([null, null, null, null])
    expect(regroupEntries(a, [2, 0, 1])).toBe(true)
    expect(new Set(groups(a).slice(0, 3)).size).toBe(1)
  })
  it('moving one member out of a pair drops the partner lonely sg', () => {
    const a = { cur: 0, entries: [entry('a', null, undefined, { sg: 'g' }), entry('b', null, undefined, { sg: 'g' }), entry('c')] }
    regroupEntries(a, [1, 2])
    expect(ids(a)).toEqual(['a', 'b', 'c'])
    expect(a.entries[0].sg).toBeUndefined()
    expect(a.entries[1].sg).toBe(a.entries[2].sg)
  })
})

describe('ungroupEntry', () => {
  it('takes a middle member out after the group so the rest stay together', () => {
    const a = { cur: 1, entries: ['a', 'b', 'c', 'd'].map((id, i) => entry(id, null, undefined, i < 3 ? { sg: 'g' } : {})) }
    const cur = a.entries[1]
    expect(ungroupEntry(a, 1)).toBe(true)
    expect(ids(a)).toEqual(['a', 'c', 'b', 'd'])
    expect(groups(a)).toEqual(['g', 'g', null, null])
    expect(a.entries[a.cur]).toBe(cur)
    expect(ungroupEntry(a, 3)).toBe(false)
  })
})

describe('saveStructure', () => {
  it('maps by slot key so a repeated exercise keeps its own slot, and reports what it could not place', () => {
    const routine = { ex: [
      { id: 'squat', key: 'k1', sets: 5 }, { id: 'curl', key: 'k2' }, { id: 'squat', key: 'k3', sets: 1 }, { id: 'calf', key: 'k4' }
    ] }
    const a = { cur: 0, entries: [entry('squat', 'k1'), entry('squat', 'k3'), entry('curl', 'k2'), entry('calf', 'k4'), entry('abs', null)] }
    regroupEntries(a, [1, 3])   // back-off squat + calf
    const res = saveStructure(routine, a.entries)
    expect(routine.ex.map(e => e.key)).toEqual(['k1', 'k3', 'k4', 'k2'])
    expect(routine.ex[1].sets).toBe(1)
    expect(routine.ex[1].sg).toBeTruthy()
    expect(routine.ex[1].sg).toBe(routine.ex[2].sg)
    expect(routine.ex[0].sg).toBeUndefined()
    expect(res.missing.map(e => e.id)).toEqual(['abs'])
  })
  it('a slot that no longer exists is reported, not invented', () => {
    const routine = { ex: [{ id: 'a', key: 'k1' }] }
    const res = saveStructure(routine, [entry('a', 'k1'), entry('b', 'gone')])
    expect(routine.ex).toEqual([{ id: 'a', key: 'k1' }])
    expect(res.missing.map(e => e.id)).toEqual(['b'])
  })
})

describe('slot keys', () => {
  it('are assigned once and kept', () => {
    const S = { routines: [{ id: 'r', ex: [{ id: 'a' }, { id: 'a' }] }] }
    migratePlans(S)
    const keys = S.routines[0].ex.map(e => e.key)
    expect(keys[0]).toBeTruthy()
    expect(keys[0]).not.toBe(keys[1])
    migratePlans(S)
    expect(S.routines[0].ex.map(e => e.key)).toEqual(keys)
  })
})

describe('F6 review fixes', () => {
  it('pulling one member into a new pair does not cut its old group in two', () => {
    const a = { cur: 0, entries: [...['a', 'b', 'c', 'd', 'e'].map(id => entry(id, null, undefined, { sg: 'old' })), entry('x')] }
    regroupEntries(a, [2, 5])
    expect(ids(a)).toEqual(['a', 'b', 'd', 'e', 'c', 'x'])
    expect(groups(a).slice(0, 4)).toEqual(['old', 'old', 'old', 'old'])
    expect(a.entries[4].sg).toBe(a.entries[5].sg)
  })
  it('a saved superset stays together around a slot the workout did not have', () => {
    const routine = { ex: [{ id: 'A', key: 'a' }, { id: 'B', key: 'b' }, { id: 'C', key: 'c' }] }
    const res = saveStructure(routine, [entry('A', 'a', undefined, { sg: 'live' }), entry('C', 'c', undefined, { sg: 'live' })])
    expect(routine.ex.map(e => e.key)).toEqual(['a', 'c', 'b'])
    expect(routine.ex[0].sg).toBeTruthy()
    expect(routine.ex[0].sg).toBe(routine.ex[1].sg)
    expect(res.saved).toBe(2)
  })
  it('keys an unkeyed slot the same way twice, so a copy synced without keys maps again', () => {
    const mk = () => ({ routines: [{ id: 'r', ex: [{ id: 'a' }, { id: 'b' }] }] })
    const s1 = mk(), s2 = mk()
    migratePlans(s1); migratePlans(s2)
    expect(s2.routines[0].ex.map(e => e.key)).toEqual(s1.routines[0].ex.map(e => e.key))
  })
})
