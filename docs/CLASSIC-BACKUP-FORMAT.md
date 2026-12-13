# MuPiBox Classic backup (what MuPiVerter reads)

The Classic web app (`GET /api/app/backup?kind=config|full`, `src/backend-api/src/app-api/admin.ts`) zips paths of the
box without the leading `/`:

| Entry | Content |
| --- | --- |
| `etc/mupibox/mupiboxconfig.json` | box configuration (host name, volumes, Spotify credentials, NAS, MQTT …) |
| `home/dietpi/.mupibox/Sonos-Kids-Controller-master/server/config/data.json` | the library, under its pre-5.1 name (5.1+ also reads `home/dietpi/.mupibox/data/library/data.json`) |
| `home/dietpi/MuPiBox/media/cover/*` | own covers (`http://<box>/cover/<name>`) |
| `home/dietpi/MuPiBox/media/<audiobook\|music\|other>/<artist>/<album>/…` | local audio files (full backup only) |
| `home/dietpi/.mupibox/data/extensions/data/nfc/tag-assignments.json` | NFC reader cards |
| `home/dietpi/.mupibox/data/extensions/settings/*.json` | extension settings |
| `home/dietpi/.mupibox/data/users/…` | further user profiles (5.1+) |
| `home/dietpi/MuPiBox/themes/custom-bg.jpg`, `…/sysmedia/images/bootscreen-custom/*`, `…/data/photos/…` | theme, boot images, photos |

Older backups may also contain directory entries (for example an empty `media/youtube-dl/`) and names without the
ZIP UTF-8 flag (Info-ZIP stores them as UTF-8 anyway).

## data.json

A JSON array of media (`src/frontend-box/src/app/media.ts`). Common fields are `type`, `category` (`audiobook`,
`music`, `other`; `resume`/`isResume` marks resume entries), `artist` (the tile), `title`, `cover`, `sorting`, and
the overrides `*_override`.

| type | identifies the medium by |
| --- | --- |
| `spotify` | `id` (album), `artistid` (whole artist), `playlistid`, `showid`, `audiobookid`, `query` (search), `spotify_url` |
| `radio` | `id` = stream URL |
| `rss` | `id` = feed URL, or `ard:<number>` for an ARD Sounds show |
| `library` | `libraryPath` (`audiobook/Artist/Album`), or old-style `category/artist/title` |
| `audible` | `id` = ASIN, `audibleKind` `book`/`series` |
| `tidal` | `id`, `tidalKind` `album`/`playlist`/`artist` |
| `jellyfin` | `id`, `jellyfinKind` |
| `nas` | `nasPath` |

Since 5.x, local folders are read live from `media/` and are not listed in data.json.

## tag-assignments.json

```json
{ "format": "mupibox-nfc-tags", "version": 1, "flex": "<uid>|null",
  "tags": [{ "uid": "04A1B2C3", "tech": "ISO14443A", "title": "…", "media": { …a data.json medium… }, "image": "", "cover": "", "assignedAt": 0 }] }
```

The extension's own `tags.json` (tags as a map keyed by UID) is read as well.
