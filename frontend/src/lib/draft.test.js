import { describe, expect, it } from 'vitest'
import { draftFromImport, pendingCount, commitDraft } from './draft.js'
import { matchExercise } from './import-csv.js'
import { buildPlanBundle } from './plan-share.js'
import { migratePlans } from './plans.js'

const BENCH = 'dumbbell incline bench press'
const EXTENSION = 'lever leg extension'
const CURL = 'lever seated leg curl'
const UNKNOWN = 'Machine Chest XYZ'
const exercise = (name = BENCH, extra = {}) => ({ name, sets: 4, repsMin: 8, repsMax: 12, weight: 25, ...extra })
const routine = (name, exercises, days = [1]) => ({ name, days, exercises })
const llm = (routines, extra = {}) => ({ opengym_routine: 1, name: 'Shared week', unit: 'kg', routines, ...extra })
const state = () => {
  const s = {
    routines: [{ id: 'old', name: 'Existing', ex: [] }], customEx: [],
    week: { 0: 'old', 1: 'old', 2: 'old', 5: 'old' }, dayPlan: { '2026-09-25': 'old' }
  }
  migratePlans(s)
  s.plans.push({ id: 'other', name: 'Other', week: { 1: 'old', 6: 'old' } })
  return s
}

describe('draftFromImport', () => {
  it('preserves old LLM exercise configs and converts units without mutating the input', () => {
    const raw = llm([routine('Push', [exercise(), exercise(EXTENSION)], [6, 1, 6, -1, 7])], { unit: 'lb' })
    const before = structuredClone(raw)
    const draft = draftFromImport(raw, 'kg')
    expect(draft).toMatchObject({ kind: 'routine', name: 'Shared week', unit: 'lb', customEx: [], dropped: 0 })
    expect(draft.routines).toHaveLength(1)
    expect(draft.routines[0]).toMatchObject({ include: true, name: 'Push', days: [1, 6] })
    expect(typeof draft.routines[0].key).toBe('string')
    // The exact config the importer has always produced: 25 lb converted once, `reps` the top.
    expect(draft.routines[0].ex).toEqual([
      { id: matchExercise(BENCH), sets: 4, mode: 'reps', reps: 12, repsMin: 8, weight: 11.3 },
      { id: matchExercise(EXTENSION), sets: 4, mode: 'reps', reps: 12, repsMin: 8, weight: 11.3 }
    ])
    expect(raw).toEqual(before)
  })

  it('keeps an unresolved main at its original index with parsed config and raw input', () => {
    const missing = exercise(UNKNOWN, { sets: 2 })
    const draft = draftFromImport(JSON.stringify(llm([routine('Push', [exercise(), missing, exercise(EXTENSION)])])))
    const entries = draft.routines[0].ex
    expect(entries).toHaveLength(3)
    expect(entries[0].id).toBe(matchExercise(BENCH))
    expect(entries[1]).toMatchObject({ sets: 2, mode: 'reps', reps: 12, repsMin: 8, weight: 25, pending: { name: UNKNOWN, raw: missing } })
    expect(entries[1]).not.toHaveProperty('id')
    expect(entries[2].id).toBe(matchExercise(EXTENSION))
  })

  it('groups only consecutive equal superset labels and leaves singletons ungrouped', () => {
    const ex = [
      exercise(BENCH, { superset: 'A' }), exercise(EXTENSION, { superset: 'A' }),
      exercise(CURL, { superset: 'B' }), exercise(BENCH, { superset: 'B' }),
      exercise(EXTENSION, { superset: 'A' })
    ]
    const entries = draftFromImport(llm([routine('Mix', ex)])).routines[0].ex
    expect(entries[0].sg).toBeTruthy()
    expect(entries[1].sg).toBe(entries[0].sg)
    expect(entries[2].sg).toBeTruthy()
    expect(entries[3].sg).toBe(entries[2].sg)
    expect(entries[2].sg).not.toBe(entries[0].sg)
    expect(entries[4]).not.toHaveProperty('sg')
  })

  it('keeps resolved and unresolved alternatives in order, without duplicate or self ids', () => {
    const names = [EXTENSION, UNKNOWN, EXTENSION, BENCH, CURL]
    const draft = draftFromImport(llm([routine('Mix', [exercise(BENCH, { alternatives: names }), exercise(UNKNOWN, { alternatives: [CURL, 'Unknown Alt XYZ'] })])]))
    const [main, pending] = draft.routines[0].ex
    const ids = [EXTENSION, CURL].map(matchExercise)
    expect(main.alternatives).toEqual([ids[0], { name: UNKNOWN }, ids[1]])
    expect(pending.alternatives).toEqual([ids[1], { name: 'Unknown Alt XYZ' }])
  })

  it('reads plan days from week, carries customs, and counts dropped unknown ids', () => {
    const raw = {
      opengym_plan: 1, name: 'Shared plan', week: { 6: 'source', 1: 'source', 0: 'source', 3: 'other' },
      customEx: [{ id: 'source-custom', n: 'my lift', bp: 'chest' }],
      routines: [
        { id: 'source', name: 'Push', ex: [{ id: 'source-custom', sets: 3 }, { id: 'missing-id', sets: 2 }] },
        { id: 'other', name: 'Pull', ex: [] }
      ]
    }
    const draft = draftFromImport(raw)
    expect(draft).toMatchObject({ kind: 'plan', name: 'Shared plan', customEx: raw.customEx, dropped: 1 })
    expect(draft.routines.map(r => r.days)).toEqual([[0, 1, 6], [3]])
    expect(new Set(draft.routines.map(r => r.key)).size).toBe(2)
    expect(draft.routines[0].ex).toEqual([{ id: 'source-custom', sets: 3 }])
  })

  it('throws on input that is neither format', () => {
    for (const raw of ['{', { routines: [] }, { opengym_routine: 1, routines: {} }]) expect(() => draftFromImport(raw)).toThrow()
  })
})

