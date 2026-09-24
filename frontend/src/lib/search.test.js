import { describe, it, expect } from 'vitest'
import { matchesExerciseQuery } from './search.js'
import { EXIDX, allExercises } from './exercises.js'
import { commitDraft, draftFromImport } from './draft.js'

const ex = (o) => ({ id: 'x', n: 'test', bp: '', tg: '', eq: '', ...o })

describe('matchesExerciseQuery — null safety', () => {
  // The shapes that used to take the app down through the ErrorBoundary.
  it('survives a record with no tg', () => {
    expect(() => matchesExerciseQuery({ id: 'c1', n: 'my lift', bp: 'chest' }, 'p')).not.toThrow()
  })
  it('survives a record with no eq', () => {
    expect(() => matchesExerciseQuery({ id: 'c1', n: 'my lift', tg: 'abs' }, 'pol')).not.toThrow()
  })
  it('survives explicit nulls and undefineds', () => {
    const bad = { id: 'c1', n: 'my lift', bp: null, tg: undefined, eq: null, desc: null }
    expect(() => matchesExerciseQuery(bad, 'press')).not.toThrow()
    expect(matchesExerciseQuery(bad, 'lift')).toBe(true)
  })
  it('does not throw on a null or non-object record', () => {
    expect(matchesExerciseQuery(null, 'p')).toBe(false)
    expect(matchesExerciseQuery(undefined, 'p')).toBe(false)
  })
  it('matches nothing into everything for an empty query', () => {
    expect(matchesExerciseQuery(ex({ n: 'anything' }), '')).toBe(true)
    expect(matchesExerciseQuery(ex({ n: 'anything' }), '   ')).toBe(true)
  })
})

describe('matchesExerciseQuery — the real application path', () => {
  // Not a hand-built record: this is exactly what importing a plan file writes into S.customEx when a
  // shared plan is imported, which is the path that produced the crash.
  const bundle = {
    opengym_plan: 1,
    routines: [{ id: 'r1', name: 'Shared', ex: [{ id: 'k1', sets: 3, reps: 10 }] }],
    customEx: [{ id: 'k1', n: 'machine chest xyz', bp: 'chest' }],
    week: {},
  }
  const merged = () => {
    const s = { routines: [], customEx: [], week: {} }
    commitDraft(s, draftFromImport(bundle))
    return s
  }

  it('a plan-file import writes a searchable record (tg/eq present)', () => {
    const c = merged().customEx[0]
    expect(c.tg).toBeDefined()
    expect(c.eq).toBeDefined()
  })

  it('every progressive prefix of a search is safe over the merged catalogue', () => {
    const S = merged()
    const list = allExercises(S)
    for (const q of ['p', 'po', 'pol', 'polea', 'press', 'tríceps', 'machine', 'zzzznope', '']) {
      expect(() => list.filter(e => matchesExerciseQuery(e, q))).not.toThrow()
    }
  })

  it('finds the imported custom by name', () => {
    const S = merged()
    const hits = allExercises(S).filter(e => matchesExerciseQuery(e, 'machine chest'))
    expect(hits.some(e => e.n === 'machine chest xyz')).toBe(true)
  })
})

describe('matchesExerciseQuery — matching behaviour', () => {
  const bench = EXIDX['0025'] || { id: 'b', n: 'barbell bench press', bp: 'chest', tg: 'pectorals', eq: 'barbell' }

  it('is case-insensitive', () => {
    expect(matchesExerciseQuery(ex({ n: 'Barbell Bench Press' }), 'BENCH')).toBe(true)
  })
  it('is accent-insensitive both ways', () => {
    expect(matchesExerciseQuery(ex({ n: 'triceps pushdown' }), 'tríceps')).toBe(true)
  })
  it('requires every word of the query (AND, not OR)', () => {
    const e = ex({ n: 'triceps pushdown', eq: 'cable' })
    expect(matchesExerciseQuery(e, 'cable triceps')).toBe(true)
    expect(matchesExerciseQuery(e, 'cable squat')).toBe(false)
  })
  it('matches on equipment and target, not just the name', () => {
    expect(matchesExerciseQuery(ex({ n: 'foo', eq: 'kettlebell' }), 'kettlebell')).toBe(true)
    expect(matchesExerciseQuery(ex({ n: 'foo', tg: 'abs' }), 'abs')).toBe(true)
  })
  it('matches on description when there is one', () => {
    expect(matchesExerciseQuery(ex({ n: 'foo', desc: 'my own shoulder thing' }), 'shoulder')).toBe(true)
  })
  it('returns false for text that is nowhere', () => {
    expect(matchesExerciseQuery(ex({ n: 'barbell squat' }), 'zzzznope')).toBe(false)
  })
})

describe('matchesExerciseQuery — Spanish queries reach English records', () => {
  const cases = [
    ['jalón', { n: 'cable pulldown', eq: 'cable' }],
    ['sentadilla', { n: 'barbell squat', eq: 'barbell' }],
    ['mancuerna', { n: 'dumbbell curl', eq: 'dumbbell' }],
    ['polea triceps', { n: 'triceps pushdown', eq: 'cable' }],
    ['peso muerto', { n: 'barbell deadlift', eq: 'barbell' }],
  ]
  for (const [q, rec] of cases) {
    it(`"${q}" finds ${rec.n}`, () => {
      expect(matchesExerciseQuery(ex(rec), q)).toBe(true)
    })
  }
})

describe('esToEn — the connective is optional', () => {
  // E26: people type "press banca", not "press de banca".
  const cases = [
    ['press banca', { n: 'barbell bench press', eq: 'barbell' }],
    ['press de banca', { n: 'barbell bench press', eq: 'barbell' }],
    ['jalon pecho', { n: 'cable lat pulldown', eq: 'cable' }],
    ['extension triceps', { n: 'cable triceps extension', eq: 'cable' }],
    ['elevacion gemelos', { n: 'standing calf raise', eq: 'barbell' }],
    ['encogimiento hombros', { n: 'barbell shrug', eq: 'barbell' }],
  ]
  for (const [q, rec] of cases) {
    it(`"${q}" finds ${rec.n}`, () => {
      expect(matchesExerciseQuery(ex(rec), q)).toBe(true)
    })
  }
})
