import { describe, expect, test } from 'vitest'
import { plateStack, sizesFor, loadKindFor, barFor, loadFor, fmtPlate, STANDARD, totalFor, stackStepFor, applyLoad } from './plates.js'
import { EXDB } from './exercises-data.js'

const idOf = eq => EXDB.find(e => e.eq === eq).id
const CABLE = EXDB.find(e => e.eq === 'cable').id
const BB = idOf('barbell'), EZ = idOf('ez barbell'), DB = idOf('dumbbell'), BELT = idOf('weighted'), SMITH = idOf('smith machine')
const inv = sizes => sizes.map(w => ({ w, n: 20 }))

describe('plateStack (upstream algorithm)', () => {
  test('greedy, heaviest first, when it lands exactly', () => {
    expect(plateStack(37.5, inv(STANDARD.kg))).toEqual({ plates: [25, 10, 2.5], missing: 0 })
  })
  test('finds an exact fit greedy misses with a scarce inventory', () => {
    // 30 from one 20 and two 15s: greedy takes the 20 and is stuck 10 short.
    expect(plateStack(30, [{ w: 20, n: 1 }, { w: 15, n: 2 }])).toEqual({ plates: [15, 15], missing: 0 })
  })
  test('nothing fits exactly: the closest load below and what is missing', () => {
    expect(plateStack(11, inv([10, 5]))).toEqual({ plates: [10], missing: 1 })
  })
  test('zero or junk weight is nothing to load', () => {
    expect(plateStack(0, inv([20])).plates).toEqual([])
    expect(plateStack('x', inv([20])).plates).toEqual([])
  })
})

describe('sizesFor', () => {
  test('the standard set by unit unless the profile lists its own', () => {
    expect(sizesFor({ unit: 'kg' })).toEqual(STANDARD.kg)
    expect(sizesFor({ unit: 'lb' })).toEqual(STANDARD.lb)
    expect(sizesFor({ unit: 'kg', plates: { kg: [5, 20, 'x', 0, 20] } })).toEqual([20, 5])
    // the other unit's list is not this one's
    expect(sizesFor({ unit: 'kg', plates: { lb: [45] } })).toEqual(STANDARD.kg)
  })
})

describe('loadKindFor / barFor', () => {
  test('defaults come from the equipment', () => {
    expect(loadKindFor({}, BB)).toBe('bar')
    expect(loadKindFor({}, EZ)).toBe('bar')
    expect(loadKindFor({}, BELT)).toBe('single')
    expect(loadKindFor({}, DB)).toBe('none')
    expect(loadKindFor({}, 'no-such-id')).toBe('none')
  })
  test('the exercise\'s own choice wins; junk falls back to the default', () => {
    expect(loadKindFor({ equipment: { [DB]: { kind: 'single' } } }, DB)).toBe('single')
    expect(loadKindFor({ equipment: { [BB]: { kind: 'none' } } }, BB)).toBe('none')
    expect(loadKindFor({ equipment: { [BB]: { kind: 'weird' } } }, BB)).toBe('bar')
  })
  test('bar weight: own, else equipment, else the profile default bar, per unit', () => {
    expect(barFor({ unit: 'kg' }, BB)).toBe(20)
    expect(barFor({ unit: 'lb' }, BB)).toBe(45)
    expect(barFor({ unit: 'kg', plates: { bar: 15 } }, BB)).toBe(15)
    expect(barFor({ unit: 'kg' }, EZ)).toBe(10)
    expect(barFor({ unit: 'kg' }, SMITH)).toBe(0)
    expect(barFor({ unit: 'kg', equipment: { [BB]: { kind: 'bar', bar: 0 } } }, BB)).toBe(0)
  })
})

describe('loadFor', () => {
  test('a bar: plates per side beyond the bar', () => {
    expect(loadFor({ unit: 'kg' }, BB, 72.5)).toEqual({ kind: 'bar', bar: 20, plates: [25, 1.25], missing: 0, perSide: true })
  })
  test('the bar alone has no plates and nothing missing', () => {
    expect(loadFor({ unit: 'kg' }, BB, 20)).toEqual({ kind: 'bar', bar: 20, plates: [], missing: 0, perSide: true })
  })
  test('lighter than the bar says nothing rather than something false', () => {
    expect(loadFor({ unit: 'kg' }, BB, 15)).toBe(null)
  })
  test('an odd weight reports what the bar is short of in total', () => {
    // 71 kg: 25.5 per side, closest is 25 → 1 kg short overall.
    expect(loadFor({ unit: 'kg' }, BB, 71)).toMatchObject({ plates: [25], missing: 1 })
  })
  test('a single stack is all plates', () => {
    expect(loadFor({ unit: 'kg' }, BELT, 27.5)).toEqual({ kind: 'single', bar: 0, plates: [25, 2.5], missing: 0, perSide: false })
  })
  test('nothing to say for dumbbells or no weight', () => {
    expect(loadFor({ unit: 'kg' }, DB, 30)).toBe(null)
    expect(loadFor({ unit: 'kg' }, BB, 0)).toBe(null)
  })
  test('fmtPlate keeps two decimals (1.25 is not 1.3)', () => {
    expect(fmtPlate(1.25)).toMatch(/1[.,]25/)
  })
})

describe('loading by tapping plates (Fase 3a bis)', () => {
  const S = { unit: 'kg', plates: { kg: STANDARD.kg } }

  test('a bar: plates are per side, the total adds both sides and the bar', () => {
    const T = { ...S, equipment: { [BB]: { kind: 'bar', bar: 10 } } }
    expect(totalFor(T, BB, [10, 10, 5])).toBe(60)
    expect(totalFor(T, BB, [])).toBe(10)
  })

  test('no bar: the plates are the load', () => {
    expect(totalFor(S, BELT, [20, 5])).toBe(25)
  })

  test('a weight stack: count times the plate, and the plates line says how many', () => {
    expect(loadKindFor(S, CABLE)).toBe('stack')
    expect(stackStepFor(S, CABLE)).toBe(5)
    expect(totalFor(S, CABLE, 7)).toBe(35)
    expect(loadFor(S, CABLE, 35)).toEqual({ kind: 'stack', count: 7, step: 5, plates: [], missing: 0, perSide: false })
    // Between two plates: the stack below and what is missing, as for a bar.
    expect(loadFor(S, CABLE, 37.5)).toMatchObject({ count: 7, missing: 2.5 })
    const own = { ...S, equipment: { [CABLE]: { kind: 'stack', step: 7 } } }
    expect(loadFor(own, CABLE, 49)).toMatchObject({ count: 7, step: 7, missing: 0 })
    expect(totalFor({ ...S, unit: 'lb', plates: {} }, CABLE, 3)).toBe(30)
  })

  test('applyLoad sets this set and the next undone ones that had the same weight', () => {
    const sets = [{ w: 50, done: true }, { w: 60, done: false }, { w: 60, done: false }, { w: 65, done: false }, { w: 60, done: true }]
    const out = applyLoad(sets, 1, 70)
    expect(out.map(s => s.w)).toEqual([50, 70, 70, 65, 60])
    expect(sets[1].w).toBe(60)   // pure
    // A set already done is only changed when it is the one tapped.
    expect(applyLoad(sets, 0, 55).map(s => s.w)).toEqual([55, 60, 60, 65, 60])
  })
})