describe('pendingCount', () => {
  it('counts undecided main and alternatives only in included routines', () => {
    const draft = draftFromImport(llm([
      routine('Keep', [exercise(UNKNOWN, { alternatives: ['Unknown Alt XYZ', 'Another Unknown XYZ'] })]),
      routine('Skip', [exercise('Unknown Skip XYZ')])
    ]))
    expect(pendingCount(draft)).toBe(4)
    draft.routines[1].include = false
    draft.routines[0].ex[0].pending.create = true
    draft.routines[0].ex[0].alternatives[0].create = true
    expect(pendingCount(draft)).toBe(1)
  })
})

describe('commitDraft', () => {
  it('appends fresh routines to the library without changing calendars or plans', () => {
    const s = state()
    const before = structuredClone({ week: s.week, plans: s.plans, activePlanId: s.activePlanId, dayPlan: s.dayPlan })
    const draft = draftFromImport(llm([routine('Push', [exercise()], [1, 2])]))
    const result = commitDraft(s, draft, { kind: 'library' })
    expect(result.routineIds).toHaveLength(1)
    expect(s.routines).toHaveLength(2)
    expect(result.routineIds[0]).toBe(s.routines[1].id)
    expect(s.routines[1].id).not.toBe('old')
    expect(s.routines[1].name).toBe('Push')
    expect({ week: s.week, plans: s.plans, activePlanId: s.activePlanId, dayPlan: s.dayPlan }).toEqual(before)
  })

  it('changes only selected weekdays in the active plan', () => {
    const s = state()
    const other = structuredClone(s.plans[1])
    const draft = draftFromImport(llm([routine('Push', [exercise()], [1, 2])]))
    draft.routines[0].days = [2, 4]
    const { routineIds } = commitDraft(s, draft, { kind: 'plan' })
    expect(s.plans[0].week).toEqual({ 0: 'old', 1: 'old', 2: routineIds[0], 4: routineIds[0], 5: 'old' })
    expect(s.plans[1]).toEqual(other)
    expect(s.activePlanId).toBe(s.plans[0].id)
  })

  it.each([false, true])('creates a separate plan with activate=%s', (activate) => {
    const s = state()
    const before = structuredClone(s.plans)
    const active = s.activePlanId
    const draft = draftFromImport(llm([routine('Push', [exercise()], [1, 4])]))
    const result = commitDraft(s, draft, { kind: 'newPlan', planName: 'Fresh', activate })
    expect(s.plans.slice(0, 2)).toEqual(before)
    expect(s.plans[2]).toMatchObject({ id: result.planId, name: 'Fresh', week: { 1: result.routineIds[0], 4: result.routineIds[0] } })
    expect(s.plans[2].week).toEqual({ 1: result.routineIds[0], 4: result.routineIds[0] })
    expect(s.activePlanId).toBe(activate ? result.planId : active)
  })

  it('does not write excluded routines', () => {
    const s = state()
    const draft = draftFromImport(llm([routine('Keep', [exercise()]), routine('Skip', [exercise(EXTENSION)])]))
    draft.routines[1].include = false
    const { routineIds } = commitDraft(s, draft, { kind: 'library' })
    expect(routineIds).toHaveLength(1)
    expect(s.routines.map(r => r.name)).toEqual(['Existing', 'Keep'])
  })

  it('creates one custom for duplicate pending names and reuses a pre-existing custom', () => {
    const s = state()
    const draft = draftFromImport(llm([routine('Custom', [exercise(UNKNOWN), exercise(UNKNOWN.toLowerCase())])]))
    draft.routines[0].ex.forEach(e => { e.pending.create = true })
    commitDraft(s, draft, { kind: 'library' })
    expect(s.customEx).toHaveLength(1)
    expect(s.customEx[0]).toMatchObject({ n: UNKNOWN.toLowerCase(), tg: '', eq: 'custom', custom: true })
    expect(typeof s.customEx[0].bp).toBe('string')
    expect(s.routines[1].ex.map(e => e.id)).toEqual([s.customEx[0].id, s.customEx[0].id])

    const next = draftFromImport(llm([routine('Again', [exercise(UNKNOWN)])]))
    next.routines[0].ex[0].pending.create = true
    commitDraft(s, next, { kind: 'library' })
    expect(s.customEx).toHaveLength(1)
    expect(s.routines[2].ex[0].id).toBe(s.customEx[0].id)
  })

  it('drops undecided mains, removes lonely superset labels and writes no pending keys', () => {
    const s = state()
    const draft = draftFromImport(llm([routine('Pair', [exercise(BENCH, { superset: 'A' }), exercise(UNKNOWN, { superset: 'A' })])]))
    expect(draft.routines[0].ex[0].sg).toBeTruthy()
    commitDraft(s, draft, { kind: 'library' })
    expect(s.routines[1].ex).toHaveLength(1)
    expect(s.routines[1].ex[0]).not.toHaveProperty('sg')
    expect(s.routines[1].ex[0]).not.toHaveProperty('pending')
  })

  it('creates chosen alternative customs and drops undecided alternatives', () => {
    const s = state()
    const draft = draftFromImport(llm([routine('Alt', [exercise(BENCH, { alternatives: [UNKNOWN, 'Unknown Alt XYZ'] })])]))
    draft.routines[0].ex[0].alternatives[0].create = true
    commitDraft(s, draft, { kind: 'library' })
    expect(s.customEx).toHaveLength(1)
    expect(s.routines[1].ex[0].alternatives).toEqual([s.customEx[0].id])
    expect(s.routines[1].ex[0]).not.toHaveProperty('pending')
  })

  it('remaps plan-file customs to an existing exercise with the same name and body part', () => {
    const s = state()
    s.customEx.push({ id: 'existing-custom', n: 'my lift', bp: 'chest', tg: '', eq: 'custom', custom: true })
    const raw = {
      opengym_plan: 1, name: 'Shared', week: { 1: 'source' },
      customEx: [{ id: 'source-custom', n: 'My Lift', bp: 'chest' }],
      routines: [{ id: 'source', name: 'Shared routine', ex: [{ id: 'source-custom', sets: 3, alternatives: ['source-custom'] }] }]
    }
    const draft = draftFromImport(raw)
    commitDraft(s, draft, { kind: 'library' })
    expect(s.customEx).toHaveLength(1)
    expect(s.routines[1].ex[0]).toMatchObject({ id: 'existing-custom' })
    // Remapped onto itself, so it is no longer an alternative to anything.
    expect(s.routines[1].ex[0]).not.toHaveProperty('alternatives')
  })
})

