// Sync v2 cycle, independent of Supabase so it can be tested end to end with fakes.
//
//   transport.pull()                           -> { state, rev }      (state {} when none yet)
//   transport.push(state, baseRev, requestId)  -> { status:'ok', rev } | { status:'conflict', rev, state }
//   store.loadBase() / store.saveBase(b)       -> { rev, state } | null   (last state both sides agreed on)
//   store.legacyDirty()                        -> v1 "unsent edits" flag, used once on the first v2 sync
//
// Transport errors carry `code`: 'auth' (session gone: stop, keep everything, tell the user),
// 'offline', 'paused', or anything else. Nothing here reads a clock to decide who wins.
import { merge3, syncable, canon } from './sync-merge.js'

export const MAX_PUSH_ATTEMPTS = 3
const isEmpty = s => !s || Object.keys(syncable(s)).length === 0
const hasData = s => !!((s?.workouts || []).length || (s?.routines || []).length || (s?.bodyweight || []).length)

async function target(base, local, remote, store) {
  if (base) return merge3(base.state, local, remote.state)
  // First v2 sync on this device: no common ancestor.
  if (isEmpty(remote.state)) return { state: syncable(local), conflicts: [] }
  // A device holding nothing, or holding nothing unsent, simply adopts the account.
  if (!hasData(local) || !(await store.legacyDirty())) return { state: syncable(remote.state), conflicts: [] }
  return merge3(null, local, remote.state)
}

/**
 * One sync cycle for the snapshot `local`. Returns
 *   { ok:true, state, base, conflicts, pushed }   state = what this device should now hold
 *   { authExpired | offline | paused | error }    nothing changed anywhere
 */
export async function runSyncCycle({ local, transport, store, newRequestId }) {
  const snapshot = syncable(local)
  try {
    let base = await store.loadBase()
    // A device that lost its data (cleared storage, a reinstall that kept the database) still
    // has a base full of records, and against that base an empty state reads as "delete
    // everything". An empty device never deletes anything: drop the base and adopt the account.
    if (base && !hasData(snapshot) && hasData(base.state)) base = null
    let remote = await transport.pull()
    let merged = await target(base, snapshot, remote, store)
    const conflicts = [...merged.conflicts]

    for (let attempt = 0; ; attempt++) {
      if (canon(merged.state) === canon(syncable(remote.state))) {
        const agreed = { rev: remote.rev, state: merged.state }
        await store.saveBase(agreed)
        return { ok: true, state: merged.state, base: agreed, conflicts, pushed: false }
      }
      if (attempt >= MAX_PUSH_ATTEMPTS) return { error: 'too_many_conflicts' }
      const res = await transport.push(merged.state, remote.rev, newRequestId())
      if (res.status === 'ok') {
        const agreed = { rev: res.rev, state: merged.state }
        await store.saveBase(agreed)
        return { ok: true, state: merged.state, base: agreed, conflicts, pushed: true }
      }
      // Someone wrote first. Merge their state in, from the same common ancestor, and retry.
      remote = { rev: res.rev, state: res.state || {} }
      merged = await target(base, snapshot, remote, store)
      conflicts.push(...merged.conflicts)
    }
  } catch (e) {
    if (e?.code === 'auth') return { authExpired: true }
    if (e?.code === 'offline') return { offline: true }
    if (e?.code === 'paused') return { paused: true }
    return { error: e?.message || 'sync_failed' }
  }
}

/**
 * The state the device should keep after a cycle that started from `snapshot`, when the user
 * may have edited `current` while it ran: those edits are re-applied on top of the result
 * (and stay unsynced, so the next cycle pushes them).
 */
export function rebaseEdits(snapshot, current, result) {
  const cur = syncable(current)
  if (canon(cur) === canon(syncable(snapshot))) return { state: result, conflicts: [] }
  return merge3(snapshot, cur, result)
}
