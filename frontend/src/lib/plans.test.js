import { describe, it, expect } from 'vitest'
import { migratePlans, activePlan, planWeek, switchPlan, addPlan, removePlan, groupRoutines, collectionsOf, scheduleRoutines } from './plans.js'
import { effectiveRoutineId } from './history.js'

// Weekday helper matching effectiveRoutineId's own arithmetic, so fixtures line up with the
// implementation instead of assuming a weekday number.
const wd = iso => new Date(iso + 'T12:00:00').getDay()

// Two ISO dates guaranteed to land on different weekdays (today and +1 day never collide).
const ISO_A = '2026-08-31'
const ISO_B = '2026-09-01'

function legacyState() {
  return {
    routines: [{ id: 'r-hip', name: 'Push' }, { id: 'r-musc', name: 'Full body' }],
    week: { [wd(ISO_A)]: 'r-hip' },
    dayPlan: {},
    workouts: [{ d: '2026-08-01', entries: [] }]
  }
}

describe('migratePlans', () => {
  it('opens a legacy {routines, week} state with one plan carrying the old week, routines and workouts untouched', () => {
    const S = legacyState()
    const before = JSON.stringify({ routines: S.routines, workouts: S.workouts })
    migratePlans(S)
    expect(Array.isArray(S.plans)).toBe(true)
    expect(S.plans.length).toBe(1)
    expect(S.plans[0].week).toEqual({ [wd(ISO_A)]: 'r-hip' })
    expect(typeof S.plans[0].name).toBe('string')
    expect(S.plans[0].name.length).toBeGreaterThan(0)
    expect(S.activePlanId).toBe(S.plans[0].id)
    expect(JSON.stringify({ routines: S.routines, workouts: S.workouts })).toBe(before)
  })

  it('never destroys the legacy S.week field', () => {
    const S = legacyState()
    migratePlans(S)
    expect(S.week).toEqual({ [wd(ISO_A)]: 'r-hip' })
  })

  it('is a no-op when S.plans is already a non-empty array (idempotent)', () => {
    const S = legacyState()
    migratePlans(S)
    const snapshot = JSON.stringify(S)
    migratePlans(S)
    expect(JSON.stringify(S)).toBe(snapshot)
  })

  it('running it twice in a row (from scratch) produces the same result as running it once', () => {
    const S1 = legacyState()
    migratePlans(S1)
    const S2 = legacyState()
    migratePlans(S2)
    migratePlans(S2)
    expect(S2.plans.length).toBe(S1.plans.length)
    expect(S2.plans[0].week).toEqual(S1.plans[0].week)
  })

  it('is null-safe: {} and null never throw and always produce a usable plans array', () => {
    expect(() => migratePlans({})).not.toThrow()
    expect(() => migratePlans(null)).not.toThrow()

    const empty = migratePlans({})
    expect(Array.isArray(empty.plans)).toBe(true)
    expect(empty.plans.length).toBe(1)
    expect(empty.plans[0].week).toEqual({})

    expect(migratePlans(null)).toBeFalsy()
  })

  it('handles an S with no week at all', () => {
    const S = { routines: [] }
    migratePlans(S)
    expect(S.plans[0].week).toEqual({})
  })
})

describe('activePlan', () => {
  it('returns the plan matching activePlanId', () => {
    const S = { plans: [{ id: 'p1', name: 'A', week: {} }, { id: 'p2', name: 'B', week: {} }], activePlanId: 'p2' }
    expect(activePlan(S).id).toBe('p2')
  })

  it('falls back to the first plan when activePlanId matches nothing', () => {
    const S = { plans: [{ id: 'p1', name: 'A', week: {} }], activePlanId: 'missing' }
    expect(activePlan(S).id).toBe('p1')
  })

  it('returns null when there are no plans, and never throws', () => {
    expect(activePlan({ plans: [] })).toBe(null)
    expect(() => activePlan({})).not.toThrow()
    expect(() => activePlan(null)).not.toThrow()
  })
})

describe('planWeek', () => {
  it("returns the active plan's week", () => {
    const S = {
      plans: [{ id: 'p1', name: 'A', week: { 1: 'r1' } }, { id: 'p2', name: 'B', week: { 2: 'r2' } }],
      activePlanId: 'p2'
    }
    expect(planWeek(S)).toEqual({ 2: 'r2' })
  })

  it('falls back to the legacy S.week when there are no plans at all', () => {
    const S = { week: { 3: 'legacy-r' } }
    expect(planWeek(S)).toEqual({ 3: 'legacy-r' })
  })

  it('never throws and always returns an object', () => {
    expect(planWeek({})).toEqual({})
    expect(planWeek(null)).toEqual({})
  })
})

