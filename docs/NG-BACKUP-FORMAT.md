# MuPiBox NG backup format (NG 1.1.1, also restored by 1.1.0)

This description was first read out of the signed release binary of NG 1.1.0 (releases.mupibox.de) and is now
checked against NG's source (github.com/splitti/MuPiBox-NG, NG 1.1.1; file references below are to it). NG
remains the reference; this is what MuPiVerter relies on. CI restores converted backups into the official
release binaries of the pinned NG release and the one before it (`test/ng-release.json`).

## Archive

A ZIP file (Go `archive/zip`, ZIP64 understood) with:

| Entry | Content |
| --- | --- |
| `manifest.json` | written first, see below |
| `database/mupibox.db` | SQLite database (a consistent snapshot of `/var/lib/mupibox-ng/mupibox.db`) |
| `files/state/<name>` | section `state` (flat, no sub folders) |
| `files/sounds/<name>` | section `sounds`: custom sounds (flat) |
| `files/artwork/<name>` | section `artwork`: custom covers and the artwork cache (flat) |
| `media/<path>` | section `media`: the music folder `/srv/mupibox/music` (nested), only in a backup with media |
| `files/offline-podcasts/<name>` | section `offline_podcasts` (flat), only in a backup with media |

The restore (`planRestore`, internal/server/maintenance.go) refuses an archive when:

- it holds no `database/mupibox.db` or more than one,
- a name is not clean (`path.Clean(name) != name`, `..`, absolute, or holding a NUL; a backslash is not checked),
- an entry of a section is not a regular file (links, devices),
- a flat section holds a sub folder or a name its keep rule turns down ("backup contains an unexpected file"):
  `files/state/` only `custom-splash.jpg`, `splash-designer.json`, `splash-designer-background.jpg`,
  `app-background-custom.jpg`, `app-icon.png`; `files/sounds/` only names starting with `custom_`;
  `files/artwork/` no names starting with `.` or holding `.tmp-`; `files/offline-podcasts/` no names starting
  with `.` or ending in `.part`,
