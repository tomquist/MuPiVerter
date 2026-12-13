# MuPiVerter

Converts a **MuPiBox Classic** backup into a **MuPiBox NG** backup that NG's own *Backup and restore* accepts.
The conversion runs entirely in the browser: the backup never leaves your computer.

**Use it:** open `index.html` from a web server (for example GitHub Pages, or `npm run serve` locally).
Choose the Classic backup, choose the target and click *Convert*.

## What it does

| Classic | NG |
| --- | --- |
| Tabs Hörspiele / Musik / Sonstiges | Categories (labels in the box language) |
| Artist tile with local folders (`media/<category>/<artist>`) | *Local media* entry for the folder; shown as a collection when it holds album folders |
| Spotify albums / whole artists of a tile | One *Spotify* entry with all items, shown as a collection |
| Spotify playlists and shows | One *Spotify* entry each (so RFID cards can point at them) |
| Web radio stations of a tile | One *Radio* entry with the stations, own covers moved to NG's artwork cache |
| Podcasts (RSS) | *Podcast* entry per feed |
| ARD Sounds shows (`ard:<id>`) | *ARD Sounds* entry; the new show id is looked up at ARD Audiothek (optional) |
| Audible books, TIDAL albums/playlists/artists | *Audible* / *TIDAL* entries |
| A tile mixing several of the above | NG *mixed collection* named after the tile |
| NFC reader cards (`tag-assignments.json`) | RFID cards for album, folder, playlist, radio station, podcast, ARD show and Audible book |
| Audio files of a full backup | `media/…` in the NG backup, copied to `/srv/mupibox/music` on restore |
| Resume tab | Optional "Continue listening" category with NG's resume list |

The report lists everything that is left out. That covers Spotify search queries and Spotify audiobooks,
Jellyfin (its ids belong to the server login), NAS, Audible series, and RFID cards whose target NG cards cannot
play (Spotify artists and shows, TIDAL). It also covers the box, hardware, parental-control and service
settings, and playback progress, because NG has its own settings model.

### Two targets

- **New NG backup:** for a new box. The settings are NG defaults with the chosen language and an admin password
  (stored as NG's PBKDF2 hash). Restore it normally, not "contents only", so that the RFID cards are taken over.
- **Merge into a backup of my NG box** (recommended for a box that is already set up). Download a configuration
  backup in NG, then let MuPiVerter add the Classic content (or replace NG's categories and media). Everything
  else in the NG backup is kept: settings, password, service logins, progress, sounds and covers. A full
  restore of the result therefore changes only the content and adds the RFID cards.

## How valid is the output?

The NG source code is not public. The backup format, restore checks, database schema (all 28 migrations) and
content rules were read out of the NG 1.1.0 release binary; see [docs/NG-BACKUP-FORMAT.md](docs/NG-BACKUP-FORMAT.md).
The converter:

- creates the database by replaying NG's migrations statement by statement (sql.js), or upgrades the
  database of an NG backup the same way;
- writes manifest and sections exactly as NG names and checks them;
- is tested by `tools/ngsim`, a Go program that replays NG's restore with the libraries NG uses
  (`archive/zip`, `mattn/go-sqlite3`). It covers `planRestore`, `verifyRestoreArchive`,
  `restoreSnapshotTables` in full and contents-only mode, and the box settings, navigation and RFID checks.

## Development

```sh
npm test                 # unit and end-to-end tests (Node 20+; with Go installed also the restore harness)
npm run serve            # http://localhost:8080/
node tools/cli.js classic-backup.zip ng-backup.zip --password Geheim123      # command line
node tools/cli.js classic-backup.zip out.zip --base ng-backup.zip [--replace]  # merge
```

There is no build step. `vendor/` holds unmodified copies of [sql.js](https://github.com/sql-js/sql.js) 1.17.0
(MIT) and [zip.js](https://github.com/gildas-lormeau/zip.js) 2.8.16 (BSD-3-Clause).

| Path | Purpose |
| --- | --- |
| `src/classic.js` | reads Classic backups (ZIP or data.json) |
| `src/plan.js` | maps the Classic library and NFC cards onto NG's content model |
| `src/ng-schema*.js` | NG's migrations (generated from the binary) |
| `src/ngdb.js` | writes the NG database (fresh or merged) |
| `src/ngzip.js` | archive naming rules, manifest, streaming ZIP writer |
| `src/convert.js` | the whole conversion |
| `tools/ngsim/` | NG restore replay for tests |

Not an official MuPiBox project. MuPiBox and MuPiBox NG are by the MuPiBox team.

## License

MIT