describe('switchPlan', () => {
  it('sets activePlanId when planId names an existing plan', () => {
    const S = { plans: [{ id: 'p1', name: 'A', week: {} }, { id: 'p2', name: 'B', week: {} }], activePlanId: 'p1' }
    switchPlan(S, 'p2')
    expect(S.activePlanId).toBe('p2')
  })

  it('leaves activePlanId unchanged for an unknown planId', () => {
    const S = { plans: [{ id: 'p1', name: 'A', week: {} }], activePlanId: 'p1' }
    switchPlan(S, 'nope')
    expect(S.activePlanId).toBe('p1')
  })

  it('does not touch routines, workouts, dayPlan or the other plan week', () => {
    const S = {
      plans: [{ id: 'p1', name: 'A', week: { 1: 'ra' } }, { id: 'p2', name: 'B', week: { 2: 'rb' } }],
      activePlanId: 'p1',
      routines: [{ id: 'ra' }, { id: 'rb' }],
      workouts: [{ d: '2026-08-01', entries: [] }],
      dayPlan: { '2026-08-02': 'rest' }
    }
    const before = JSON.stringify({ routines: S.routines, workouts: S.workouts, dayPlan: S.dayPlan, plans: S.plans })
    switchPlan(S, 'p2')
    expect(JSON.stringify({ routines: S.routines, workouts: S.workouts, dayPlan: S.dayPlan, plans: S.plans })).toBe(before)
  })
})

describe('addPlan / removePlan', () => {
  it('addPlan appends a new empty-week plan and returns it', () => {
    const S = { plans: [{ id: 'p1', name: 'A', week: {} }], activePlanId: 'p1' }
    const created = addPlan(S, 'New plan')
    expect(S.plans.length).toBe(2)
    expect(created.name).toBe('New plan')
    expect(created.week).toEqual({})
    expect(S.plans[1]).toBe(created)
  })

  it('removePlan removes a non-active plan, touching neither routines nor workouts', () => {
    const S = {
      plans: [{ id: 'p1', name: 'A', week: {} }, { id: 'p2', name: 'B', week: {} }],
      activePlanId: 'p1',
      routines: [{ id: 'ra' }],
      workouts: [{ d: '2026-08-01', entries: [] }]
    }
    const before = JSON.stringify({ routines: S.routines, workouts: S.workouts })
    removePlan(S, 'p2')
    expect(S.plans.length).toBe(1)
    expect(S.plans.find(p => p.id === 'p2')).toBeUndefined()
    expect(JSON.stringify({ routines: S.routines, workouts: S.workouts })).toBe(before)
    expect(S.activePlanId).toBe('p1')
  })

  it('moves activePlanId to a surviving plan when the active plan is removed', () => {
    const S = { plans: [{ id: 'p1', name: 'A', week: {} }, { id: 'p2', name: 'B', week: {} }], activePlanId: 'p1' }
    removePlan(S, 'p1')
    expect(S.plans.length).toBe(1)
    expect(S.activePlanId).toBe('p2')
  })

  it('refuses to remove the last remaining plan', () => {
    const S = { plans: [{ id: 'p1', name: 'A', week: {} }], activePlanId: 'p1' }
    removePlan(S, 'p1')
    expect(S.plans.length).toBe(1)
    expect(S.plans[0].id).toBe('p1')
  })
})

