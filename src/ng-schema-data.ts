// MuPiBox NG database schema (schema version 28, NG 1.1.0).
// Generated from the SQL strings in the NG 1.1.0 release binary (Store.migrate). Do not edit by hand:
// every statement is replayed in this order, exactly as NG runs it on a fresh database.

export const NG_SCHEMA_VERSION = 28
export const NG_VERSION = '1.1.0'

export const PRELUDE: readonly string[] = [
  "PRAGMA foreign_keys=ON",
  "CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)"
]

/** migrations[n] = statements of migration n (the version row is inserted after them). */
export const MIGRATIONS: Readonly<Record<number, readonly string[]>> = {
  1: [
    "CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)",
    "CREATE TABLE navigation_nodes(\n     id TEXT PRIMARY KEY,\n     parent_id TEXT REFERENCES navigation_nodes(id) ON DELETE CASCADE,\n     node_type TEXT NOT NULL CHECK(node_type IN ('category','row')),\n     sort_order INTEGER NOT NULL,\n     enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),\n     provider TEXT NOT NULL DEFAULT ''\n   )",
    "CREATE INDEX navigation_parent_sort ON navigation_nodes(parent_id,sort_order)",
    "CREATE TABLE navigation_labels(\n     node_id TEXT NOT NULL REFERENCES navigation_nodes(id) ON DELETE CASCADE,\n     language TEXT NOT NULL,\n     label TEXT NOT NULL,\n     PRIMARY KEY(node_id,language)\n   )",
    "CREATE TABLE playback_progress(\n     provider TEXT NOT NULL,\n     account_id TEXT NOT NULL DEFAULT '',\n     media_id TEXT NOT NULL,\n     position_ms INTEGER NOT NULL CHECK(position_ms>=0),\n     duration_ms INTEGER NOT NULL CHECK(duration_ms>=0),\n     context_id TEXT NOT NULL DEFAULT '',\n     item_index INTEGER NOT NULL DEFAULT 0,\n     completed INTEGER NOT NULL DEFAULT 0 CHECK(completed IN (0,1)),\n     updated_at TEXT NOT NULL,\n     PRIMARY KEY(provider,account_id,media_id)\n   )"
  ],
  2: [
    "ALTER TABLE navigation_nodes ADD COLUMN source_type TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE navigation_nodes ADD COLUMN source_ref TEXT NOT NULL DEFAULT ''"
  ],
  3: [
    "CREATE TABLE tts_voices(\n     id TEXT PRIMARY KEY,\n     engine TEXT NOT NULL,\n     language TEXT NOT NULL,\n     voice_family TEXT NOT NULL,\n     quality TEXT NOT NULL,\n     display_name TEXT NOT NULL,\n     model_path TEXT NOT NULL,\n     config_path TEXT NOT NULL,\n     license TEXT NOT NULL,\n     source_url TEXT NOT NULL,\n     speaker_id INTEGER,\n     available INTEGER NOT NULL DEFAULT 1 CHECK(available IN (0,1)),\n     installed_at TEXT NOT NULL\n   )",
    "CREATE INDEX tts_voices_language ON tts_voices(language)",
    "CREATE TABLE tts_generations(\n     id INTEGER PRIMARY KEY AUTOINCREMENT,\n     language TEXT NOT NULL,\n     voice_id TEXT NOT NULL,\n     engine TEXT NOT NULL,\n     engine_version TEXT NOT NULL,\n     voice_settings TEXT NOT NULL,\n     background_cpu_percent INTEGER NOT NULL,\n     status TEXT NOT NULL CHECK(status IN ('building','active','stale','purging')),\n     created_at TEXT NOT NULL,\n     activated_at TEXT NOT NULL DEFAULT ''\n   )",
    "CREATE INDEX tts_generations_status ON tts_generations(status)",
    "CREATE TABLE tts_state(\n     id INTEGER PRIMARY KEY CHECK(id=1),\n     current_generation_id INTEGER REFERENCES tts_generations(id)\n   )",
    "CREATE TABLE tts_cache(\n     generation_id INTEGER NOT NULL REFERENCES tts_generations(id) ON DELETE CASCADE,\n     text_hash TEXT NOT NULL,\n     file_path TEXT NOT NULL,\n     duration_ms INTEGER NOT NULL DEFAULT 0,\n     created_at TEXT NOT NULL,\n     PRIMARY KEY(generation_id,text_hash)\n   )",
    "CREATE TABLE tts_jobs(\n     id INTEGER PRIMARY KEY AUTOINCREMENT,\n     generation_id INTEGER NOT NULL REFERENCES tts_generations(id) ON DELETE CASCADE,\n     priority TEXT NOT NULL CHECK(priority IN ('high','normal','low')),\n     source_type TEXT NOT NULL,\n     source_ref TEXT NOT NULL DEFAULT '',\n     normalized_text TEXT NOT NULL,\n     text_hash TEXT NOT NULL,\n     status TEXT NOT NULL CHECK(status IN ('pending','running','done','error')) DEFAULT 'pending',\n     attempts INTEGER NOT NULL DEFAULT 0,\n     last_error TEXT NOT NULL DEFAULT '',\n     created_at TEXT NOT NULL,\n     updated_at TEXT NOT NULL,\n     UNIQUE(generation_id,text_hash)\n   )",
    "CREATE INDEX tts_jobs_dequeue ON tts_jobs(generation_id,status,priority)"
  ],
  4: [
    "CREATE TABLE spotify_content_items(\n     id TEXT PRIMARY KEY,\n     row_id TEXT NOT NULL,\n     provider_type TEXT NOT NULL CHECK(provider_type IN ('artist','album','playlist','track')),\n     provider_id TEXT NOT NULL,\n     provider_uri TEXT NOT NULL,\n     provider_name TEXT NOT NULL,\n     display_name TEXT NOT NULL,\n     sort_order INTEGER NOT NULL DEFAULT 0,\n     created_at TEXT NOT NULL\n   )",
    "CREATE INDEX spotify_content_items_row ON spotify_content_items(row_id,sort_order)",
    "CREATE TABLE spotify_metadata_cache(\n     provider_type TEXT NOT NULL,\n     provider_id TEXT NOT NULL,\n     json_data TEXT NOT NULL,\n     fetched_at TEXT NOT NULL,\n     expires_at TEXT NOT NULL,\n     PRIMARY KEY(provider_type,provider_id)\n   )"
  ],
  5: [
    "CREATE TABLE rfid_bindings(\n     id TEXT PRIMARY KEY,\n     reader_id TEXT,\n     tag_uid TEXT NOT NULL UNIQUE,\n     target_type TEXT NOT NULL CHECK(target_type IN ('local-folder','navigation-row','spotify-artist','spotify-album','spotify-playlist')),\n     target_id TEXT NOT NULL,\n     created_at TEXT NOT NULL,\n     updated_at TEXT NOT NULL\n   )"
  ],
  6: [
    "ALTER TABLE spotify_content_items ADD COLUMN artwork_url TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE spotify_content_items ADD COLUMN artwork_cache_path TEXT NOT NULL DEFAULT ''"
  ],
  7: [
    "CREATE TABLE radio_stations(\n     id TEXT PRIMARY KEY,\n     row_id TEXT NOT NULL,\n     name TEXT NOT NULL,\n     display_name TEXT NOT NULL,\n     stream_url TEXT NOT NULL,\n     sort_order INTEGER NOT NULL DEFAULT 0,\n     created_at TEXT NOT NULL,\n     artwork_url TEXT NOT NULL DEFAULT '',\n     artwork_cache_path TEXT NOT NULL DEFAULT ''\n   )",
    "CREATE INDEX radio_stations_row ON radio_stations(row_id,sort_order)"
  ],
  8: [
    "CREATE TABLE rfid_bindings_new(\n     id TEXT PRIMARY KEY,\n     reader_id TEXT,\n     tag_uid TEXT NOT NULL UNIQUE,\n     target_type TEXT NOT NULL CHECK(target_type IN ('local-folder','navigation-row','spotify-artist','spotify-album','spotify-playlist','radio-station')),\n     target_id TEXT NOT NULL,\n     created_at TEXT NOT NULL,\n     updated_at TEXT NOT NULL\n   )",
    "INSERT INTO rfid_bindings_new SELECT id,reader_id,tag_uid,target_type,target_id,created_at,updated_at FROM rfid_bindings",
    "DROP TABLE rfid_bindings",
    "ALTER TABLE rfid_bindings_new RENAME TO rfid_bindings"
  ],
  9: [
    "ALTER TABLE navigation_nodes ADD COLUMN sort_mode TEXT NOT NULL DEFAULT 'manual'"
  ],
  10: [
    "ALTER TABLE playback_progress ADD COLUMN title TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE playback_progress ADD COLUMN subtitle TEXT NOT NULL DEFAULT ''",
    "ALTER TABLE playback_progress ADD COLUMN context_title TEXT NOT NULL DEFAULT ''"
  ],
  11: [
    "ALTER TABLE navigation_nodes ADD COLUMN flatten_children INTEGER NOT NULL DEFAULT 0 CHECK(flatten_children IN (0,1))"
  ],
  12: [
    "CREATE TABLE rfid_bindings_new(\n     id TEXT PRIMARY KEY,\n     reader_id TEXT,\n     tag_uid TEXT NOT NULL UNIQUE,\n     target_type TEXT NOT NULL CHECK(target_type IN ('local-folder','navigation-row','spotify-artist','spotify-album','spotify-playlist','radio-station','ard-sounds-episode')),\n     target_id TEXT NOT NULL,\n     created_at TEXT NOT NULL,\n     updated_at TEXT NOT NULL\n   )",
    "INSERT INTO rfid_bindings_new SELECT id,reader_id,tag_uid,target_type,target_id,created_at,updated_at FROM rfid_bindings",
    "DROP TABLE rfid_bindings",
    "ALTER TABLE rfid_bindings_new RENAME TO rfid_bindings"
  ],
  13: [
    "ALTER TABLE navigation_nodes ADD COLUMN offline_cache_mode TEXT NOT NULL DEFAULT 'off'",
    "ALTER TABLE navigation_nodes ADD COLUMN child_offline_downloads INTEGER NOT NULL DEFAULT 0 CHECK(child_offline_downloads IN (0,1))"
  ],
  14: [
    "ALTER TABLE navigation_nodes ADD COLUMN display_mode TEXT NOT NULL DEFAULT 'inherit' CHECK(display_mode IN ('inherit','vertical','horizontal','coverflow'))"
  ],
  15: [
    "CREATE TABLE external_content_items(\n     id TEXT PRIMARY KEY,\n     row_id TEXT NOT NULL,\n     provider TEXT NOT NULL CHECK(provider IN ('music-assistant','jellyfin')),\n     media_type TEXT NOT NULL,\n     provider_id TEXT NOT NULL,\n     provider_uri TEXT NOT NULL,\n     source TEXT NOT NULL DEFAULT '',\n     name TEXT NOT NULL,\n     subtitle TEXT NOT NULL DEFAULT '',\n     sort_order INTEGER NOT NULL DEFAULT 0,\n     created_at TEXT NOT NULL,\n     artwork_url TEXT NOT NULL DEFAULT '',\n     artwork_cache_path TEXT NOT NULL DEFAULT '',\n     UNIQUE(row_id,provider,provider_uri)\n   )",
    "CREATE INDEX external_content_items_row ON external_content_items(row_id,sort_order)"
  ],
  16: [
    "UPDATE navigation_nodes SET sort_mode='alpha_asc' WHERE node_type='category' AND (sort_mode='' OR sort_mode='manual')"
  ],
  17: [
    "ALTER TABLE navigation_nodes ADD COLUMN collection INTEGER NOT NULL DEFAULT 0 CHECK(collection IN (0,1))",
    "UPDATE navigation_nodes SET collection=1 WHERE node_type='row' AND provider='audible' AND source_type='collection'"
  ],
  18: [
    "CREATE TABLE spotify_content_items_new(\n     id TEXT PRIMARY KEY,\n     row_id TEXT NOT NULL,\n     provider_type TEXT NOT NULL CHECK(provider_type IN ('artist','album','playlist','show','track')),\n     provider_id TEXT NOT NULL,\n     provider_uri TEXT NOT NULL,\n     provider_name TEXT NOT NULL,\n     display_name TEXT NOT NULL,\n     sort_order INTEGER NOT NULL DEFAULT 0,\n     created_at TEXT NOT NULL,\n     artwork_url TEXT NOT NULL DEFAULT '',\n     artwork_cache_path TEXT NOT NULL DEFAULT ''\n   )",
    "INSERT INTO spotify_content_items_new(id,row_id,provider_type,provider_id,provider_uri,provider_name,display_name,sort_order,created_at,artwork_url,artwork_cache_path)\nSELECT id,row_id,provider_type,provider_id,provider_uri,provider_name,display_name,sort_order,created_at,artwork_url,artwork_cache_path FROM spotify_content_items",
    "DROP TABLE spotify_content_items",
    "ALTER TABLE spotify_content_items_new RENAME TO spotify_content_items",
    "CREATE INDEX spotify_content_items_row ON spotify_content_items(row_id,sort_order)"
  ],
  19: [
    "CREATE TABLE IF NOT EXISTS battery_samples (\n            timestamp INTEGER PRIMARY KEY,\n            percent INTEGER,\n            voltage_mv INTEGER,\n            current_ma INTEGER,\n            temperature_c REAL,\n            charging INTEGER NOT NULL,\n            external_power INTEGER NOT NULL,\n            battery_present INTEGER NOT NULL,\n            charger_state TEXT NOT NULL DEFAULT ''\n        )"
  ],
  20: [
    "ALTER TABLE battery_samples ADD COLUMN power_state TEXT"
  ],
  21: [
    "CREATE TABLE rfid_bindings_new(\n     id TEXT PRIMARY KEY,\n     reader_id TEXT,\n     tag_uid TEXT NOT NULL UNIQUE,\n     target_type TEXT NOT NULL CHECK(target_type IN ('local-folder','navigation-row','spotify-artist','spotify-album','spotify-playlist','radio-station','ard-sounds-episode','audible-book')),\n     target_id TEXT NOT NULL,\n     created_at TEXT NOT NULL,\n     updated_at TEXT NOT NULL\n   )",
    "INSERT INTO rfid_bindings_new SELECT id,reader_id,tag_uid,target_type,target_id,created_at,updated_at FROM rfid_bindings",
    "DROP TABLE rfid_bindings",
    "ALTER TABLE rfid_bindings_new RENAME TO rfid_bindings"
  ],
  22: [
    "CREATE TABLE IF NOT EXISTS admin_sessions (\n\t\t\ttoken_digest TEXT PRIMARY KEY,\n\t\t\texpires_at INTEGER NOT NULL\n\t\t)"
  ],
  23: [
    "CREATE TABLE rfid_bindings_reward_new(\n\t\t\t id TEXT PRIMARY KEY, reader_id TEXT, tag_uid TEXT NOT NULL UNIQUE,\n\t\t\t target_type TEXT NOT NULL CHECK(target_type IN\n\t\t\t ('local-folder','navigation-row','spotify-artist','spotify-album',\n\t\t\t  'spotify-playlist','radio-station','ard-sounds-episode','audible-book',\n\t\t\t  'player-action','reward-daily-time')),\n\t\t\t target_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
    "INSERT INTO rfid_bindings_reward_new\n\t\t\t SELECT id,reader_id,tag_uid,target_type,target_id,created_at,updated_at FROM rfid_bindings",
    "DROP TABLE rfid_bindings",
    "ALTER TABLE rfid_bindings_reward_new RENAME TO rfid_bindings",
    "CREATE TABLE IF NOT EXISTS rfid_reward_cards (\n\t\t\t binding_id TEXT PRIMARY KEY REFERENCES rfid_bindings(id) ON DELETE CASCADE,\n\t\t\t name TEXT NOT NULL, minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND 240),\n\t\t\t issuance INTEGER NOT NULL DEFAULT 1 CHECK(issuance > 0),\n\t\t\t enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),\n\t\t\t created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS rfid_reward_redemptions (\n\t\t\t id TEXT PRIMARY KEY, reward_id TEXT NOT NULL, tag_uid TEXT NOT NULL,\n\t\t\t issuance INTEGER NOT NULL, day_key TEXT NOT NULL,\n\t\t\t minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND 240),\n\t\t\t redeemed_at_utc TEXT NOT NULL,\n\t\t\t UNIQUE(reward_id, issuance), UNIQUE(tag_uid, issuance))",
    "CREATE INDEX IF NOT EXISTS rfid_reward_day ON rfid_reward_redemptions(day_key)"
  ],
  24: [
    "CREATE TABLE IF NOT EXISTS spotify_artist_album_exclusions (\n\t\t\tartist_id TEXT NOT NULL,\n\t\t\talbum_key TEXT NOT NULL,\n\t\t\tcreated_at TEXT NOT NULL,\n\t\t\tPRIMARY KEY (artist_id,album_key)\n\t\t)"
  ],
  25: [
    "CREATE TABLE IF NOT EXISTS media_favorites(\n            media_key TEXT PRIMARY KEY,\n            item_json TEXT NOT NULL,\n            added_at TEXT NOT NULL\n        )"
  ],
  26: [
    "CREATE TABLE IF NOT EXISTS listening_history(\n\t\t\t provider TEXT NOT NULL, account_id TEXT NOT NULL DEFAULT '', media_id TEXT NOT NULL,\n\t\t\t context_id TEXT NOT NULL DEFAULT '', position_ms INTEGER NOT NULL DEFAULT 0,\n\t\t\t duration_ms INTEGER NOT NULL DEFAULT 0, completed INTEGER NOT NULL DEFAULT 0,\n\t\t\t play_count INTEGER NOT NULL DEFAULT 0, cycle_completed INTEGER NOT NULL DEFAULT 0,\n\t\t\t updated_at TEXT NOT NULL, PRIMARY KEY(provider, account_id, media_id))",
    "CREATE INDEX IF NOT EXISTS listening_history_context ON listening_history(provider,context_id)",
    "CREATE TABLE IF NOT EXISTS listening_overrides(\n\t\t\t media_key TEXT PRIMARY KEY, status TEXT NOT NULL CHECK(status IN ('completed','unheard')),\n\t\t\t updated_at TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS listening_album_completions(\n\t\t\t media_key TEXT PRIMARY KEY, completed_at TEXT NOT NULL)",
    "INSERT OR IGNORE INTO listening_history(provider,account_id,media_id,context_id,position_ms,duration_ms,completed,play_count,cycle_completed,updated_at)\n\t\t\t SELECT provider,account_id,media_id,context_id,position_ms,duration_ms,completed,\n\t\t\t CASE WHEN completed=1 THEN 1 ELSE 0 END, completed, updated_at FROM playback_progress"
  ],
  27: [
    "ALTER TABLE spotify_content_items ADD COLUMN playback_sort TEXT NOT NULL DEFAULT 'spotify' CHECK(playback_sort IN ('spotify','added_desc','added_asc'))"
  ],
  28: [
    "CREATE TEMP TABLE rfid_rewards_backup AS SELECT * FROM rfid_reward_cards",
    "DROP TABLE rfid_reward_cards",
    "CREATE TABLE rfid_bindings_app_new (\n\t\t\t id TEXT PRIMARY KEY, reader_id TEXT, tag_uid TEXT NOT NULL UNIQUE,\n\t\t\t target_type TEXT NOT NULL CHECK(target_type IN ('local-folder','navigation-row','spotify-artist','spotify-album','spotify-playlist','radio-station','ard-sounds-episode','audible-book','player-action','reward-daily-time','community-app')),\n\t\t\t target_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
    "INSERT INTO rfid_bindings_app_new SELECT * FROM rfid_bindings",
    "DROP TABLE rfid_bindings",
    "ALTER TABLE rfid_bindings_app_new RENAME TO rfid_bindings",
    "CREATE TABLE rfid_reward_cards (\n\t\t\t binding_id TEXT PRIMARY KEY REFERENCES rfid_bindings(id) ON DELETE CASCADE,\n\t\t\t name TEXT NOT NULL, minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND 240),\n\t\t\t issuance INTEGER NOT NULL DEFAULT 1 CHECK(issuance > 0),\n\t\t\t enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),\n\t\t\t created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
    "INSERT INTO rfid_reward_cards SELECT * FROM rfid_rewards_backup",
    "DROP TABLE rfid_rewards_backup"
  ]
}

export const POST_MIGRATION: readonly string[] = [
  "CREATE TABLE IF NOT EXISTS audible_cloud_positions(\n            asin TEXT PRIMARY KEY,\n            position_ms INTEGER NOT NULL,\n            updated_at TEXT NOT NULL\n        )"
]
