// Sync v2 cycle, independent of Supabase so it can be tested end to end with fakes.
//
//   transport.pull()                           -> { state, rev }      (state {} when none yet)
//   transport.push(state, baseRev, requestId)  -> { status:'ok', rev } | { status:'conflict', rev, state }
//   store.loadBase()                           -> { rev, state, sid } | null   (last state both sides agreed on)
//   store.legacyDirty()                        -> v1 "unsent edits" flag, used once on the first v2 sync
//
// Transport errors carry `code`: 'auth' (session gone: stop, keep everything, tell the user),
// 'offline', 'paused', or anything else. Nothing here reads a clock to decide who wins.
//
// The base is only valid for the copy of the data it was agreed with. Each copy carries an id
// (`_sid`, device-only) that changes whenever the data is replaced wholesale -- fresh install,
// cleared storage, sign-out, "reset everything", importing a backup. Against a base from
// another copy, a missing record would read as "deleted here" and be deleted everywhere; so a
// base with another sid is ignored and the cycle merges without one (nothing is deleted).
// A record the user deletes, even the last one, keeps the sid and so is a real deletion.
import { merge3, adoptUnion, syncable, canon } from './sync-merge.js'
import { applyExerciseMerges } from './exercise-merge.js'

export const MAX_PUSH_ATTEMPTS = 3
const isEmpty = s => !s || Object.keys(syncable(s)).length === 0

// Every fresh copy is born with one empty "My plan" (lib/plans.js). Merged into an account that
// already has plans, it would add an empty plan per new device.
function withoutPristinePlan(local, remote) {
  if (!(remote.plans || []).length) return local
  const keep = (local.plans || []).filter(p => p && Object.keys(p.week || {}).length)
  const out = { ...local, plans: keep }
  if (!keep.some(p => p.id === local.activePlanId)) delete out.activePlanId
  return out
}

// Exercise merges recorded on either side (S.exMerged) are applied to the merged result, so a
// workout logged against a merged exercise on a device that had not heard of the merge yet
// lands on the exercise it was merged into (lib/exercise-merge.js).
async function target(base, local, remote, store) {
  const r = await mergedTarget(base, local, remote, store)
  return { ...r, state: applyExerciseMerges(r.state) }
}
async function mergedTarget(base, local, remote, store) {
  if (base) return merge3(base.state, local, remote.state)
  // No common ancestor for this copy of the data.
  if (isEmpty(remote.state)) return { state: syncable(local), conflicts: [] }
  const l = withoutPristinePlan(local, remote.state)
  // Unsent edits from the v1 app: the device's versions win (the server's are kept as conflicts).
  if (await store.legacyDirty()) return merge3(null, l, remote.state)
  return { state: adoptUnion(l, remote.state), conflicts: [] }
}

/**
 * One sync cycle for the snapshot `local`. Returns
 *   { ok:true, state, base, conflicts, pushed }   state = what this device should now hold;
 *                                                 the caller saves `base` AFTER persisting state
 *   { authExpired | offline | paused | error }    nothing changed anywhere
 */
export async function runSyncCycle({ local, transport, store, newRequestId }) {
  const snapshot = syncable(local)
  try {
    const sid = local?._sid
    let base = await store.loadBase()
    if (base && base.sid !== sid) base = null
    let remote = await transport.pull()
    let merged = await target(base, snapshot, remote, store)
    const conflicts = [...merged.conflicts]

    for (let attempt = 0; ; attempt++) {
      if (canon(merged.state) === canon(syncable(remote.state))) {
        const agreed = { rev: remote.rev, state: merged.state, sid }
        return { ok: true, state: merged.state, base: agreed, conflicts, pushed: false }
      }
      if (attempt >= MAX_PUSH_ATTEMPTS) return { error: 'too_many_conflicts' }
      const res = await transport.push(merged.state, remote.rev, newRequestId())
      if (res.status === 'ok') {
        const agreed = { rev: res.rev, state: merged.state, sid }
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
  const r = merge3(snapshot, cur, result)
  return { ...r, state: applyExerciseMerges(r.state) }
}
