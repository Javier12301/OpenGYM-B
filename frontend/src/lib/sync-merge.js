// Three-way merge of app states for sync v2. Pure functions, no I/O.
//
// `base` is the last state this device and the server agreed on. Comparing each record with
// the base tells who changed it -- no clocks involved:
//   only one side differs from base  -> take that side (including a deletion)
//   both differ, and agree           -> either
//   both differ, and disagree        -> local wins; the remote version is kept in _conflicts
//   one deleted, the other edited    -> the edit wins (nothing disappears silently)
// Records are matched by id, so the same workout can never be counted twice.

// Arrays of records and the field that identifies each record.
export const COLLECTIONS = { workouts: 'id', routines: 'id', plans: 'id', customEx: 'id', bodyweight: 'd' }
// Objects keyed by id.
export const MAPS = ['exWeights']
// Device-only fields: never compared, merged or uploaded.
export const LOCAL_ONLY = ['active', '_ts', '_conflicts']
const MAX_CONFLICTS = 30

/** JSON with sorted keys, so equal states always serialise the same way. */
export function canon(v) {
  if (v === undefined) return 'undefined'
  if (v === null || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']'
  return '{' + Object.keys(v).filter(k => v[k] !== undefined).sort()
    .map(k => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}'
}
const same = (a, b) => canon(a) === canon(b)

/** The part of a state that syncs. */
export function syncable(S) {
  const out = {}
  for (const [k, v] of Object.entries(S || {})) if (!LOCAL_ONLY.includes(k)) out[k] = v
  return out
}

/** True when the device holds something the server has not confirmed. */
export function hasUnsynced(local, base) {
  return !base || !same(syncable(local), syncable(base))
}

function pick(b, l, r, conflict) {
  if (same(l, r)) return l
  if (same(l, b)) return r
  if (same(r, b)) return l
  if (l === undefined) { conflict('deleted-here-edited-there', r); return r }
  if (r === undefined) { conflict('edited-here-deleted-there', undefined); return l }
  conflict('both-edited', r)
  return l
}

const byKey = (arr, key) => {
  const m = new Map()
  for (const x of arr || []) if (x && x[key] != null) m.set(String(x[key]), x)
  return m
}

function mergeCollection(name, key, b, l, r, conflicts) {
  const B = byKey(b, key), L = byKey(l, key), R = byKey(r, key)
  const out = []
  const seen = new Set()
  // Local order first, then whatever only the server has, in its order.
  const order = [...L.keys(), ...R.keys(), ...B.keys()]
  for (const id of order) {
    if (seen.has(id)) continue
    seen.add(id)
    const v = pick(B.get(id), L.get(id), R.get(id), (kind, remote) =>
      conflicts.push({ col: name, id, kind, remote }))
    if (v !== undefined) out.push(v)
  }
  return out
}

function mergeMap(name, b, l, r, conflicts) {
  const out = {}
  for (const id of new Set([...Object.keys(l || {}), ...Object.keys(r || {}), ...Object.keys(b || {})])) {
    const v = pick(b?.[id], l?.[id], r?.[id], (kind, remote) => conflicts.push({ col: name, id, kind, remote }))
    if (v !== undefined) out[id] = v
  }
  return out
}

/**
 * merge3(base, local, remote) -> { state, conflicts }
 * `base` may be null (never synced with v2): nothing is treated as deleted, and every record
 * both sides hold differently is a conflict won by local.
 */
export function merge3(base, local, remote) {
  const b = syncable(base), l = syncable(local), r = syncable(remote)
  const conflicts = []
  const state = {}
  for (const k of new Set([...Object.keys(l), ...Object.keys(r), ...Object.keys(b)])) {
    let v
    if (COLLECTIONS[k]) v = mergeCollection(k, COLLECTIONS[k], b[k], l[k], r[k], conflicts)
    else if (MAPS.includes(k)) v = mergeMap(k, b[k], l[k], r[k], conflicts)
    else v = pick(b[k], l[k], r[k], (kind, remote) => conflicts.push({ col: 'settings', id: k, kind, remote }))
    if (v !== undefined) state[k] = v
  }
  // A routine edited on both devices: keep the other version as a visible copy too, so the
  // user can compare and delete one, instead of it living only in the conflict log.
  for (const c of conflicts) {
    if (c.col !== 'routines' || c.kind !== 'both-edited') continue
    const copyId = `${c.id}-conflict`
    if (!state.routines.some(x => x.id === copyId)) {
      state.routines.push({ ...c.remote, id: copyId, name: `${c.remote.name || ''} (conflicto)`.trim() })
    }
  }
  return { state, conflicts }
}

/** Append conflicts to the device-only log, newest last, bounded. */
export function recordConflicts(S, conflicts, at = Date.now()) {
  if (!conflicts.length) return S
  const log = [...(S._conflicts || []), ...conflicts.map(c => ({ ...c, at }))]
  return { ...S, _conflicts: log.slice(-MAX_CONFLICTS) }
}