describe('effectiveRoutineId with plans (E19)', () => {
  function twoPlanState() {
    return {
      routines: [{ id: 'r-hip' }, { id: 'r-musc' }],
      plans: [
        { id: 'p-hip', name: 'Hipertrofia', week: { [wd(ISO_A)]: 'r-hip' } },
        { id: 'p-musc', name: 'Musculación', week: { [wd(ISO_A)]: 'r-musc' } }
      ],
      activePlanId: 'p-hip',
      week: { [wd(ISO_A)]: 'r-hip' }, // legacy field kept, must not be read once plans exist
      dayPlan: {}
    }
  }

  it("resolves through the ACTIVE plan's week, not the legacy S.week", () => {
    const S = twoPlanState()
    expect(effectiveRoutineId(S, ISO_A)).toBe('r-hip')
  })

  it('switching plans changes what a given date resolves to, and switching back restores it', () => {
    const S = twoPlanState()
    expect(effectiveRoutineId(S, ISO_A)).toBe('r-hip')

    switchPlan(S, 'p-musc')
    expect(effectiveRoutineId(S, ISO_A)).toBe('r-musc')

    switchPlan(S, 'p-hip')
    expect(effectiveRoutineId(S, ISO_A)).toBe('r-hip')
  })

  it('switching plans deletes nothing: both plans, all routines, workouts and dayPlan are unchanged', () => {
    const S = twoPlanState()
    S.workouts = [{ d: '2026-08-01', entries: [] }]
    S.dayPlan = { [ISO_B]: 'rest' }
    const before = JSON.stringify({ plans: S.plans, routines: S.routines, workouts: S.workouts, dayPlan: S.dayPlan })

    switchPlan(S, 'p-musc')

    expect(S.plans.length).toBe(2)
    expect(S.routines.length).toBe(2)
    expect(JSON.stringify({ plans: S.plans, routines: S.routines, workouts: S.workouts, dayPlan: S.dayPlan })).toBe(before)
  })

  it('a dayPlan override still wins over the active plan week', () => {
    const S = twoPlanState()
    S.dayPlan = { [ISO_A]: 'r-musc' }
    expect(effectiveRoutineId(S, ISO_A)).toBe('r-musc')
  })

  it("'rest' in dayPlan still means no routine, even if the active plan's week has one for that day", () => {
    const S = twoPlanState()
    S.dayPlan = { [ISO_A]: 'rest' }
    expect(effectiveRoutineId(S, ISO_A)).toBe(null)
  })

  it('a state with no plans at all still resolves through the legacy S.week (backward compatibility)', () => {
    const S = {
      routines: [{ id: 'r-legacy' }],
      week: { [wd(ISO_A)]: 'r-legacy' },
      dayPlan: {}
      // no S.plans, no S.activePlanId
    }
    expect(effectiveRoutineId(S, ISO_A)).toBe('r-legacy')
  })
})

describe('collections', () => {
  const routines = [
    { id: 'a', name: 'Push', group: 'Hipertrofia — Sam', ex: [{ id: 'x1' }] },
    { id: 'b', name: 'Pull', group: 'Hipertrofia — Sam', ex: [] },
    { id: 'c', name: 'Pierna vieja', ex: [] },
    { id: 'd', name: 'Full body', group: 'Básico', ex: [] }
  ]
  const nameOf = id => (id === 'x1' ? 'barbell bench press' : '')

  it('groups named collections alphabetically and leaves ungrouped routines last', () => {
    const g = groupRoutines(routines)
    expect(g.map(x => x.name)).toEqual(['Básico', 'Hipertrofia — Sam', ''])
    expect(g[1].routines.map(r => r.id)).toEqual(['a', 'b'])
    expect(g[2].routines.map(r => r.id)).toEqual(['c'])
  })

  it('searches routine names, collection names and exercise names, ignoring accents and case', () => {
    expect(groupRoutines(routines, 'basico').flatMap(g => g.routines.map(r => r.id))).toEqual(['d'])
    expect(groupRoutines(routines, 'bench', nameOf).flatMap(g => g.routines.map(r => r.id))).toEqual(['a'])
    expect(groupRoutines(routines, 'sam pull').flatMap(g => g.routines.map(r => r.id))).toEqual(['b'])
    expect(groupRoutines(routines, 'nothing here')).toEqual([])
  })

  it('lists distinct collection names', () => {
    expect(collectionsOf(routines)).toEqual(['Básico', 'Hipertrofia — Sam'])
  })
})

describe('scheduleRoutines', () => {
  it('moves a listed routine off the days it is no longer given', () => {
    const S = { routines: [], plans: [{ id: 'p', name: 'P', week: { 1: 'a', 2: 'b' } }], activePlanId: 'p' }
    scheduleRoutines(S, 'p', { a: [2] })
    expect(S.plans[0].week).toEqual({ 2: 'a' })
  })
  it('sets only the listed weekdays on the chosen plan, without duplicating routines', () => {
    const S = legacyState()
    migratePlans(S)
    const other = addPlan(S, 'Other')
    const before = { ...S.plans[0].week }
    scheduleRoutines(S, other.id, { 'r-hip': [1, 3], 'r-musc': [5] })
    expect(other.week).toEqual({ 1: 'r-hip', 3: 'r-hip', 5: 'r-musc' })
    expect(S.plans[0].week).toEqual(before)
    expect(S.routines).toHaveLength(2)
    scheduleRoutines(S, other.id, { 'r-musc': [1] })
    expect(other.week).toEqual({ 1: 'r-musc', 3: 'r-hip' })
  })
})
