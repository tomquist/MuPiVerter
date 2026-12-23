# MuPiVerter

Converts a **[MuPiBox](https://mupibox.de) Classic** backup into a **MuPiBox NG** backup that NG's own
*Backup and restore* accepts. The conversion runs entirely in the browser: the backup never leaves your computer.
There is also a command line version.

**Use it:** <https://tomquist.github.io/MuPiVerter/>. Choose the Classic backup, choose the target and click
*Convert*.

### On the command line

Needs [Node.js](https://nodejs.org) 22 or newer. The `mupiverter` command uses the same code as the web page:

```sh
npm install -g https://github.com/tomquist/MuPiVerter/releases/latest/download/mupiverter.tgz
mupiverter mupibox-backup.zip           # asks for the NG admin password, writes mupibox-ng-backup-from-classic-<date>.zip
mupiverter mupibox-backup.zip -o ng.zip --password Geheim123 --language en
mupiverter mupibox-backup.zip -o ng.zip --base ng-config-backup.zip   # merge into a backup of your NG box
mupiverter mupibox-backup.zip -o ng.zip --resume-list resume.json      # with where local albums stopped
mupiverter --help                       # all options
```

CI rebuilds the package on every change of the default branch, once all tests pass. To run it once without
installing: `npx https://github.com/tomquist/MuPiVerter/releases/latest/download/mupiverter.tgz mupibox-backup.zip`.
The password can also come from the environment variable `MUPIVERTER_PASSWORD`. `--json` prints the report for
scripts.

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
| Where local albums stopped (resume list, `resume.json`) | NG's playback progress: its resume row goes on in the same track at the same point |
| Start volume and maximum volume | NG's startup and maximum volume (new NG backup only) |

The report lists everything that is left out. That covers Spotify search queries and Spotify audiobooks,
Jellyfin (its ids belong to the server login), NAS, Audible series, and RFID cards whose target NG cards cannot
play (Spotify artists and shows, TIDAL). It also covers the other box, hardware, parental-control and service
settings, because NG has its own settings model, and Spotify and podcast play positions (NG keeps Spotify
positions per Spotify account, which the Classic backup does not name; Classic keeps no episode for a podcast).

### Play positions

Classic keeps where each album stopped in its resume list, `/home/dietpi/.mupibox/data/library/resume.json`.
Backups of Classic 5.1.8 and newer hold it ([MuPiBox#225](https://github.com/splitti/MuPiBox/pull/225)), and so do
those of older boxes with several users. Older boxes with one user leave it out. Without it in the backup, copy the file off the box (for example `scp dietpi@mupibox:/home/dietpi/.mupibox/data/library/resume.json .`)
and give it to MuPiVerter as well: on the web page under the Classic backup, on the command line with
`--resume-list`.

MuPiVerter takes over the positions of local folders. Classic stores the track number and how far into the track
it got as a percent; the track is found by Classic's order of the folder's files, and the percent becomes a time
from the track's length (MP3, FLAC, WAV, M4A/M4B, Ogg Vorbis and Opus are read; for other files NG starts at the
beginning of the track). That needs the audio files in the backup (a full backup). NG then shows the albums in its
resume row ("Continue listening" option), and playing one there goes on where Classic stopped. NG 1.1.1 and newer
also go on there when the folder is played on its own; NG 1.1.0 then starts from the beginning. Because NG 1.1.1
goes on in a folder only from 5 seconds into a track, a position at the very start of a later track is kept at
5 seconds.

### The official migration guide

The NG documentation's [migration from Classic](https://docs.mupibox.de/ng/en/migration-classic/) offers no
importer: it says a Classic configuration is not an NG backup and must not be loaded into the NG restore as it
is, and it recommends setting the content, sources and cards up again by hand. MuPiVerter is the alternative to
that manual work. It does not load the Classic backup into NG. It writes a new NG backup in NG's own format, which
CI restores into the real NG server and plays from (see below). It is not made or supported by the MuPiBox team.

The guide's advice still holds:

- Keep the complete Classic backup, and your own audio files and covers.
- Try NG on a second SD card first, so that the Classic card stays bootable unchanged. Retire it only after NG
  has worked through everyday use.
- Sign in to Spotify and the other services again in NG, and set up NAS shares, parental control, buttons and
  GPIO again. MuPiVerter does not convert these settings.
- NG 1.1.2 and newer keep Spotify locked until you enable it in the admin interface and confirm there that only
  adults use the box; NG says to leave Spotify off on boxes for children. A restore does not carry this over, so
  converted Spotify media and cards do not play until then.
- Make an NG backup of the box once it runs.

### Two targets

- **New NG backup:** for a new box. The settings are NG's current defaults with the chosen language, the Classic
  volumes and an admin password (stored as NG's PBKDF2 hash). Restore it normally, not "contents only", so that the RFID cards are taken over.
- **Merge into a backup of my NG box** (recommended for a box that is already set up). Download a configuration
  backup in NG, then let MuPiVerter add the Classic content (or replace NG's categories and media). Everything
  else in the NG backup is kept: settings, password, service logins, progress, sounds and covers. A full
  restore of the result therefore changes only the content and adds the RFID cards.

## How valid is the output?

The backup format, restore checks, database schema (all 29 migrations) and content rules come from NG's release
binary and [source](https://github.com/splitti/MuPiBox-NG) (NG 1.1.1); see
[docs/NG-BACKUP-FORMAT.md](docs/NG-BACKUP-FORMAT.md). Converted backups work with NG 1.1.1 and with NG 1.1.0, the
release before it, for boxes that are not updated yet.
The converter:

- creates the database by replaying NG's migrations statement by statement (sql.js), or upgrades the
  database of an NG backup the same way;
- writes manifest and sections exactly as NG names and checks them;
- is tested end to end on every push:
  - the **web page** converts in Chromium, Firefox and WebKit (Playwright, [test/browser.e2e.ts](test/browser.e2e.ts));
  - the **real NG server** restores what the browsers produced, plus more conversions. CI downloads the official
    NG releases (1.1.1 and 1.1.0, pinned by checksum, plus NG's current test release as an early warning), starts it with NG's simulated audio backend on an arm64 runner and
    restores through NG's admin API: a full restore (then a restart on the restored database), a contents-only
    restore, a merge into a backup NG made itself, a conversion in each language, and one shaped like a real
    Classic backup. It reads categories, RFID cards and settings back from NG
    ([test/ng-real.test.ts](test/ng-real.test.ts));
  - **playback** through NG's API: every local folder, radio station and podcast episode of the converted home
    screen is started. Podcast feeds come from a local test server;
  - **RFID cards**: an emulated USB card reader (a named pipe at `/dev/input/eventN`, the key events of a
    keyboard-wedge reader) scans each converted card. Cards for local folders, radio and podcasts must start
    playback. Spotify, Audible and ARD cards must reach their provider, which has no account in CI;
  - the same tests also run against NG's `test` channel, on every push and daily. Each run writes a drift report:
    failed tests, the database schema a fresh NG creates, and how NG's default box settings differ from the
    converter's template. The converter follows the newest NG, test releases included; older NG ignores settings it
    does not know. When an NG release has something the converter does not follow yet, or NG's `stable` channel moves past the pinned release, CI
    opens a GitHub issue with the label `ng-drift` ([tools/ng-drift.ts](tools/ng-drift.ts)). It keeps the issue up
    to date and closes it once the drift is gone.
- is also tested offline by `tools/ngsim`, a Go program that replays NG's restore with the libraries NG uses
  (`archive/zip`, `mattn/go-sqlite3`). It covers `planRestore`, `verifyRestoreArchive`,
  `restoreSnapshotTables` in full and contents-only mode, and the box settings, navigation and RFID checks.

What CI cannot show is playback through an account: Spotify, Audible and ARD Sounds content is checked up to the
point where NG hands it to the provider.

To run the real-NG tests on an x64 machine, unpack an NG release and use qemu user emulation:

```sh
NG_DIR=path/to/mupibox-ng-1.1.1-linux-arm64 NG_RUNNER="qemu-aarch64-static -L /usr/aarch64-linux-gnu" \
  node --test test/ng-real.test.ts
# as root, with an emulated card reader: mkfifo -m 666 /dev/input/event250; NG_CARD_READER=/dev/input/event250 …
```

## Development

TypeScript, built with [Vite](https://vite.dev). Node 22.18 or newer runs the tests and the command line version
directly from the `.ts` sources (type stripping); Go is needed only for the restore harness.

```sh
npm install
npm run dev              # dev server with reload
npm test                 # unit and end-to-end tests (with Go installed also the restore harness)
npm run build            # type check, then the static site in dist/
npm run preview          # serves dist/
npm run convert -- classic-backup.zip -o ng-backup.zip   # the command line version, from the sources
npm run build:cli        # builds the installable command into dist-cli/
```

The libraries doing the heavy lifting are [sql.js](https://github.com/sql-js/sql.js) (SQLite as WebAssembly, MIT)
and [zip.js](https://github.com/gildas-lormeau/zip.js) (BSD-3-Clause).

| Path | Purpose |
| --- | --- |
| `index.html`, `src/app.ts`, `src/styles.css` | the web page |
| `src/classic.ts` | reads Classic backups (ZIP or data.json) |
| `src/plan.ts` | maps the Classic library and NFC cards onto NG's content model |
| `src/ng-schema*.ts` | NG's migrations (generated from NG's source by `tools/ng-schema.ts`) |
| `src/ngdb.ts` | writes the NG database (fresh or merged) |
| `src/ngzip.ts` | archive naming rules, manifest, streaming ZIP writer |
| `src/convert.ts` | the whole conversion |
| `tools/cli.ts`, `vite.cli.config.ts` | the `mupiverter` command |
| `tools/ngsim/` | NG restore replay for tests |
| `tools/ng-schema.ts` | regenerates `src/ng-schema-data.ts` from a checkout of NG's source |
| `tools/ng-default-settings.ts` | regenerates `src/ng-default-settings.ts` from a fresh NG backup |
| `tools/ng-drift.ts` | drift report and `ng-drift` issues (CI) |
| `test/ng-real*.ts`, `test/browser.e2e.ts` | end-to-end tests against the real NG and in browsers |

Every push runs the tests and the build ([CI](.github/workflows/ci.yml)); a push to the default branch also
publishes the site on GitHub Pages.

Not an official MuPiBox project. [MuPiBox](https://mupibox.de) and MuPiBox NG are by the MuPiBox team.

## License

MIT
