// Builds and upgrades MuPiBox NG databases with sql.js, replaying the migrations exactly as NG's Store.migrate does.
import type { Database, SqlJsStatic, SqlValue } from 'sql.js'
import { MIGRATIONS, NG_SCHEMA_VERSION, POST_MIGRATION, PRELUDE } from './ng-schema-data.ts'
import { errorMessage } from './util.ts'

export { NG_SCHEMA_VERSION, NG_VERSION } from './ng-schema-data.ts'

/** Go's time.RFC3339Nano for a JS Date: trailing zeros of the fraction are dropped, UTC is written as "Z". */
export function rfc3339Nano(date = new Date()): string {
  const iso = date.toISOString() // 2026-12-13T07:16:56.800Z
  const [main, fraction = ''] = iso.slice(0, -1).split('.')
  const frac = fraction.replace(/0+$/, '')
  return frac ? `${main}.${frac}Z` : `${main}Z`
}

/** The first column of the first row, or undefined. */
export function scalar(db: Database, sql: string, params: SqlValue[] = []): SqlValue | undefined {
  const stmt = db.prepare(sql)
  try {
    stmt.bind(params)
    return stmt.step() ? stmt.get()[0] : undefined
  } finally {
    stmt.free()
  }
}

/** All rows as objects. */
export function all(db: Database, sql: string, params: SqlValue[] = []): Record<string, SqlValue>[] {
  const stmt = db.prepare(sql)
  const rows: Record<string, SqlValue>[] = []
  try {
    stmt.bind(params)
    while (stmt.step()) rows.push(stmt.getAsObject())
  } finally {
    stmt.free()
  }
  return rows
}

/** The schema version of an NG database (0 for an empty one). */
export function schemaVersion(db: Database): number {
  const exists = scalar(db, "SELECT count(*) FROM sqlite_master WHERE type='table' AND name='schema_migrations'")
  if (!exists) return 0
  return Number(scalar(db, 'SELECT COALESCE(MAX(version),0) FROM schema_migrations')) || 0
}

const hasColumn = (db: Database, table: string, column: string) =>
  !!scalar(db, 'SELECT count(*) FROM pragma_table_info(?) WHERE name=?', [table, column])

/**
 * Brings `db` from its schema version up to NG_SCHEMA_VERSION. Returns the version it had before.
 * A database newer than this tool knows is left as it is (NG itself rejects running an older version on it,
 * but restoring content into it only needs the tables and columns this tool writes).
 */
export function migrate(db: Database, now = new Date()): number {
  for (const sql of PRELUDE) db.run(sql)
  const from = schemaVersion(db)
  for (let version = from + 1; version <= NG_SCHEMA_VERSION; version++) {
    db.run('BEGIN')
    try {
      for (const sql of MIGRATIONS[version] ?? []) {
        // the two migrations NG runs conditionally
        if (version === 20 && sql.includes('ADD COLUMN power_state') && hasColumn(db, 'battery_samples', 'power_state')) continue
        if (version === 27 && sql.includes('ADD COLUMN playback_sort') && hasColumn(db, 'spotify_content_items', 'playback_sort')) continue
        db.run(sql)
      }
      db.run('INSERT INTO schema_migrations(version,applied_at) VALUES(?,?)', [version, rfc3339Nano(now)])
      db.run('COMMIT')
    } catch (error) {
      db.run('ROLLBACK')
      throw new Error(`NG migration ${version} failed: ${errorMessage(error)}`)
    }
  }
  for (const sql of POST_MIGRATION) db.run(sql)
  return from
}

/** A new, empty NG database at the current schema version. */
export function createDatabase(SQL: SqlJsStatic, now = new Date()): Database {
  const db = new SQL.Database()
  migrate(db, now)
  return db
}

/** The columns of a table, in order. */
export function tableColumns(db: Database, table: string): string[] {
  return all(db, 'SELECT name FROM pragma_table_info(?)', [table]).map((r) => String(r.name))
}

export function tableExists(db: Database, table: string): boolean {
  return !!scalar(db, "SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?", [table])
}
