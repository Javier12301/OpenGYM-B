// Sync bookkeeping for OpenGYM: the pull cursor and the "there are unpushed local edits"
// flag. Native builds keep them in SQLite; the web keeps the same two values in
// localStorage. They used to be MOBILE-only no-ops, which left the web client with no
// cursor and no way to say it was clean -- so sync.js assumed it was always dirty and
// pushed an empty state over the account. Same names, same async shape, both platforms.
import { MOBILE } from './mobile.js'

/** @type {import('@capacitor-community/sqlite').SQLiteDBConnection | null} */
let _db = null

const CREATE_SYNC_META = `
  CREATE TABLE IF NOT EXISTS sync_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`

async function initDB(db) {
  await db.execute('DROP TABLE IF EXISTS sync_queue')
  await db.execute(CREATE_SYNC_META)
}

export async function getDB() {
  if (_db) return _db

  const { CapacitorSQLite, SQLiteConnection } = await import(
    '@capacitor-community/sqlite'
  )
  const sqlite = new SQLiteConnection(CapacitorSQLite)
  const retCC = (await sqlite.checkConnectionsConsistency()).result
  const isConn = (await sqlite.isConnection('opengym_sync', false)).result
  const db = retCC && isConn
    ? await sqlite.retrieveConnection('opengym_sync', false)
    : await sqlite.createConnection('opengym_sync', false, 'no-encryption', 1, false)

  await db.open()
  await initDB(db)
  _db = db
  return _db
}

const WEB = { cursor: 'gym_sync_last_pulled_at', dirty: 'gym_sync_dirty', base: 'gym_sync_base' }
const webGet = k => { try { return localStorage.getItem(k) } catch (e) { return null } }
const webSet = (k, v) => { try { localStorage.setItem(k, v) } catch (e) { /* private mode */ } }

export async function getLastPulledAt() {
  if (!MOBILE) return parseInt(webGet(WEB.cursor), 10) || 0
  const db = await getDB()
  const result = await db.query(
    "SELECT value FROM sync_meta WHERE key = 'last_pulled_at'"
  )
  const row = result.values?.[0]
  return row ? parseInt(row.value, 10) || 0 : 0
}

export async function setLastPulledAt(ts) {
  if (!MOBILE) return webSet(WEB.cursor, String(ts))
  const db = await getDB()
  await db.run(
    "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('last_pulled_at', ?)",
    [String(ts)]
  )
}

export async function setDirty(dirty) {
  if (!MOBILE) return webSet(WEB.dirty, dirty ? '1' : '0')
  const db = await getDB()
  await db.run(
    "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('dirty', ?)",
    [dirty ? '1' : '0']
  )
}

export async function isDirty() {
  if (!MOBILE) return webGet(WEB.dirty) === '1'
  const db = await getDB()
  const result = await db.query("SELECT value FROM sync_meta WHERE key = 'dirty'")
  return result.values?.[0]?.value === '1'
}

// Sync v2 base: the last state this device and the server agreed on, with its revision and the
// account it belongs to (a base from another account is worthless and is ignored).
export async function loadBase(userId) {
  let raw
  if (!MOBILE) raw = webGet(WEB.base)
  else {
    const db = await getDB()
    raw = (await db.query("SELECT value FROM sync_meta WHERE key = 'base'")).values?.[0]?.value
  }
  try {
    const b = raw ? JSON.parse(raw) : null
    return b && b.userId === userId && Number.isFinite(b.rev) ? { rev: b.rev, state: b.state, sid: b.sid } : null
  } catch { return null }
}

export async function saveBase(userId, { rev, state, sid }) {
  const raw = JSON.stringify({ userId, rev, state, sid })
  if (!MOBILE) return webSet(WEB.base, raw)
  const db = await getDB()
  await db.run("INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('base', ?)", [raw])
}

export async function resetDB() {
  if (!MOBILE) { webSet(WEB.cursor, '0'); webSet(WEB.dirty, '0'); try { localStorage.removeItem(WEB.base) } catch { /* */ } return }
  const db = await getDB()
  await db.run('DELETE FROM sync_meta')
  console.warn('[db] resetDB: sync_meta cleared')
}
