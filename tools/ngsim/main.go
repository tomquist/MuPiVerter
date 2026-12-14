// ngsim replays the restore of a MuPiBox NG backup the way NG 1.1.0 does it, with the same libraries NG uses
// (Go's archive/zip and github.com/mattn/go-sqlite3), and then checks the restored content against NG's rules.
//
// It was written from the NG 1.1.0 release binary (planRestore, verifyRestoreArchive, Store.restoreSnapshotTables,
// LoadBoxSettings, ValidateNavigation, validateRFIDBindingInput). It is a test tool: NG itself remains the reference.
//
//	go run . -schema schema.json [-contents-only] backup.zip
package main

import (
	"archive/zip"
	"database/sql"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	_ "github.com/mattn/go-sqlite3"
)

type section struct {
	name, prefix string
	flat, media  bool
	keep         func(string) bool // names NG restores in a flat section; others make it refuse the backup
}

var stateFiles = map[string]bool{"custom-splash.jpg": true, "splash-designer.json": true, "splash-designer-background.jpg": true, "app-background-custom.jpg": true, "app-icon.png": true}

var sections = []section{
	{"state", "files/state/", true, false, func(n string) bool { return stateFiles[n] }},
	{"sounds", "files/sounds/", true, false, func(n string) bool { return strings.HasPrefix(n, "custom_") }},
	{"artwork", "files/artwork/", true, false, func(n string) bool { return !strings.HasPrefix(n, ".") && !strings.Contains(n, ".tmp-") }},
	{"media", "media/", false, true, nil},
	{"offline_podcasts", "files/offline-podcasts/", true, true, func(n string) bool { return !strings.HasPrefix(n, ".") && !strings.HasSuffix(n, ".part") }},
}

type restoreTable struct {
	name     string
	required bool
	orders   []string
}

// store.restoreTables of NG 1.1.0
var restoreTables = []restoreTable{
	{"settings", true, nil},
	{"navigation_nodes", true, []string{"parent_id IS NULL", "parent_id IS NOT NULL"}},
	{"navigation_labels", true, nil},
	{"playback_progress", true, nil},
	{"listening_history", false, nil},
	{"listening_overrides", false, nil},
	{"listening_album_completions", false, nil},
	{"media_favorites", false, nil},
	{"spotify_content_items", false, nil},
	{"spotify_artist_album_exclusions", false, nil},
	{"radio_stations", false, nil},
	{"external_content_items", false, nil},
	{"rfid_bindings", false, nil},
	{"rfid_reward_cards", false, nil},
	{"battery_samples", false, nil},
}

// store.portableContentTables of NG 1.1.0 (contents-only restore)
var portable = map[string]bool{
	"navigation_nodes": true, "navigation_labels": true, "spotify_content_items": true, "spotify_artist_album_exclusions": true,
	"radio_stations": true, "external_content_items": true, "media_favorites": true, "spotify_metadata_cache": true,
}

type manifest struct {
	Format        int       `json:"format"`
	CreatedAt     time.Time `json:"created_at"`
	Version       string    `json:"version"`
	IncludesMedia bool      `json:"includes_media"`
	ContentsOnly  bool      `json:"contents_only,omitempty"`
	Sections      []string  `json:"sections,omitempty"`
}

type schemaFile struct {
	Prelude    []string            `json:"prelude"`
	Migrations map[string][]string `json:"migrations"`
	Post       []string            `json:"post"`
}

var problems []string

func fail(format string, args ...any) {
	problems = append(problems, fmt.Sprintf(format, args...))
}

func must(err error, what string) {
	if err != nil {
		fmt.Fprintf(os.Stderr, "FAIL %s: %v\n", what, err)
		os.Exit(1)
	}
}

// The JSON sections of store.BoxSettings (NG 1.1.0 and 1.1.1).
var boxSettingsSections = []string{"language", "admin_language", "tts", "power", "audio", "output", "display", "illumination",
	"content_display", "wifi", "bluetooth", "providers", "parental_control", "services", "samba", "mupihat", "onoff_shim",
	"power_button", "system", "rfid", "buttons", "rotary", "fan", "smart_home", "remote_access", "theme", "custom_theme",
	"player", "update"}

