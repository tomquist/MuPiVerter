// Writes a conversion plan into an NG database: a fresh one, or the database of an NG backup (merge).
import type { Database, SqlJsStatic } from 'sql.js'
import { NG_DEFAULT_BOX_SETTINGS } from './ng-default-settings.ts'
import { all, createDatabase, migrate, NG_SCHEMA_VERSION, NG_VERSION, rfc3339Nano, scalar, schemaVersion } from './ng-schema.ts'
import { MAX_SOURCE_REF_BYTES, type Plan } from './plan.ts'
import type { Note } from './types.ts'
import { errorMessage, randomBytes, toHex } from './util.ts'

const VALID_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export interface BaseDatabase {
  db: Database
  /** schema version the database had in the NG backup */
  version: number
}

export interface WriteOptions {
  base: BaseDatabase | null
  mode: 'append' | 'replace'
  /** admin password hash to set, or '' to keep the one of the base */
  adminHash: string
  now?: Date
}

export interface WrittenDatabase {
  bytes: Uint8Array
  notes: Note[]
  schema: number
  rowsWritten: number
  cardsWritten: number
  positionsWritten: number
  languages: string[]
}

/** Opens the database of an NG backup and checks it the way NG's restore does. */
export function openBaseDatabase(SQL: SqlJsStatic, bytes: Uint8Array): BaseDatabase {
  let db: Database | undefined
  try {
    db = new SQL.Database(bytes)
    const check = scalar(db, 'PRAGMA integrity_check')
    if (check !== 'ok') throw new Error(`integrity check: ${check}`)
  } catch (error) {
    db?.close()
    throw new Error(`The database of the NG backup cannot be used: ${errorMessage(error)}`)
  }
  const version = schemaVersion(db)
  if (version === 0) {
    db.close()
    throw new Error('The NG backup holds no MuPiBox NG database.')
  }
  return { db, version }
}

/** Language settings of an NG database (box.settings), or null. */
export function readBoxLanguages(db: Database): { language: string; admin_language: string } | null {
  const value = scalar(db, "SELECT value FROM settings WHERE key='box.settings'")
  if (typeof value !== 'string' || !value) return null
  try {
    const s = JSON.parse(value)
    return { language: String(s.language ?? ''), admin_language: String(s.admin_language ?? '') }
  } catch {
    return null
  }
}

/**
 * box.settings of a fresh box: NG's defaults with the language and the volumes of the conversion. NG fills in only a
 * few newer display values when it restores a backup and then validates the object, so every value must be present.
 */
export function boxSettings(plan: Pick<Plan, 'language' | 'audio'>): Record<string, unknown> {
  const defaults = NG_DEFAULT_BOX_SETTINGS
  return {
    ...structuredClone(defaults),
    language: plan.language,
    admin_language: plan.language,
    tts: { ...defaults.tts, language: plan.language },
    // absolute volumes (startup_volume_relative is off in NG's defaults), on the same 0–100 scale as Classic
    audio: plan.audio ? { ...defaults.audio, ...plan.audio } : { ...defaults.audio },
  }
}