- `manifest.json` (read up to 1 MiB) cannot be decoded, or `format` > 2 ("backup format %d was created by a newer
  MuPiBox version").

Names outside every section are left out without an error. The media sections (`media/`,
`files/offline-podcasts/`) are restored only when the upload asks for them (`include_media=true`); otherwise they
are left out as well. An upload may be up to 250 GiB. `verifyRestoreArchive` then reads every entry that will be
restored, which checks every CRC, and checks the free space of each target (with 256 MiB to spare).

### manifest.json

```json
{"format":2,"created_at":"2026-12-13T10:00:00Z","version":"1.1.1","includes_media":true,"sections":["database","artwork","media"]}
```

Go struct `backupManifest`: `format` int, `created_at` time, `version` string, `includes_media` bool,
`contents_only` bool (omitempty), `sections` []string (omitempty).

## Database restore

`Store.restoreSnapshotTables`:

1. `ATTACH DATABASE ? AS backup`, then `PRAGMA backup.integrity_check` must return `ok`.
2. For each table of `restoreTables` (below), the restore uses the columns found in both the live table and the
   backup table. It deletes the live rows and runs `INSERT INTO t(cols) SELECT cols FROM backup.t`.
   - `settings`: `WHERE key != 'box.id'`, so the box keeps its id.
   - `navigation_nodes`: two passes, `parent_id IS NULL` first, then `parent_id IS NOT NULL`.
   - `playback_progress` also clears `audible_cloud_positions`.
   - `spotify_metadata_cache` is merged: only its portable catalog entries are taken over.
3. A missing required table fails with "invalid backup database: missing table %s".

From NG 1.1.2 on a full restore keeps the box's own `providers.spotify.enabled` and
`providers.spotify.terms_accepted`. Spotify stays locked until both are set in NG's admin interface, which asks to
confirm that only adults use the box. Converted Spotify media and cards are restored but do not play before that.

`schema_migrations` is not restored: the box keeps its own schema and takes the columns it knows from the backup.
That is why NG 1.1.0 (schema 28) restores a backup of NG 1.1.1 (schema 29), as long as the rows fit its tables
(a Spotify `episode` item, new in 29, does not; the converter writes none).

`restoreTables` (required ones marked ★): settings★, navigation_nodes★, navigation_labels★, playback_progress★,
listening_history, listening_overrides, listening_album_completions, media_favorites, spotify_content_items,
spotify_artist_album_exclusions, radio_stations, external_content_items, rfid_bindings, rfid_reward_cards,
battery_samples.

**Restore contents only** (`contents_only=true`) restores only the portable content tables. These are
navigation_nodes, navigation_labels, spotify_content_items, spotify_artist_album_exclusions, radio_stations,
external_content_items, media_favorites and spotify_metadata_cache. Settings, progress and **RFID cards stay as
they are on the box**.

After the tables:

- `LoadBoxSettings` must find `settings.key = 'box.settings'` ("restored backup has no box settings").
- `ValidateBoxSettings` and `LoadAdditionalHostnames` run.
- The library is rescanned, the files of the sections are installed, and admin sessions are revoked.

## Schema

Schema version 29 (NG 1.1.1). `src/ng-schema-data.ts` holds every migration statement in the order
`Store.migrate` runs them, generated from NG's source by `node tools/ng-schema.ts <mupibox-ng checkout> <version>`
(the version rows and the column checks of migrations 20 and 27 are in `src/ng-schema.ts`). The real-NG test
compares every table, index and column with the database a fresh NG creates. Timestamps are written as Go's
RFC 3339 with nanoseconds.

## Settings

| Key | Value |
| --- | --- |
| `box.settings` | JSON of `BoxSettings`. The restore (`LoadBoxSettings`, then `ValidateBoxSettings`) fills in only a few newer display values (`normalizeBoxSettings`: the effects settings) and validates the rest as stored: a partial object such as `{"language":"de","admin_language":"de"}` is refused ("invalid restored settings: display.brightness must be 1..100"). The converter starts from the settings a fresh box of the newest NG writes (`src/ng-default-settings.ts`, `NG_SETTINGS_VERSION`; test releases included). Older NG restores them too: Go ignores the keys it does not know (for NG 1.1.1 `buttons.headphone_detect`, for NG 1.1.0 also `display.layout_mode`, `display.effects_*`, `player.local_album_tap_mode`, `content_display.classic_hidden_categories`) and it accepts `audio.shutdown_sound_id` `shutdown_mupibox_chime`. `admin_language` must be one of en, de, fr, es, it, nl, sv; `audio.max_volume` 1..100, `audio.startup_volume` 0..max_volume. A fresh box also stores `admin.first_run` (`pending` until the setup wizard is done). |
| `admin.password_hash` | `pbkdf2-sha256$210000$<salt>$<key>`: PBKDF2-HMAC-SHA256, 16-byte salt, 32-byte key, Go `base64.RawStdEncoding`. Passwords: at least 6 characters with letters and digits, at most 128 bytes. |
| `box.id` | UUIDv4 of the box (never restored) |

## Content model

`navigation_nodes` with `node_type` `category` (no parent) or `row` (parent = category).
Labels live in `navigation_labels(node_id, language, label)`, non-empty and at most 160 bytes. Node ids match
`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`; the admin UI uses `category-<ms>-<n>` and `media-<ms>-<n>`. A row's
`source_ref` holds at most 2048 bytes; for a mixed collection that limits how many rows it can hold.

| provider | source_type / source_ref |
| --- | --- |
| `local-library` | `library` (whole library) or `path` + folder relative to `/srv/mupibox/music` |
| `nas-library` | `path` + NAS source reference |
| `mixed-collection` | `rows` + JSON array of row ids of the same category; `collection=1` |
| `resume-list` | `limit` + `1`…`100` |
| `audible` | `book` + ASIN, or `collection` |
| `spotify` | empty; items in `spotify_content_items` |
| `radio` | empty; stations in `radio_stations` |
| `podcast` | `feed` + feed URL |
| `ard-sounds` | `show` + `urn:ard:show:<16 hex>` or a show URL (the restore only checks it is not empty; playback needs exactly this form) |
| `stream` | `url` + URL |
| `tidal` | `library`/`artist`/`album`/`playlist`/`track` + id (numeric, playlists `[A-Za-z0-9_-]`) |
| `jellyfin`, `music-assistant` | empty; items in `external_content_items` |

Sort modes: manual, alpha_asc, alpha_desc, natural_*, date_*, numeric_*. Display modes: inherit, vertical,
horizontal, coverflow. The admin UI creates rows with `sort_mode='manual'`, `display_mode='inherit'`,
`offline_cache_mode='off'`; categories get `alpha_asc`.

- **Spotify item** id: `spotify-<type>-<id>`, unique across the box. `provider_uri` is `spotify:<type>:<id>`,
  and `playback_sort` is `spotify`.
- **Radio station** id: `radio-<UUIDv4>` (store/radio.go). Own artwork is stored in the artwork section as
  `hex(sha256("radio:<station id>")[:16]) + ext`; `artwork_cache_path` holds the path NG serves it
  at, `/api/artwork/<file>` (the UI loads the cover from that value as it stands, so a bare file
  name shows no cover). The file name must match `^[0-9a-f]{32}\.(jpg|png|webp|gif)$`.
- **Local folder** id (RFID): hex of the first 16 bytes of SHA-256 of the folder path relative to the music root.
- **Local track** id: the same of the file path relative to the music root (`audiobook/A/B/02.mp3`).

## Playback progress

`playback_progress(provider, account_id, media_id, position_ms, duration_ms, context_id, item_index, completed,
updated_at, title, subtitle, cover, context_title)`, primary key `(provider, account_id, media_id)`. NG 1.1.1
profiles prefix account_id with `@mupibox-profile:<id>:`; `''` is the box itself. A local track: provider `local`, account_id `''`, media_id the track
id, context_id the folder id, item_index the track's place in NG's order of the folder (0-based).

- NG's resume row (`resume-list`) lists the rows with `completed=0` and `position_ms>0`, newest `updated_at` first.
  Its items play `{provider:'local', type:'resume', resume:{media_id, context_id, item_index, position_ms}}`.
- NG finds the track by media_id and corrects item_index (it orders a folder by track number tags where there are
  some, else by name with numbers in order). A row whose track is not in the library is not listed.
- The subtitle NG shows is the track's title from the library and the percent of `position_ms/duration_ms`.
- NG 1.1.1 also goes on in a folder played on its own (`POST /api/content/play` of a `local-folder` target, or a tap
  on a track list): from the newest row of that folder with `completed=0`, `position_ms>=5000` and
  `duration_ms<=0 OR position_ms<duration_ms-3000` (`LatestUnfinishedProgressInContext`); without one it starts at
  the first track. NG 1.1.0 starts a folder played on its own from the beginning. The converter therefore keeps a
  position in a later track at 5 s or more, and every position more than 3 s before the end of its track.
- Spotify rows carry the Spotify account in account_id; NG refuses a position saved for another account.
- Verified against the running NG 1.1.0 and 1.1.1 (CI): a converted resume list shows in the resume row and goes on
  in the right track at the right point.

## RFID cards

`rfid_bindings(id, reader_id, tag_uid, target_type, target_id, created_at, updated_at)`.

- `id`: `rfid-<tag_uid>`, as NG names a binding (store/rfid.go).
- `tag_uid`: upper-case hex, at most 40 digits.
- `reader_id`: NULL when the card is not tied to a reader.
- New cards may have these target types: `local-folder` (folder id), `navigation-row` (a row with one playable
  item: a Spotify album or playlist, one radio station, an Audible book, a podcast feed, an ARD show, a local
  folder, a TIDAL album, playlist or track), `spotify-album`, `spotify-playlist`, `radio-station`, `audible-book`, `ard-sounds-episode`, `player-action`,
  `reward-daily-time` and `community-app`.
- A card is resolved when it is placed (`resolveRFIDTarget` → `resolveNavigationRowTarget`): a podcast row becomes
  a `podcast-feed` target, an ARD Sounds row an `ard-sounds-show` target whose episodes NG fetches and plays.
  NG's admin interface offers cards for single ARD episodes only, but the player supports whole shows;
  `GET /api/admin/rfid/bindings` lists such cards as `resolvable`.
- Verified against the running NG 1.1.0 and 1.1.1 (CI scans every converted card): local-folder, radio-station and podcast
  row cards start playback; Spotify album and playlist, Audible and ARD show cards reach their provider.
- Readers: a USB keyboard-wedge reader (`hid-keyboard-wedge`) must be a `/dev/input/eventN` device and is
  connected with `POST /api/admin/rfid/reader {"reader_type","device_path"}` (Settings → Hardware → RFID);
  NG reads Linux `input_event` records from it, the UID in hex followed by Enter. Other readers are PN532
  (SPI, UART, GPIO UART) and RC522 (SPI). Cards play with `rfid.enabled` false; a box restored from a
  conversion has no reader selected.
- NG refuses podcast feeds on loopback, private, link-local and unspecified addresses, and NG 1.1.2 also on reserved
  ones (documentation ranges, carrier NAT …), so tests serve feeds from 192.88.99.10 (the retired 6to4 relay block).
- NG 1.1.2 refuses feed addresses that hold a login (`https://user:password@…`): such a row restores but does not
  play. The converter keeps it and warns.