func main() {
	schemaPath := flag.String("schema", "", "schema JSON from tools/dump-schema.ts")
	contentsOnly := flag.Bool("contents-only", false, "restore contents only (keep the box settings)")
	flag.Parse()
	if flag.NArg() != 1 || *schemaPath == "" {
		fmt.Fprintln(os.Stderr, "usage: ngsim -schema schema.json [-contents-only] backup.zip")
		os.Exit(2)
	}
	work, err := os.MkdirTemp("", "ngsim-")
	must(err, "temp dir")
	defer os.RemoveAll(work)

	// ---- planRestore ----------------------------------------------------------------------------------------------
	zr, err := zip.OpenReader(flag.Arg(0))
	must(err, "backup is not a valid ZIP")
	defer zr.Close()
	var dbFile *zip.File
	var man *manifest
	files := map[string]*zip.File{}
	for _, f := range zr.File {
		name := f.Name
		if name == "manifest.json" {
			rc, err := f.Open()
			must(err, "open manifest")
			var m manifest
			err = json.NewDecoder(rc).Decode(&m)
			rc.Close()
			must(err, "backup manifest is unreadable")
			if m.Format > 2 {
				fail("backup format %d was created by a newer MuPiBox version", m.Format)
			}
			man = &m
			continue
		}
		if path.Clean(name) != name || strings.HasPrefix(name, "/") || strings.Contains(name, "\\") || strings.ContainsRune(name, 0) || strings.Contains(name, "..") && strings.Contains("/"+name+"/", "/../") {
			fail("backup contains an invalid path %q", name)
			continue
		}
		if !f.Mode().IsRegular() {
			fail("backup contains unsupported file type (%s: %v)", name, f.Mode())
			continue
		}
		if name == "database/mupibox.db" {
			if dbFile != nil {
				fail("backup contains multiple databases")
			}
			dbFile = f
			continue
		}
		ok := false
		for _, s := range sections {
			if strings.HasPrefix(name, s.prefix) {
				rel := strings.TrimPrefix(name, s.prefix)
				if rel != "" && !(s.flat && (strings.Contains(rel, "/") || (s.keep != nil && !s.keep(rel)))) {
					ok = true
				}
				break
			}
		}
		if !ok {
			// NG itself leaves names outside its sections out; the converter must not write any, so this is stricter
			fail("backup contains an unexpected file %s", name)
			continue
		}
		files[name] = f
	}
	if dbFile == nil {
		fail("backup does not contain database/mupibox.db")
		report()
	}
	if man == nil {
		fail("backup has no manifest.json")
	} else if len(zr.File) == 0 || zr.File[0].Name != "manifest.json" {
		fail("manifest.json is not the first entry (NG writes it first)")
	}

	// ---- verifyRestoreArchive: every entry must extract with a correct CRC -------------------------------------
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			fail("open %s: %v", f.Name, err)
			continue
		}
		if _, err := io.Copy(io.Discard, rc); err != nil {
			fail("extract %s: %v", f.Name, err)
		}
		rc.Close()
	}

	// ---- the live box: a fresh NG database with its own settings -----------------------------------------------
	raw, err := os.ReadFile(*schemaPath)
	must(err, "read schema")
	var schema schemaFile
	must(json.Unmarshal(raw, &schema), "parse schema")
	livePath := filepath.Join(work, "mupibox.db")
	live, err := sql.Open("sqlite3", "file:"+livePath+"?_foreign_keys=1&_busy_timeout=5000")
	must(err, "open live db")
	live.SetMaxOpenConns(1)
	defer live.Close()
	for _, s := range schema.Prelude {
		_, err := live.Exec(s)
		must(err, "live prelude")
	}
	versions := make([]int, 0, len(schema.Migrations))
	for k := range schema.Migrations {
		v, _ := strconv.Atoi(k)
		versions = append(versions, v)
	}
	sort.Ints(versions)
	now := time.Now().UTC().Format(time.RFC3339Nano)
	for _, v := range versions {
		for _, s := range schema.Migrations[strconv.Itoa(v)] {
			_, err := live.Exec(s)
			must(err, fmt.Sprintf("live migration %d", v))
		}
		_, err := live.Exec("INSERT INTO schema_migrations(version,applied_at) VALUES(?,?)", v, now)
		must(err, "live version")
	}
	for _, s := range schema.Post {
		_, err := live.Exec(s)
		must(err, "live post")
	}
	for _, kv := range [][2]string{
		{"box.id", "11111111-2222-4333-8444-555555555555"},
		{"box.settings", `{"language":"en","admin_language":"en","theme":"live-box"}`},
		{"admin.password_hash", "pbkdf2-sha256$210000$bGl2ZQ$bGl2ZQ"},
	} {
		_, err := live.Exec("INSERT INTO settings(key,value,updated_at) VALUES(?,?,?)", kv[0], kv[1], now)
		must(err, "live settings")
	}
	_, err = live.Exec("INSERT INTO navigation_nodes(id,parent_id,node_type,sort_order,provider) VALUES('live-cat',NULL,'category',0,'')")
	must(err, "live content")

	// ---- Store.restoreSnapshotTables ---------------------------------------------------------------------------
	backupPath := filepath.Join(work, "restore.db")
	{
		rc, err := dbFile.Open()
		must(err, "open backup db")
		out, err := os.Create(backupPath)
		must(err, "create restore.db")
		_, err = io.Copy(out, rc)
		must(err, "extract restore.db")
		out.Close()
		rc.Close()
	}
	_, err = live.Exec("ATTACH DATABASE ? AS backup", backupPath)
	must(err, "open backup database")
	var integrity string
	must(live.QueryRow("PRAGMA backup.integrity_check").Scan(&integrity), "integrity check")
	if integrity != "ok" {
		fail("invalid backup database: integrity result: %s", integrity)
		report()
	}
	tables := restoreTables
	if *contentsOnly {
		tables = append(append([]restoreTable{}, restoreTables...), restoreTable{"spotify_metadata_cache", false, nil})
	}
	type plan struct {
		t    restoreTable
		cols []string
	}
	var plans []plan
	for _, t := range tables {
		if *contentsOnly && !portable[t.name] {
			continue
		}
		backupCols, err := tableColumns(live, "backup", t.name)
		must(err, "inspect backup table "+t.name)
		if len(backupCols) == 0 {
			if t.required {
				fail("invalid backup database: missing table %s", t.name)
			}
			continue
		}
		liveCols, err := tableColumns(live, "main", t.name)
		must(err, "inspect table "+t.name)
		have := map[string]bool{}
		for _, c := range liveCols {
			have[c] = true
		}
		var common []string
		for _, c := range backupCols {
			if have[c] {
				common = append(common, `"`+strings.ReplaceAll(c, `"`, `""`)+`"`)
			}
		}
		plans = append(plans, plan{t, common})
	}
	if len(problems) > 0 {
		report()
	}
	tx, err := live.Begin()
	must(err, "begin restore")
	for _, p := range plans {
		q := `"` + p.t.name + `"`
		cols := strings.Join(p.cols, ",")
		if p.t.name == "playback_progress" {
			if _, err := tx.Exec("DELETE FROM audible_cloud_positions"); err != nil {
				fail("restore database: %v", err)
			}
		}
		del := "DELETE FROM " + q
		if p.t.name == "settings" {
			del += " WHERE key != 'box.id'"
		}
		if _, err := tx.Exec(del); err != nil {
			fail("restore database (%s): %v", del, err)
			continue
		}
		where := []string{"1"}
		if len(p.t.orders) > 0 {
			where = p.t.orders
		}
		for _, w := range where {
			if p.t.name == "settings" {
				w += " AND key != 'box.id'"
			}
			stmt := fmt.Sprintf("INSERT INTO %s(%s) SELECT %s FROM backup.%s WHERE %s", q, cols, cols, q, w)
			if p.t.name == "spotify_metadata_cache" {
				stmt = fmt.Sprintf("INSERT OR REPLACE INTO %s(%s) SELECT %s FROM backup.%s WHERE %s", q, cols, cols, q, w)
			}
			if _, err := tx.Exec(stmt); err != nil {
				fail("restore database (%s): %v", p.t.name, err)
			}
		}
	}
	if len(problems) > 0 {
		tx.Rollback()
		report()
	}
	must(tx.Commit(), "commit restore")
	_, err = live.Exec("DETACH DATABASE backup")
	must(err, "detach")

	// ---- after the tables: settings ----------------------------------------------------------------------------
	var boxID string
	if err := live.QueryRow("SELECT value FROM settings WHERE key='box.id'").Scan(&boxID); err != nil || boxID != "11111111-2222-4333-8444-555555555555" {
		fail("box.id of the live box was not kept")
	}
	var boxSettings string
	if err := live.QueryRow("SELECT value FROM settings WHERE key='box.settings'").Scan(&boxSettings); err != nil {
		fail("restored backup has no box settings")
	} else {
		var bs map[string]any
		if err := json.Unmarshal([]byte(boxSettings), &bs); err != nil {
			fail("box.settings is not JSON: %v", err)
		}
		langs := map[string]bool{"en": true, "de": true, "fr": true, "es": true, "it": true, "nl": true, "sv": true}
		for _, key := range []string{"language", "admin_language"} {
			if v, _ := bs[key].(string); v == "" || (key == "admin_language" && !langs[v]) {
				fail("box.settings: %s is missing or invalid (%v)", key, bs[key])
			}
		}
		// NG validates the stored settings as they are (it fills in nothing): every section must be there
		for _, section := range boxSettingsSections {
			if _, ok := bs[section]; !ok && !*contentsOnly {
				fail("box.settings has no %q: NG would refuse it (invalid restored settings)", section)
			}
		}
		if display, ok := bs["display"].(map[string]any); ok {
			if b, _ := display["brightness"].(float64); b < 1 || b > 100 {
				fail("invalid restored settings: display.brightness must be 1..100 (%v)", display["brightness"])
			}
		}
		if audio, ok := bs["audio"].(map[string]any); ok {
			// ValidateBoxSettings: audio.max_volume must be 1..100, audio.startup_volume between 0 and max_volume
			maxVolume, okMax := audio["max_volume"].(float64)
			startVolume, okStart := audio["startup_volume"].(float64)
			if !okMax || maxVolume != float64(int(maxVolume)) || maxVolume < 1 || maxVolume > 100 {
				fail("audio.max_volume must be 1..100 (%v)", audio["max_volume"])
			} else if !okStart || startVolume != float64(int(startVolume)) || startVolume < 0 || startVolume > maxVolume {
				fail("audio.startup_volume must be between 0 and max_volume (%v)", audio["startup_volume"])
			}
		}
		if *contentsOnly && !strings.Contains(boxSettings, "live-box") {
			fail("contents-only restore changed the box settings")
		}
	}
	var hash string
	if err := live.QueryRow("SELECT value FROM settings WHERE key='admin.password_hash'").Scan(&hash); err == nil {
		if !regexp.MustCompile(`^pbkdf2-sha256\$210000\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$`).MatchString(hash) && hash != "pbkdf2-sha256$210000$bGl2ZQ$bGl2ZQ" {
			fail("admin.password_hash has an unexpected form: %s", hash)
		}
	} else {
		fmt.Println("note: the restored box has no admin password hash")
	}

	checkContent(live, files, *contentsOnly)
	report()
}