/** Writes `plan` into a new database or into `options.base`. Owns (and closes) the database. */
export function writeDatabase(SQL: SqlJsStatic, plan: Plan, options: WriteOptions): WrittenDatabase {
  const now = options.now ?? new Date()
  const stamp = rfc3339Nano(now)
  const notes: Note[] = []
  const db = options.base ? options.base.db : createDatabase(SQL, now)
  try {
    if (options.base) {
      const from = migrate(db, now)
      if (from < NG_SCHEMA_VERSION) notes.push({ level: 'info', text: `The NG backup's database was upgraded from schema ${from} to ${NG_SCHEMA_VERSION} (NG ${NG_VERSION}), as NG does at start.` })
      if (from > NG_SCHEMA_VERSION) notes.push({ level: 'warning', text: `The NG backup comes from a newer NG version (schema ${from}); this converter knows schema ${NG_SCHEMA_VERSION}. The content is added with the columns it knows.` })
    }
    db.run('PRAGMA foreign_keys=ON')
    db.run('BEGIN')

    // ---- settings --------------------------------------------------------------------------------------------------
    let languages: string[] = [plan.language]
    if (options.base) {
      const box = readBoxLanguages(db)
      if (!box) throw new Error('The NG backup has no box settings (box.settings); NG would refuse to restore it.')
      languages = [box.admin_language || box.language, box.language].filter((l) => VALID_ID.test(l))
    } else {
      db.run('INSERT INTO settings(key,value,updated_at) VALUES(?,?,?)', ['box.settings', JSON.stringify(boxSettings(plan)), stamp])
    }
    if (!languages.length) languages = [plan.language]
    languages = [...new Set(languages)]
    if (options.adminHash) {
      db.run('INSERT INTO settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at', ['admin.password_hash', options.adminHash, stamp])
    }

    // ---- replace: clear the content of the NG backup -----------------------------------------------------------------
    if (options.base && options.mode === 'replace') {
      db.run('DELETE FROM navigation_labels')
      db.run('UPDATE navigation_nodes SET parent_id=NULL')
      db.run('DELETE FROM navigation_nodes')
      db.run('DELETE FROM spotify_content_items')
      db.run('DELETE FROM radio_stations')
      db.run('DELETE FROM external_content_items')
      // cards that pointed at the removed entries (other cards keep working: albums, folders, Audible, actions)
      db.run("DELETE FROM rfid_bindings WHERE target_type IN ('navigation-row','radio-station')")
      notes.push({ level: 'info', text: 'Replace mode: the categories and media of the NG backup were removed; its settings, progress and other RFID cards were kept.' })
    }

    // ---- ids -----------------------------------------------------------------------------------------------------
    const usedIds = new Set(all(db, 'SELECT id FROM navigation_nodes').map((r) => String(r.id)))
    const base36 = now.getTime()
    let counter = 0
    const nextId = (prefix: string): string => {
      let id: string
      do {
        counter++
        id = `${prefix}-${base36}-${counter}`
      } while (usedIds.has(id))
      usedIds.add(id)
      return id
    }

    // ---- categories and rows -------------------------------------------------------------------------------------
    const existingCategories = all(db, "SELECT n.id, n.sort_order, l.label FROM navigation_nodes n LEFT JOIN navigation_labels l ON l.node_id=n.id WHERE n.node_type='category' AND n.parent_id IS NULL")
    let categoryOrder = Number(scalar(db, "SELECT COALESCE(MAX(sort_order),-1) FROM navigation_nodes WHERE node_type='category' AND parent_id IS NULL")) + 1
    const insertNode = db.prepare(
      'INSERT INTO navigation_nodes(id,parent_id,node_type,sort_order,enabled,provider,source_type,source_ref,sort_mode,display_mode,flatten_children,collection,offline_cache_mode,child_offline_downloads) VALUES(?,?,?,?,1,?,?,?,?,?,?,?,?,?)',
    )
    const insertLabel = db.prepare('INSERT INTO navigation_labels(node_id,language,label) VALUES(?,?,?)')
    const labelNode = (id: string, text: string) => {
      for (const language of languages) insertLabel.run([id, language, text])
    }
    const existingSpotify = new Set(all(db, 'SELECT id FROM spotify_content_items').map((r) => String(r.id)))
    const insertSpotify = db.prepare(
      'INSERT INTO spotify_content_items(id,row_id,provider_type,provider_id,provider_uri,provider_name,display_name,sort_order,created_at,artwork_url,artwork_cache_path,playback_sort) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
    )
    const insertRadio = db.prepare(
      'INSERT INTO radio_stations(id,row_id,name,display_name,stream_url,sort_order,created_at,artwork_url,artwork_cache_path) VALUES(?,?,?,?,?,?,?,?,?)',
    )
    let rowsWritten = 0
    try {
      for (const category of plan.categories) {
        let categoryId: string | null = null
        let rowOrder = 0
        if (options.base && options.mode !== 'replace') {
          const wanted = category.label.toLocaleLowerCase()
          const match = existingCategories.find((c) => String(c.label ?? '').toLocaleLowerCase() === wanted)
          if (match) {
            categoryId = String(match.id)
            rowOrder = Number(scalar(db, 'SELECT COALESCE(MAX(sort_order),-1) FROM navigation_nodes WHERE parent_id=?', [categoryId])) + 1
            notes.push({ level: 'info', text: `The Classic category "${category.label}" was added to the existing NG category of that name.` })
          }
        }
        if (!categoryId) {
          categoryId = nextId('category')
          insertNode.run([categoryId, null, 'category', categoryOrder++, '', '', '', category.sort_mode, 'inherit', 0, 0, 'off', 0])
          labelNode(categoryId, category.label)
        }
        // ids first: mixed collections name their members
        const rowIds = new Map(category.rows.map((row) => [row, (row.id = nextId('media'))]))
        for (const row of category.rows) {
          const rowId = rowIds.get(row) ?? ''
          if (row.members) {
            row.source_ref = JSON.stringify(row.members.map((m) => rowIds.get(m)))
            // NG takes a source of at most 2048 bytes: a tile with that many kinds of media keeps them as rows of their own
            if (row.source_ref.length > MAX_SOURCE_REF_BYTES) {
              row.id = ''
              notes.push({ level: 'warning', text: `"${row.label}" holds too many media for one NG collection (${row.members.length}); they are shown one by one in the category, and RFID cards of the tile itself are left out.` })
              continue
            }
          }
          insertNode.run([
            rowId,
            categoryId,
            'row',
            rowOrder++,
            row.provider,
            row.source_type,
            row.source_ref,
            row.sort_mode,
            row.display_mode,
            row.flatten_children ? 1 : 0,
            row.collection ? 1 : 0,
            row.offline_cache_mode,
            row.child_offline_downloads ? 1 : 0,
          ])
          labelNode(rowId, row.label)
          rowsWritten++
          row.spotify.forEach((item, index) => {
            if (existingSpotify.has(item.id)) {
              notes.push({ level: 'warning', text: `Spotify ${item.provider_type} "${item.display_name}" is already in the NG backup; NG keeps it in one place, so it stays where it is.` })
              return
            }
            existingSpotify.add(item.id)
            insertSpotify.run([item.id, rowId, item.provider_type, item.provider_id, item.provider_uri, item.provider_name, item.display_name, index, stamp, item.artwork_url, '', item.playback_sort])
          })
          row.radio.forEach((station, index) => {
            insertRadio.run([station.id, rowId, station.name, station.display_name, station.stream_url, index, stamp, station.artwork_url, station.artwork_cache_path])
          })
        }
      }
    } finally {
      insertNode.free()
      insertLabel.free()
      insertSpotify.free()
      insertRadio.free()
    }

    // ---- RFID cards ----------------------------------------------------------------------------------------------
    let cardsWritten = 0
    const insertCard = db.prepare('INSERT INTO rfid_bindings(id,reader_id,tag_uid,target_type,target_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
    try {
      for (const card of plan.rfid) {
        const targetId = typeof card.target_id === 'object' ? card.target_id.id : card.target_id
        if (!targetId) continue
        const existing = scalar(db, 'SELECT id FROM rfid_bindings WHERE tag_uid=?', [card.tag_uid])
        if (existing !== undefined && existing !== null) {
          if (options.mode === 'replace') {
            db.run('DELETE FROM rfid_bindings WHERE id=?', [existing])
          } else {
            notes.push({ level: 'warning', text: `RFID card ${card.tag_uid} (${card.title}) is already assigned in the NG backup and was left as it is there.` })
            continue
          }
        }
        // NG names a binding after its card (store/rfid.go); an id that is taken already gets a random one
        const taken = scalar(db, 'SELECT count(*) FROM rfid_bindings WHERE id=?', [`rfid-${card.tag_uid}`])
        insertCard.run([taken ? `rfid-${toHex(randomBytes(12))}` : `rfid-${card.tag_uid}`, null, card.tag_uid, card.target_type, targetId, stamp, stamp])
        cardsWritten++
      }
    } finally {
      insertCard.free()
    }

    // ---- play positions ------------------------------------------------------------------------------------------
    // (a merge keeps the positions the NG box has: they are newer than those of Classic)
    let positionsWritten = 0
    const insertProgress = db.prepare(
      'INSERT OR IGNORE INTO playback_progress(provider,account_id,media_id,position_ms,duration_ms,context_id,item_index,completed,updated_at,title,subtitle,context_title) VALUES(?,?,?,?,?,?,?,0,?,?,?,?)',
    )
    try {
      for (const p of plan.progress) {
        insertProgress.run([p.provider, p.account_id, p.media_id, p.position_ms, p.duration_ms, p.context_id, p.item_index, p.updated_at, p.title, p.subtitle, p.context_title])
        positionsWritten += db.getRowsModified()
      }
    } finally {
      insertProgress.free()
    }
    if (positionsWritten < plan.progress.length) {
      notes.push({ level: 'info', text: `${plan.progress.length - positionsWritten} play position(s) of Classic were left out: the NG backup has its own for those tracks.` })
    }

    db.run('COMMIT')

    const check = scalar(db, 'PRAGMA integrity_check')
    if (check !== 'ok') throw new Error(`integrity check of the new database failed: ${check}`)
    const fk = all(db, 'PRAGMA foreign_key_check')
    if (fk.length) throw new Error(`foreign key check of the new database failed: ${JSON.stringify(fk[0])}`)

    const schema = schemaVersion(db)
    const bytes = db.export()
    return { bytes, notes, schema, rowsWritten, cardsWritten, positionsWritten, languages }
  } catch (error) {
    try {
      db.run('ROLLBACK')
    } catch {
      // no transaction open
    }
    throw error
  } finally {
    db.close()
  }
}

