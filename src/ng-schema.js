// Builds and upgrades MuPiBox NG databases with sql.js, replaying the migrations exactly as NG's Store.migrate does.
import { MIGRATIONS, NG_SCHEMA_VERSION, POST_MIGRATION, PRELUDE } from './ng-schema-data.js'

export { NG_SCHEMA_VERSION, NG_VERSION } from './ng-schema-data.js'

/** Go's time.RFC3339Nano for a JS Date: trailing zeros of the fraction are dropped, UTC is written as "Z". */
export function rfc3339Nano(date = new Date()) {
  const iso = date.toISOString() // 2026-12-13T07:16:56.800Z
  const [main, fraction] = iso.slice(0, -1).split('.')
  const frac = (fraction || '').replace(/0+$/, '')
  return frac ? `${main}.${frac}Z` : `${main}Z`
}

function scalar(db, sql, params = []) {
  const stmt = db.prepare(sql)
  try {
    stmt.bind(params)
    return stmt.step() ? stmt.get()[0] : undefined
  } finally {
    stmt.free()
  }
}

/** The schema version of an NG database (0 for an empty one). */
export function schemaVersion(db) {
  const exists = scalar(db, "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='schema_migrations'")
  if (!exists) return 0
  return Number(scalar(db, 'SELECT COALESCE(MAX(version),0) FROM schema_migrations')) || 0
}

/**
 * Brings `db` from its schema version up to NG_SCHEMA_VERSION. Returns the version it had before.
 * A database newer than this tool knows is left as it is (NG itself rejects running an older version on it,
 * but restoring content into it only needs the tables and columns this tool writes).
 */
export function migrate(db, now = new Date()) {
  for (const sql of PRELUDE) db.run(sql)
  const from = schemaVersion(db)
  for (let version = from + 1; version <= NG_SCHEMA_VERSION; version++) {
    db.run('BEGIN')
    try {
      for (const sql of MIGRATIONS[version]) {
        if (version === 20 && sql.includes('ADD COLUMN power_state')) {
          const has = scalar(db, "SELECT count(*) FROM pragma_table_info('battery_samples') WHERE name='power_state'")
          if (has) continue
        }
        if (version === 27 && sql.includes('ADD COLUMN playback_sort')) {
          const has = scalar(db, "SELECT count(*) FROM pragma_table_info('spotify_content_items') WHERE name='playback_sort'")
          if (has) continue
        }
        db.run(sql)
      }
      db.run('INSERT INTO schema_migrations(version,applied_at) VALUES(?,?)', [version, rfc3339Nano(now)])
      db.run('COMMIT')
    } catch (error) {
      db.run('ROLLBACK')
      throw new Error(`NG migration ${version} failed: ${error.message}`)
    }
  }
  for (const sql of POST_MIGRATION) db.run(sql)
  return from
}

/** A new, empty NG database at the current schema version. */
export function createDatabase(SQL, now = new Date()) {
  const db = new SQL.Database()
  migrate(db, now)
  return db
}

/** The columns of a table, in order. */
export function tableColumns(db, table) {
  const stmt = db.prepare(`SELECT name FROM pragma_table_info(?)`)
  const cols = []
  try {
    stmt.bind([table])
    while (stmt.step()) cols.push(stmt.get()[0])
  } finally {
    stmt.free()
  }
  return cols
}

export function tableExists(db, table) {
  return !!scalar(db, "SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?", [table])
}

export { scalar }
