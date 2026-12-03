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
export const MAPS = ['exWeights', 'equipment', 'favEx', 'exAlias', 'exMerged']
// Device-only fields: never compared, merged or uploaded.
// _sid identifies this device's copy of the data (see sync-engine.js); it never leaves the device.
export const LOCAL_ONLY = ['active', '_ts', '_conflicts', '_sid']
// The conflict log holds the only copy of a losing version: keep plenty before trimming.
const MAX_CONFLICTS = 300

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

const sameSeq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])

function mergeCollection(name, key, b, l, r, conflicts) {
  const B = byKey(b, key), L = byKey(l, key), R = byKey(r, key)
  const out = []
  const seen = new Set()
  // Order: the side that changed it wins. If this device left the order as agreed, follow the
  // server's; otherwise keep ours and append what only the server has. Always preferring local
  // made two devices that each added a record swap orders forever, pushing on every sync.
  const lead = sameSeq([...L.keys()], [...B.keys()]) ? [...R.keys()] : [...L.keys()]
  const order = [...lead, ...L.keys(), ...R.keys(), ...B.keys()]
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
    // Named after the content, so a later, different conflict on the same routine gets its own copy.
    const copyId = `${c.id}-conflict-${hash(canon(c.remote))}`
    if (!state.routines.some(x => x.id === copyId)) {
      state.routines.push({ ...c.remote, id: copyId, name: `${c.remote.name || ''} (conflicto)`.trim() })
    }
  }
  return { state, conflicts }
}

function hash(str) {
  let h = 5381
  for (let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0
  return h.toString(36)
}

/**
 * First sync of this copy of the data with no usable base: take the account as it is and add
 * every record only this device has. Nothing is deleted on either side; settings follow the
 * account. (Used when the device has no unsent v1 edits; otherwise merge3(null, ...) lets the
 * device's versions win.)
 */
export function adoptUnion(local, remote) {
  const l = syncable(local), r = syncable(remote)
  const out = { ...l, ...r }
  for (const [k, key] of Object.entries(COLLECTIONS)) {
    if (!l[k] && !r[k]) continue
    const ids = new Set((r[k] || []).filter(Boolean).map(x => String(x[key])))
    out[k] = [...(r[k] || []), ...(l[k] || []).filter(x => x && !ids.has(String(x[key])))]
  }
  for (const k of MAPS) if (l[k] || r[k]) out[k] = { ...(l[k] || {}), ...(r[k] || {}) }
  return out
}

/** Append conflicts to the device-only log, newest last, bounded. */
export function recordConflicts(S, conflicts, at = Date.now()) {
  if (!conflicts.length) return S
  const log = [...(S._conflicts || []), ...conflicts.map(c => ({ ...c, at }))]
  return { ...S, _conflicts: log.slice(-MAX_CONFLICTS) }
}
