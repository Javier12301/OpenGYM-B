// Plate loading for a set row: which plates go on for THIS weight.
//
// Adapted from upstream openGym's lib/plates.js (AGPL-3.0, v1.4.5): the plateStack search is
// theirs, the storage is ours and smaller. Upstream keeps pair counts per size with timestamps;
// here the gym is a list of the sizes it has (S.plates[unit]), each assumed in plenty, and the
// per-exercise choice lives in S.equipment[exId], a map the sync merges key by key.
//
// Logged weights stay the total (bar included). Everything here is display.
import { EXIDX } from './exercises.js'
import { dateLocale } from './i18n.js'

/** Every size the settings list offers, heaviest first. */
export const PLATE_SIZES = {
  kg: [25, 20, 15, 10, 5, 2.5, 2, 1.5, 1.25, 1, 0.5],
  lb: [45, 35, 25, 15, 10, 5, 2.5, 1.25, 1, 0.5],
}
/** What a gym has when the profile never said otherwise. */
export const STANDARD = { kg: [25, 20, 15, 10, 5, 2.5, 1.25], lb: [45, 35, 25, 10, 5, 2.5] }
// "In plenty": enough pairs of each size for any realistic load.
const PLENTY = 20

/** Bar weight by equipment, per unit. A Smith bar varies too much to guess, so it starts at 0
 *  (the load shown is then everything on the sleeves) until the user sets it. */
const BAR_BY_EQ = {
  barbell: { kg: 20, lb: 45 },
  'olympic barbell': { kg: 20, lb: 45 },
  'ez barbell': { kg: 10, lb: 25 },
  'trap bar': { kg: 25, lb: 55 },
  'smith machine': { kg: 0, lb: 0 },
}
/** Equipment loaded as one stack (a dip belt, a sled): everything is plates, nothing is split. */
const SINGLE_EQ = new Set(['weighted', 'sled machine'])
/** Equipment that is a pinned weight stack (a cable column): the load is a number of plates. */
const STACK_EQ = new Set(['cable'])
/** One plate of a stack when the user never said: the most common step. */
const STACK_STEP = { kg: 5, lb: 10 }

export const KINDS = ['bar', 'single', 'stack', 'none']

const unitOf = S => (S && S.unit === 'lb' ? 'lb' : 'kg')
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0)

/** The sizes this gym has, heaviest first, for the profile's unit. */
export function sizesFor(S) {
  const u = unitOf(S)
  const own = S && S.plates && Array.isArray(S.plates[u]) ? S.plates[u] : null
  const list = own || STANDARD[u]
  return [...new Set(list.map(num).filter(w => w > 0))].sort((a, b) => b - a)
}

/** The per-exercise choice, or the default read off the equipment. */
export function loadKindFor(S, exId) {
  const own = S && S.equipment && S.equipment[exId]
  if (own && KINDS.includes(own.kind)) return own.kind
  const eq = EXIDX[exId] && EXIDX[exId].eq
  if (BAR_BY_EQ[eq]) return 'bar'
  if (SINGLE_EQ.has(eq)) return 'single'
  if (STACK_EQ.has(eq)) return 'stack'
  return 'none'
}

/** One plate of this exercise's weight stack: its own, else the gym's, else the common step. */
export function stackStepFor(S, exId) {
  const own = S && S.equipment && S.equipment[exId]
  if (own && num(own.step) > 0) return num(own.step)
  const def = S && S.plates && S.plates.stack
  return num(def) > 0 ? num(def) : STACK_STEP[unitOf(S)]
}

/**
 * The weight that `plates` make on this exercise: per side plus the bar for a bar, the plates
 * alone for one stack, and for a weight stack `plates` is the number of plates pinned.
 */
export function totalFor(S, exId, plates) {
  const kind = loadKindFor(S, exId)
  if (kind === 'stack') return round2(Math.max(0, Math.round(num(plates))) * stackStepFor(S, exId))
  const sum = (Array.isArray(plates) ? plates : []).reduce((a, w) => a + num(w), 0)
  return round2(kind === 'bar' ? barFor(S, exId) + 2 * sum : sum)
}

/**
 * A new weight for set `i`: that set, and every later set not done yet that still had its
 * old weight (they were planned together). Sets already done keep what was lifted. Pure.
 */
export function applyLoad(sets, i, w) {
  const old = sets[i] && sets[i].w
  return sets.map((s, k) => (k === i || (k > i && !s.done && s.w === old) ? { ...s, w } : s))
}