func tableColumns(db *sql.DB, schema, table string) ([]string, error) {
	rows, err := db.Query(fmt.Sprintf("SELECT name FROM %s.pragma_table_info(?)", schema), table)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var cols []string
	for rows.Next() {
		var c string
		if err := rows.Scan(&c); err != nil {
			return nil, err
		}
		cols = append(cols, c)
	}
	return cols, rows.Err()
}

var (
	validID      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	ardURN       = regexp.MustCompile(`^urn:ard:show:[0-9a-f]{16}$`)
	tidalID      = regexp.MustCompile(`^[A-Za-z0-9_-]{1,120}$`)
	tidalNumeric = regexp.MustCompile(`^[0-9]{1,15}$`)
	hex32        = regexp.MustCompile(`^[0-9a-f]{32}$`)
	uuid4        = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
	spotifyID    = regexp.MustCompile(`^[A-Za-z0-9]{1,64}$`)
	artworkFile  = regexp.MustCompile(`^[0-9a-f]{32}\.(jpg|png|webp|gif)$`)
)

var providerTypes = map[string][]string{
	"local-library":    {"library", "path"},
	"nas-library":      {"path"},
	"mixed-collection": {"rows"},
	"resume-list":      {"limit"},
	"audible":          {"book", "collection"},
	"spotify":          {""},
	"music-assistant":  {""},
	"tidal":            {"library", "artist", "album", "playlist", "track"},
	"jellyfin":         {""},
	"stream":           {"url"},
	"podcast":          {"feed"},
	"ard-sounds":       {"show"},
	"radio":            {""},
}
var sortModes = map[string]bool{"manual": true, "alpha_asc": true, "alpha_desc": true, "natural_asc": true, "natural_desc": true, "date_asc": true, "date_desc": true, "numeric_asc": true, "numeric_desc": true}
var displayModes = map[string]bool{"inherit": true, "vertical": true, "horizontal": true, "coverflow": true}

