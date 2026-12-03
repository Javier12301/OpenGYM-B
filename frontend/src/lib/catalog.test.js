import { describe, it, expect } from 'vitest'
import { isFav, toggleFav, normalizeAliases, aliasesOf, setAliases, usageOf, rankExercises } from './catalog.js'
import { EXDB, EXIDX } from './exercises.js'
import { merge3 } from './sync-merge.js'

const ids = list => list.map(e => e.id)

describe('favourites', () => {
  it('toggle on and off as a map; old profiles have none', () => {
    const s = {}
    expect(isFav(s, '0025')).toBe(false)
    expect(toggleFav(s, '0025')).toBe(true)
    expect(s.favEx).toEqual({ '0025': 1 })
    expect(toggleFav(s, '0025')).toBe(false)
    expect(s.favEx).toEqual({})
  })
  it('two devices starring different exercises keep both', () => {
    const b = { favEx: {} }
    expect(merge3(b, { favEx: { a: 1 } }, { favEx: { b: 1 } }).state.favEx).toEqual({ a: 1, b: 1 })
  })
})

describe('aliases', () => {
  it('normalise: split, trim, dedupe case-insensitively, bound', () => {
    expect(normalizeAliases(' jalón , Jalón,polea\n\n')).toEqual(['jalón', 'polea'])
    expect(normalizeAliases(Array.from({ length: 30 }, (_, i) => 'n' + i))).toHaveLength(10)
    expect(normalizeAliases(42)).toEqual([])
  })
  it('set and read per exercise; empty removes the key', () => {
    const s = {}
    setAliases(s, '0025', 'press plano')
    expect(aliasesOf(s, '0025')).toEqual(['press plano'])
    setAliases(s, '0025', '')
    expect(s.exAlias).toEqual({})
  })
})

describe('usageOf', () => {
  it('counts routines and workouts and keeps the latest workout time', () => {
    const S = { routines: [{ ex: [{ id: 'a' }] }], workouts: [{ start: 100, entries: [{ id: 'a' }] }, { d: '2026-01-02', entries: [{ id: 'a' }, { id: 'b' }] }] }
    const u = usageOf(S)
    expect(u.a.n).toBe(3)
    expect(u.a.last).toBe(Date.parse('2026-01-02T12:00:00'))
    expect(u.b).toEqual({ n: 1, last: Date.parse('2026-01-02T12:00:00') })
  })
})

describe('rankExercises', () => {
  const S0 = { routines: [], workouts: [] }
  it('an alias finds an exercise its own names never would', () => {
    const S = { ...S0, exAlias: { '2330': ['jalón gironda'] } }
    expect(ids(rankExercises(EXDB, S, 'gironda'))).toContain('2330')
    expect(ids(rankExercises(EXDB, S, 'jalón gironda'))[0]).toBe('2330')
  })
  it('the exact name comes before names that only contain the words', () => {
    const r = ids(rankExercises(EXDB, S0, 'barbell bench press'))
    expect(r[0]).toBe('0025')
  })
  it('favourites, then the most recently used, then the rest', () => {
    const S = { routines: [], favEx: { '1459': 1 },
      workouts: [{ start: 1, entries: [{ id: '0818' }] }, { start: 2, entries: [{ id: '0673' }] }] }
    const r = ids(rankExercises(EXDB, S, ''))
    expect(r.slice(0, 3)).toEqual(['1459', '0673', '0818'])
    expect(r).toHaveLength(EXDB.length)
  })
  it('within your own exercises the closer match still wins', () => {
    const S = { routines: [], workouts: [{ start: 5, entries: [{ id: '1459' }] }, { start: 1, entries: [{ id: '0085' }] }] }
    const r = ids(rankExercises(EXDB, S, 'barbell romanian deadlift'))
    expect(r[0]).toBe('0085')
  })
  it('an empty search keeps the incoming order for the rest', () => {
    const r = rankExercises(EXDB.slice(0, 5), S0, '')
    expect(ids(r)).toEqual(ids(EXDB.slice(0, 5)))
    expect(EXIDX['0025']).toBeTruthy()
  })
})

import { GEAR, hasGearProfile, gearOK, toggleGear } from './catalog.js'
describe('equipment profile', () => {
  const ex = eq => ({ id: 'x', eq })
  it('no profile means everything', () => {
    expect(hasGearProfile({})).toBe(false)
    expect(gearOK({}, ex('barbell'))).toBe(true)
  })
  it('the first toggle starts from everything and removes one', () => {
    const s = {}
    toggleGear(s, 'barbell')
    expect(s.gear).toHaveLength(GEAR.length - 1)
    expect(gearOK(s, ex('barbell'))).toBe(false)
    expect(gearOK(s, ex('dumbbell'))).toBe(true)
    toggleGear(s, 'barbell')
    expect(gearOK(s, ex('barbell'))).toBe(true)
  })
  it('body weight and your own exercises are never gated', () => {
    const s = { gear: [] }
    expect(gearOK(s, ex('body weight'))).toBe(true)
    expect(gearOK(s, { id: 'c1', eq: 'custom', custom: true })).toBe(true)
    expect(GEAR).not.toContain('body weight')
  })
})

import { suggestAlternatives } from './catalog.js'
describe('suggestAlternatives', () => {
  const S0 = { routines: [], workouts: [] }
  const bench = EXIDX['0025']
  it('same target muscle, closest movement first, never the exercise itself', () => {
    const alts = suggestAlternatives(S0, bench)
    expect(alts).toHaveLength(4)
    expect(alts.every(a => a.tg === 'pectorals' && a.id !== '0025')).toBe(true)
    expect(alts[0].n).toMatch(/bench press/)
  })
  it('respects the equipment profile and the excluded ids', () => {
    const S = { ...S0, gear: ['cable'] }
    const alts = suggestAlternatives(S, bench, ['x'])
    expect(alts.every(a => ['cable', 'body weight'].includes(a.eq) || a.custom)).toBe(true)
  })
  it('the ones you already use come first', () => {
    const used = EXDB.find(e => e.tg === 'pectorals' && e.id !== '0025' && !/bench press/.test(e.n))
    const S = { routines: [{ ex: [{ id: used.id }] }], workouts: [] }
    expect(suggestAlternatives(S, bench)[0].id).toBe(used.id)
  })
  it('nothing for an exercise without a target muscle', () => {
    expect(suggestAlternatives(S0, { id: 'c', n: 'x', custom: true })).toEqual([])
  })
})

describe('Codex review (Fase 4): search', () => {
  it('a query mixing your name and the real one finds it', () => {
    const S = { exAlias: { '2330': ['gironda'] }, routines: [], workouts: [] }
    expect(rankExercises(EXDB, S, 'gironda cable').map(e => e.id)).toContain('2330')
  })
  it('ranking the whole catalogue per keystroke stays fast once warm', () => {
    const S = { routines: [], workouts: [] }
    rankExercises(EXDB, S, 'p')
    const t0 = performance.now()
    for (let i = 0; i < 5; i++) rankExercises(EXDB, S, 'p')
    expect((performance.now() - t0) / 5).toBeLessThan(40)
  })
})