/** Bar weight for this exercise: its own, else the equipment's, else the profile's default bar. */
export function barFor(S, exId) {
  const u = unitOf(S)
  const own = S && S.equipment && S.equipment[exId]
  if (own && own.bar != null && num(own.bar) >= 0) return num(own.bar)
  const eq = EXIDX[exId] && EXIDX[exId].eq
  if (BAR_BY_EQ[eq] && eq !== 'barbell' && eq !== 'olympic barbell') return BAR_BY_EQ[eq][u]
  const def = S && S.plates && S.plates.bar
  return def != null && num(def) >= 0 ? num(def) : BAR_BY_EQ.barbell[u]
}

// Everything is done in quarter-units so 1.25 and 2.5 stay exact integers.
const Q = 4
const q = w => Math.round(w * Q)

/**
 * Plates for `weight`, from `inv` ([{ w, n }]). Heaviest-first greedy when that lands exactly;
 * otherwise the fewest plates that hit it exactly; when nothing does, the closest load below
 * and what is missing. → { plates: [w…] heaviest first, missing } (missing 0 = exact).
 * (Upstream openGym, unchanged.)
 */
export function plateStack(weight, inv) {
  const requested = Math.max(0, num(weight))
  const target = Math.floor(requested * Q)
  if (target === 0) return { plates: [], missing: requested }
  const items = (inv || []).filter(p => p.w > 0 && p.n > 0).sort((a, b) => b.w - a.w)
  const greedy = []
  let left = target
  for (const p of items) {
    const unit = q(p.w)
    let k = Math.min(p.n, Math.floor(left / unit))
    while (k-- > 0) { greedy.push(p.w); left -= unit }
  }
  const all = items.reduce((sum, p) => sum + q(p.w) * p.n, 0)
  if (left === 0 || target >= all) return { plates: greedy, missing: requested - (target - left) / Q }
  const n = items.length
  const INF = 1e9
  const f = Array.from({ length: n + 1 }, () => new Int32Array(target + 1).fill(INF))
  f[n][0] = 0
  for (let i = n - 1; i >= 0; i--) {
    const unit = q(items[i].w), cap = items[i].n
    for (let s = 0; s <= target; s++) {
      let best = f[i + 1][s]
      for (let k = 1; k <= cap && k * unit <= s; k++) {
        const v = f[i + 1][s - k * unit]
        if (v + k < best) best = v + k
      }
      f[i][s] = best
    }
  }
  let sum = target
  while (sum > 0 && f[0][sum] >= INF) sum--
  const plates = []
  let s = sum
  for (let i = 0; i < n; i++) {
    const unit = q(items[i].w), cap = items[i].n
    for (let k = Math.min(cap, Math.floor(s / unit)); k >= 0; k--) {
      if (f[i + 1][s - k * unit] + k === f[i][s]) {
        for (let j = 0; j < k; j++) plates.push(items[i].w)
        s -= k * unit
        break
      }
    }
  }
  return { plates, missing: requested - sum / Q }
}

/**
 * What to load for `w` on this exercise, or null when there is nothing to say (no plates for
 * this equipment, no weight, or less than the bar).
 * → { kind, bar, plates, missing, perSide }  plates are per side for a bar.
 */
export function loadFor(S, exId, w) {
  const kind = loadKindFor(S, exId)
  const weight = num(w)
  if (kind === 'none' || weight <= 0) return null
  if (kind === 'stack') {
    const step = stackStepFor(S, exId)
    const count = Math.floor(round2(weight / step) + 1e-9)
    return { kind, count, step, plates: [], missing: round2(weight - count * step), perSide: false }
  }
  const inv = sizesFor(S).map(s => ({ w: s, n: PLENTY }))
  if (kind === 'single') {
    const r = plateStack(weight, inv)
    return { kind, bar: 0, plates: r.plates, missing: round2(r.missing), perSide: false }
  }
  const bar = barFor(S, exId)
  const side = (weight - bar) / 2
  // Lighter than the bar: the bar set here is not the one in use (or the log is plates only).
  // Better silent than a "bar only" that cannot be true.
  if (side < 0) return null
  if (side === 0) return { kind, bar, plates: [], missing: 0, perSide: true }
  const r = plateStack(side, inv)
  // missing is per side; what the bar is short of is twice that.
  return { kind, bar, plates: r.plates, missing: round2(r.missing * 2), perSide: true }
}

const round2 = v => Math.round(v * 100) / 100
/** 1.25 must not print as 1.3, so plates get two decimals where fmtNum gives one. */
export const fmtPlate = w => num(w).toLocaleString(dateLocale(), { maximumFractionDigits: 2 })