type node struct {
	id, parent, nodeType, provider, sourceType, sourceRef, sortMode, displayMode, offline string
	collection                                                                            bool
}

func checkContent(db *sql.DB, files map[string]*zip.File, contentsOnly bool) {
	rows, err := db.Query(`SELECT id, COALESCE(parent_id,''), node_type, provider, source_type, source_ref, sort_mode, display_mode, offline_cache_mode, collection FROM navigation_nodes ORDER BY sort_order`)
	must(err, "read navigation")
	nodes := map[string]*node{}
	var order []*node
	for rows.Next() {
		n := &node{}
		must(rows.Scan(&n.id, &n.parent, &n.nodeType, &n.provider, &n.sourceType, &n.sourceRef, &n.sortMode, &n.displayMode, &n.offline, &n.collection), "scan node")
		if nodes[n.id] != nil {
			fail("duplicate node id %q", n.id)
		}
		nodes[n.id] = n
		order = append(order, n)
	}
	rows.Close()
	labels := map[string]int{}
	lrows, err := db.Query("SELECT node_id, language, label FROM navigation_labels")
	must(err, "read labels")
	for lrows.Next() {
		var id, lang, label string
		must(lrows.Scan(&id, &lang, &label), "scan label")
		if !validID.MatchString(lang) || strings.TrimSpace(label) == "" || len(label) > 160 {
			fail("node %s: invalid label %q/%q", id, lang, label)
		}
		labels[id]++
	}
	lrows.Close()
	spotifyByRow := map[string]int{}
	srows, err := db.Query("SELECT id, row_id, provider_type, provider_id, provider_uri, playback_sort FROM spotify_content_items")
	must(err, "read spotify items")
	for srows.Next() {
		var id, row, typ, pid, uri, sortv string
		must(srows.Scan(&id, &row, &typ, &pid, &uri, &sortv), "scan spotify")
		n := nodes[row]
		if n == nil || n.provider != "spotify" {
			fail("spotify item %s: row %s is not a Spotify media row", id, row)
		}
		if id != "spotify-"+typ+"-"+pid || uri != "spotify:"+typ+":"+pid || !spotifyID.MatchString(pid) {
			fail("spotify item %s: inconsistent ids (%s %s %s)", id, typ, pid, uri)
		}
		spotifyByRow[row]++
	}
	srows.Close()
	radioByRow := map[string]int{}
	stations := map[string]bool{}
	rrows, err := db.Query("SELECT id, row_id, stream_url, artwork_cache_path FROM radio_stations")
	must(err, "read radio")
	for rrows.Next() {
		var id, row, url, art string
		must(rrows.Scan(&id, &row, &url, &art), "scan radio")
		if n := nodes[row]; n == nil || n.provider != "radio" {
			fail("radio station %s: row %s is not a radio media row", id, row)
		}
		if !uuid4.MatchString(strings.TrimPrefix(id, "radio-")) {
			fail("radio station id %s is not radio-<UUIDv4>", id)
		}
		if !strings.HasPrefix(url, "http://") && !strings.HasPrefix(url, "https://") {
			fail("radio station %s: stream URL %q", id, url)
		}
		if art != "" {
			name, ok := strings.CutPrefix(art, "/api/artwork/")
			if !ok || !artworkFile.MatchString(name) {
				fail("radio station %s: artwork path %q is not /api/artwork/<file>", id, art)
			} else if files["files/artwork/"+name] == nil {
				fail("radio station %s: artwork %s is not in the backup", id, name)
			}
		}
		radioByRow[row]++
		stations[id] = true
	}
	rrows.Close()

	grouped := map[string]string{}
	for _, n := range order {
		if !validID.MatchString(n.id) {
			fail("invalid node id %q", n.id)
		}
		if labels[n.id] == 0 && n.id != "live-cat" {
			fail("node %s has no label", n.id)
		}
		if n.nodeType == "category" {
			if n.parent != "" {
				fail("category %s has a parent", n.id)
			}
			if !sortModes[n.sortMode] {
				fail("category %s: invalid sort_mode %q", n.id, n.sortMode)
			}
			continue
		}
		parent := nodes[n.parent]
		if parent == nil || parent.nodeType != "category" {
			fail("media %s: parent %q is not a category", n.id, n.parent)
		}
		types, ok := providerTypes[n.provider]
		if !ok {
			fail("media %s: unknown provider %q", n.id, n.provider)
			continue
		}
		valid := false
		for _, t := range types {
			valid = valid || t == n.sourceType
		}
		if !valid {
			fail("media %s: invalid source_type %q for %s", n.id, n.sourceType, n.provider)
		}
		if len(n.sourceRef) > 2048 {
			fail("media %s: source_ref is too long", n.id)
		}
		if !sortModes[n.sortMode] {
			fail("media %s: invalid sort_mode %q", n.id, n.sortMode)
		}
		if !displayModes[n.displayMode] {
			fail("media %s: display_mode must be inherit, vertical, horizontal or coverflow", n.id)
		}
		switch n.provider {
		case "local-library":
			if n.sourceType == "path" {
				c := filepath.Clean(n.sourceRef)
				if n.sourceRef == "" || filepath.IsAbs(c) || c == "." || c == ".." || strings.HasPrefix(c, "../") || c != n.sourceRef {
					fail("media %s: local path must be below the media root (%q)", n.id, n.sourceRef)
				}
			}
		case "mixed-collection":
			if n.sourceType != "rows" || !n.collection {
				fail("media %s: mixed collection requires source_type rows and collection=true", n.id)
			}
			var members []string
			if err := json.Unmarshal([]byte(n.sourceRef), &members); err != nil {
				fail("media %s: mixed collection members must be a JSON array", n.id)
			}
			for _, m := range members {
				mn := nodes[m]
				if mn == nil || mn.parent != n.parent || mn.nodeType != "row" || grouped[m] != "" || m == n.id {
					fail("media %s: invalid, duplicate or missing mixed collection member %q", n.id, m)
				}
				grouped[m] = n.id
			}
		case "resume-list":
			if v, err := strconv.Atoi(n.sourceRef); err != nil || v < 1 || v > 100 {
				fail("media %s: resume limit must be 1..100", n.id)
			}
		case "ard-sounds":
			if !ardURN.MatchString(n.sourceRef) && !strings.HasPrefix(n.sourceRef, "https://") {
				fail("media %s: ARD Sounds source must be a show URL or urn:ard:show ID", n.id)
			}
		case "podcast":
			if !strings.HasPrefix(n.sourceRef, "http://") && !strings.HasPrefix(n.sourceRef, "https://") {
				fail("media %s: podcast feed %q", n.id, n.sourceRef)
			}
			if n.offline != "off" {
				fail("media %s: podcast offline_cache_mode", n.id)
			}
		case "audible":
			if n.sourceType == "book" && strings.TrimSpace(n.sourceRef) == "" {
				fail("media %s: Audible source must select one audiobook", n.id)
			}
		case "tidal":
			if n.sourceType == "playlist" && !tidalID.MatchString(n.sourceRef) || (n.sourceType == "album" || n.sourceType == "artist" || n.sourceType == "track") && !tidalNumeric.MatchString(n.sourceRef) {
				fail("media %s: invalid TIDAL content id", n.id)
			}
		case "spotify":
			if spotifyByRow[n.id] == 0 {
				fmt.Printf("note: Spotify media %s has no items\n", n.id)
			}
		case "radio":
			if radioByRow[n.id] == 0 {
				fmt.Printf("note: radio media %s has no stations\n", n.id)
			}
		}
	}
	if contentsOnly {
		return
	}

	// ---- RFID cards ------------------------------------------------------------------------------------------
	targets := map[string]bool{"local-folder": true, "navigation-row": true, "spotify-album": true, "spotify-playlist": true, "radio-station": true, "ard-sounds-episode": true, "audible-book": true, "player-action": true, "reward-daily-time": true, "community-app": true}
	crows, err := db.Query("SELECT id, reader_id, tag_uid, target_type, target_id, created_at, updated_at FROM rfid_bindings")
	must(err, "read rfid")
	uids := map[string]bool{}
	for crows.Next() {
		var id, uid, tt, tid, created, updated string
		var reader sql.NullString
		must(crows.Scan(&id, &reader, &uid, &tt, &tid, &created, &updated), "scan rfid")
		if _, err := time.Parse(time.RFC3339Nano, created); err != nil {
			fail("rfid %s: created_at %q: %v", id, created, err)
		}
		if _, err := time.Parse(time.RFC3339Nano, updated); err != nil {
			fail("rfid %s: updated_at %q: %v", id, updated, err)
		}
		if !regexp.MustCompile(`^[0-9A-F]{1,40}$`).MatchString(uid) || uids[uid] {
			fail("rfid %s: tag uid %q", id, uid)
		}
		uids[uid] = true
		if !targets[tt] {
			fail("rfid %s: target type %q", id, tt)
		}
		switch tt {
		case "local-folder":
			if !hex32.MatchString(tid) {
				fail("rfid %s: local folder id %q", id, tid)
			}
		case "navigation-row":
			n := nodes[tid]
			if n == nil || n.nodeType != "row" || n.collection || n.provider == "mixed-collection" {
				fail("rfid %s: navigation row %q is no single playable media row", id, tid)
			} else if n.provider == "spotify" && spotifyByRow[tid] != 1 || n.provider == "radio" && radioByRow[tid] != 1 {
				fail("rfid %s: navigation row %q holds more than one item", id, tid)
			}
		case "radio-station":
			if !stations[tid] {
				fail("rfid %s: radio station %q does not exist", id, tid)
			}
		case "spotify-album":
			if !spotifyID.MatchString(tid) {
				fail("rfid %s: spotify album %q", id, tid)
			}
		}
	}
	crows.Close()
	var fk int
	frows, err := db.Query("PRAGMA foreign_key_check")
	must(err, "foreign key check")
	for frows.Next() {
		fk++
	}
	frows.Close()
	if fk > 0 {
		fail("foreign key check reports %d problem(s)", fk)
	}
}

func report() {
	if len(problems) > 0 {
		for _, p := range problems {
			fmt.Println("FAIL", p)
		}
		os.Exit(1)
	}
	fmt.Println("OK restore accepted")
	os.Exit(0)
}
