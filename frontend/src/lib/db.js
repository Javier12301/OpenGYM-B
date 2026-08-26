// SQLite abstraction for OpenGYM -- MOBILE-ONLY.
// Tables managed here: sync_queue (pending cloud changes) and sync_meta (sync metadata).
// The full app state (S) continues to live in opengym-state.json via Capacitor Filesystem.
import { MOBILE } from './mobile.js'

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Generates a short unique ID for sync_queue rows. */
function makeId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
}

/** @type {import('@capacitor-community/sqlite').SQLiteDBConnection | null} */
let _db = null

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const CREATE_SYNC_QUEUE = `
  CREATE TABLE IF NOT EXISTS sync_queue (
    id         TEXT PRIMARY KEY,
    entity     TEXT NOT NULL,
    record_id  TEXT NOT NULL,
    operation  TEXT NOT NULL DEFAULT 'upsert',
    payload    TEXT NOT NULL,
    queued_at  INTEGER NOT NULL,
    synced_at  INTEGER,
    UNIQUE(entity, record_id)
  );
`

const CREATE_SYNC_META = `
  CREATE TABLE IF NOT EXISTS sync_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`

// ---------------------------------------------------------------------------
// DB initialisation
// ---------------------------------------------------------------------------

/**
 * Runs schema migrations on a fresh (or existing) SQLite connection.
 * @param {import('@capacitor-community/sqlite').SQLiteDBConnection} db
 */
async function initDB(db) {
  await db.execute(CREATE_SYNC_QUEUE)
  await db.execute(CREATE_SYNC_META)
}

/**
 * Lazy-initialises the SQLite connection and returns it.
 * Subsequent calls return the cached connection.
 * @returns {Promise<import('@capacitor-community/sqlite').SQLiteDBConnection>}
 */
export async function getDB() {
  if (_db) return _db

  // Dynamic import -- the package is only bundled for mobile builds
  const { CapacitorSQLite, SQLiteConnection } = await import(
    '@capacitor-community/sqlite'
  )

  const sqlite = new SQLiteConnection(CapacitorSQLite)

  // Check connection consistency on Android/iOS
  const retCC = (await sqlite.checkConnectionsConsistency()).result
  const isConn = (await sqlite.isConnection('opengym_sync', false)).result

  let db
  if (retCC && isConn) {
    db = await sqlite.retrieveConnection('opengym_sync', false)
  } else {
    db = await sqlite.createConnection(
      'opengym_sync',
      false,
      'no-encryption',
      1,
      false
    )
  }

  await db.open()
  await initDB(db)

  _db = db
  return _db
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Queues an upsert operation for the given entity/record.
 * Uses INSERT OR REPLACE so repeated changes for the same (entity, record_id)
 * overwrite the previous pending payload -- only the latest version is pushed.
 *
 * @param {string} entity   - e.g. 'workouts', 'routines'
 * @param {string} recordId - record's unique identifier
 * @param {object} payload  - the full record object to sync
 */
export async function queueUpsert(entity, recordId, payload) {
  if (!MOBILE) return
  const db = await getDB()
  const sql = `
    INSERT OR REPLACE INTO sync_queue (id, entity, record_id, operation, payload, queued_at, synced_at)
    VALUES (?, ?, ?, 'upsert', ?, ?, NULL)
  `
  await db.run(sql, [makeId(), entity, recordId, JSON.stringify(payload), Date.now()])
}

/**
 * Queues a delete operation for the given entity/record.
 * The server will remove the record from Supabase on next push.
 *
 * @param {string} entity   - e.g. 'workouts'
 * @param {string} recordId - record's unique identifier
 */
export async function queueDelete(entity, recordId) {
  if (!MOBILE) return
  const db = await getDB()
  const sql = `
    INSERT OR REPLACE INTO sync_queue (id, entity, record_id, operation, payload, queued_at, synced_at)
    VALUES (?, ?, ?, 'delete', '{}', ?, NULL)
  `
  await db.run(sql, [makeId(), entity, recordId, Date.now()])
}

/**
 * Returns all pending (un-synced) rows from sync_queue.
 * @returns {Promise<Array<{id, entity, record_id, operation, payload, queued_at}>>}
 */
export async function getPendingChanges() {
  if (!MOBILE) return []
  const db = await getDB()
  const result = await db.query(
    'SELECT * FROM sync_queue WHERE synced_at IS NULL ORDER BY queued_at ASC'
  )
  return (result.values || []).map((row) => ({
    ...row,
    payload: (() => {
      try {
        return JSON.parse(row.payload)
      } catch {
        return {}
      }
    })(),
  }))
}

/**
 * Marks a list of sync_queue rows as successfully synced.
 * @param {string[]} ids - array of sync_queue row IDs
 */
export async function markSynced(ids) {
  if (!MOBILE || !ids || ids.length === 0) return
  const db = await getDB()
  const placeholders = ids.map(() => '?').join(', ')
  await db.run(
    `UPDATE sync_queue SET synced_at = ? WHERE id IN ()`,
    [Date.now(), ...ids]
  )
}

/**
 * Returns the last successful pull timestamp (milliseconds since epoch).
 * Returns 0 if never pulled.
 * @returns {Promise<number>}
 */
export async function getLastPulledAt() {
  if (!MOBILE) return 0
  const db = await getDB()
  const result = await db.query(
    "SELECT value FROM sync_meta WHERE key = 'last_pulled_at'"
  )
  const row = result.values?.[0]
  return row ? parseInt(row.value, 10) || 0 : 0
}

/**
 * Persists the last successful pull timestamp.
 * @param {number} ts - milliseconds since epoch
 */
export async function setLastPulledAt(ts) {
  if (!MOBILE) return
  const db = await getDB()
  await db.run(
    "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('last_pulled_at', ?)",
    [String(ts)]
  )
}

/**
 * Removes all already-synced rows from sync_queue to keep the DB small.
 * Safe to call periodically (e.g. after each successful sync cycle).
 */
export async function clearSyncQueue() {
  if (!MOBILE) return
  const db = await getDB()
  await db.run('DELETE FROM sync_queue WHERE synced_at IS NOT NULL')
}

/**
 * Wipes all rows from sync_queue and sync_meta.
 * Intended for development/debugging only -- never call in production flows.
 */
export async function resetDB() {
  if (!MOBILE) return
  const db = await getDB()
  await db.run('DELETE FROM sync_queue')
  await db.run('DELETE FROM sync_meta')
  console.warn('[db] resetDB: sync_queue and sync_meta cleared')
}