describe('commitDraft collections', () => {
  it('files imported routines under the file name unless the draft says otherwise', () => {
    const s = state()
    const draft = draftFromImport(llm([routine('Push', [exercise()]), routine('Pull', [exercise(CURL)])]))
    draft.routines[1].group = ''
    commitDraft(s, draft, { kind: 'library' })
    expect(s.routines[1].group).toBe('Shared week')
    expect(s.routines[2]).not.toHaveProperty('group')
  })

  it('keeps the collection through a plan file round trip', () => {
    const src = state()
    src.routines[0].group = 'Básico'
    src.routines[0].ex = [{ id: matchExercise(BENCH), sets: 3, reps: 10 }]
    const s = state()
    commitDraft(s, draftFromImport(buildPlanBundle(src, 'Mine')), { kind: 'library' })
    expect(s.routines[1].group).toBe('Básico')
  })
})

describe('review findings (F1-F2)', () => {
  it('gives a weekday claimed by two routines to the later one before anything is committed', () => {
    const draft = draftFromImport(llm([routine('A', [exercise()], [1, 3]), routine('B', [exercise(CURL)], [1])]))
    expect(draft.routines.map(r => r.days)).toEqual([[3], [1]])
  })

  it('keeps no alternatives on cardio exercises', () => {
    const draft = draftFromImport(llm([routine('Run', [{ name: 'stationary bike walk', mode: 'cardio', minutes: 20, alternatives: ['Unknown Alt XYZ'] }])]))
    expect(draft.routines[0].ex[0]).not.toHaveProperty('alternatives')
  })

  it('makes a carried cardio custom explicit and imports only customs used by included routines', () => {
    const raw = {
      opengym_plan: 1, name: 'Shared', week: {},
      customEx: [{ id: 'k-run', n: 'my run', bp: 'cardio' }, { id: 'k-lift', n: 'my lift', bp: 'chest' }],
      routines: [
        { id: 'a', name: 'Cardio', ex: [{ id: 'k-run', sets: 1, min: 20, speed: 8 }] },
        { id: 'b', name: 'Lift', ex: [{ id: 'k-lift', sets: 3, reps: 8 }] }
      ]
    }
    const draft = draftFromImport(raw)
    expect(draft.routines[0].ex[0]).toMatchObject({ mode: 'cardio', min: 20, speed: 8 })
    draft.routines[1].include = false
    const s = state()
    commitDraft(s, draft, { kind: 'library' })
    expect(s.customEx.map(c => c.n)).toEqual(['my run'])
  })
})

describe('final review fixes', () => {
  it('a plan file lands in the collection chosen on review, without the sender slot keys', () => {
    const src = state()
    src.routines[0].group = 'Sender Folder'
    src.routines[0].ex = [{ id: matchExercise(BENCH), sets: 3, reps: 10, key: 'sender-slot' }]
    const bundle = buildPlanBundle(src, 'Mine')
    bundle.routines[0].ex[0].key = 'sender-slot'   // a hand-edited or foreign file
    const draft = draftFromImport(bundle)
    expect(draft.group).toBe('Sender Folder')
    draft.group = 'My Folder'
    const s = state()
    commitDraft(s, draft, { kind: 'library' })
    const r = s.routines[s.routines.length - 1]
    expect(r.group).toBe('My Folder')
    expect(r.ex[0].key).toBeUndefined()
  })
  it('a custom used only as an alternative travels with the plan', () => {
    const src = { ...state(), customEx: [{ id: 'c-alt', n: 'my alt press', bp: 'chest' }] }
    src.routines[0].ex = [{ id: matchExercise(BENCH), sets: 3, reps: 10, alternatives: ['c-alt'] }]
    expect(buildPlanBundle(src, 'Mine').customEx.map(c => c.id)).toEqual(['c-alt'])
  })
})
