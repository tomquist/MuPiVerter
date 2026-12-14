# MuPiBox NG backup format (NG 1.1.0)

The NG source repository is private. This description comes from the public, signed release
`mupibox-ng-1.1.0-linux-arm64.tar.gz` (releases.mupibox.de). Its `bin/mupibox` is an unstripped Go binary
with debug info. SQL statements, struct layouts and JSON tags, lookup tables and the embedded admin UI were
read out of that binary, along with the public NG documentation. NG remains the reference; this is what
MuPiVerter relies on.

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

The restore (`planRestore`) refuses an archive when:

- it holds no `database/mupibox.db` or more than one,
- a name is not clean (`path.Clean(name) != name`, `..`, backslash, absolute),
- a name is outside the sections, or a flat section holds a sub folder,
- an entry is not a regular file (links, devices),
- `manifest.json` cannot be decoded, or `format` > 2 ("backup format %d was created by a newer MuPiBox version").

`verifyRestoreArchive` then extracts every entry, which checks every CRC, and checks the free space.
File names with `.tmp-` or `.part` are left out of NG's own backups.

### manifest.json

```json
{"format":2,"created_at":"2026-12-13T10:00:00Z","version":"1.1.0","includes_media":true,"sections":["database","artwork","media"]}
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
3. A missing required table fails with "invalid backup database: missing table %s".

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

Schema version 28 (NG 1.1.0). `src/ng-schema-data.ts` holds every migration statement in the order
`Store.migrate` runs them, generated from the binary. Timestamps are written as Go's RFC 3339 with nanoseconds.

## Settings

| Key | Value |
| --- | --- |
| `box.settings` | JSON of `BoxSettings`. The restore validates the stored object as it is and fills in nothing: a partial object such as `{"language":"de","admin_language":"de"}` is refused ("invalid restored settings: display.brightness must be 1..100"; found by restoring into the real NG 1.1.0). The converter starts from the settings a fresh NG 1.1.0 box writes (`src/ng-default-settings.ts`). Settings that a newer NG adds are not needed: NG 1.1.1-test.27 restores the 1.1.0 template and serves its own defaults for the keys it added (`display.layout_mode`, `player.local_album_tap_mode`, `content_display.classic_hidden_categories`); it still accepts the old default `audio.shutdown_sound_id` `classic_shutdown`. `admin_language` must be one of en, de, fr, es, it, nl, sv; `audio.max_volume` 1..100, `audio.startup_volume` 0..max_volume. A fresh box also stores `admin.first_run` (`pending` until the setup wizard is done). |
| `admin.password_hash` | `pbkdf2-sha256$210000$<salt>$<key>`: PBKDF2-HMAC-SHA256, 16-byte salt, 32-byte key, Go `base64.RawStdEncoding`. Passwords: at least 6 characters with letters and digits, at most 128 bytes. |
| `box.id` | UUIDv4 of the box (never restored) |

## Content model

`navigation_nodes` with `node_type` `category` (no parent) or `row` (parent = category).
Labels live in `navigation_labels(node_id, language, label)`, non-empty and at most 160 bytes. Node ids match
`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`; the admin UI uses `category-<ms>-<n>` and `media-<ms>-<n>`.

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
| `ard-sounds` | `show` + `urn:ard:show:<hex>` or a show URL |
| `stream` | `url` + URL |
| `tidal` | `library`/`artist`/`album`/`playlist`/`track` + id (numeric, playlists `[A-Za-z0-9_-]`) |
| `jellyfin`, `music-assistant` | empty; items in `external_content_items` |

Sort modes: manual, alpha_asc, alpha_desc, natural_*, date_*, numeric_*. Display modes: inherit, vertical,
horizontal, coverflow. The admin UI creates rows with `sort_mode='manual'`, `display_mode='inherit'`,
`offline_cache_mode='off'`; categories get `alpha_asc`.

- **Spotify item** id: `spotify-<type>-<id>`, unique across the box. `provider_uri` is `spotify:<type>:<id>`,
  and `playback_sort` is `spotify`.
- **Radio station** id: UUIDv4. Own artwork is stored in the artwork section as
  `hex(sha256("radio:<station id>")[:16]) + ext`; `artwork_cache_path` holds the path NG serves it
  at, `/api/artwork/<file>` (the UI loads the cover from that value as it stands, so a bare file
  name shows no cover). The file name must match `^[0-9a-f]{32}\.(jpg|png|webp|gif)$`.
- **Local folder** id (RFID): hex of the first 16 bytes of SHA-256 of the folder path relative to the music root.
- **Local track** id: the same of the file path relative to the music root (`audiobook/A/B/02.mp3`).

## Playback progress

`playback_progress(provider, account_id, media_id, position_ms, duration_ms, context_id, item_index, completed,
updated_at, title, subtitle, context_title)`, primary key `(provider, account_id, media_id)`; NG 1.1.0 adds a
`cover` column (default `''`) when it starts. A local track: provider `local`, account_id `''`, media_id the track
id, context_id the folder id, item_index the track's place in NG's order of the folder (0-based).

- NG's resume row (`resume-list`) lists the rows with `completed=0` and `position_ms>0`, newest `updated_at` first.
  Its items play `{provider:'local', type:'resume', resume:{media_id, context_id, item_index, position_ms}}`.
- NG finds the track by media_id and corrects item_index (it orders a folder by track number tags where there are
  some, else by name with numbers in order). A row whose track is not in the library is not listed.
- The subtitle NG shows is the track's title from the library and the percent of `position_ms/duration_ms`.
- A folder played on its own (`POST /api/command {action:'folder'}`) starts from the beginning.
- Spotify rows carry the Spotify account in account_id; NG refuses a position saved for another account.
- Verified against the running NG 1.1.0 (CI): a converted resume list shows in the resume row and goes on in the
  right track at the right point.

## RFID cards

`rfid_bindings(id, reader_id, tag_uid, target_type, target_id, created_at, updated_at)`.

- `tag_uid`: upper-case hex.
- `reader_id`: NULL when the card is not tied to a reader.
- New cards may have these target types: `local-folder` (folder id), `navigation-row` (a row with one playable
  item: a Spotify album or playlist, one radio station, an Audible book, a podcast feed, an ARD show, a local
  folder), `spotify-album`, `radio-station`, `audible-book`, `ard-sounds-episode`, `player-action`,
  `reward-daily-time` and `community-app`.
- A card is resolved when it is placed (`resolveRFIDTarget` → `resolveNavigationRowTarget`): a podcast row becomes
  a `podcast-feed` target, an ARD Sounds row an `ard-sounds-show` target whose episodes NG fetches and plays.
  NG's admin interface offers cards for single ARD episodes only, but the player supports whole shows;
  `GET /api/admin/rfid/bindings` lists such cards as `resolvable`.
- Verified against the running NG 1.1.0 (CI scans every converted card): local-folder, radio-station and podcast
  row cards start playback; Spotify album and playlist, Audible and ARD show cards reach their provider.
- Readers: a USB keyboard-wedge reader (`hid-keyboard-wedge`) must be a `/dev/input/eventN` device and is
  connected with `POST /api/admin/rfid/reader {"reader_type","device_path"}` (Settings → Hardware → RFID);
  NG reads Linux `input_event` records from it, the UID in hex followed by Enter. Other readers are PN532
  (SPI, UART, GPIO UART) and RC522 (SPI). Cards play with `rfid.enabled` false; a box restored from a
  conversion has no reader selected.
- NG refuses podcast feeds on loopback addresses (seen at runtime). The binary has the same kind of rule for
  private, link-local and unspecified addresses, so tests serve feeds from a TEST-NET address.
