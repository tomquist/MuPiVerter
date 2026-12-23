// The web page: collects the files and options, runs the converter in this tab and offers the result.
import initSqlJs, { type SqlJsStatic } from 'sql.js'
import sqlWasmUrl from 'sql.js/dist/sql-wasm-browser.wasm?url'
import { convert, type ConvertOptions, type ConvertResult, type Phase } from './convert.ts'
import type { Level } from './types.ts'
import { checkAdminPassword, errorMessage } from './util.ts'
import './styles.css'

// File System Access API (Chromium); not in TypeScript's DOM types yet
declare global {
  interface Window {
    showSaveFilePicker?: (options: { suggestedName?: string; types?: { description: string; accept: Record<string, string[]> }[] }) => Promise<FileSystemFileHandle>
  }
}

type Dictionary = Record<string, string>

const DE: Dictionary = {
  tagline: 'MuPiBox-Classic-Backup → MuPiBox-NG-Backup',
  privacy: 'Alles passiert in diesem Browser-Tab. Dein Backup wird nirgendwohin hochgeladen.',
  classic_title: 'Classic-Backup',
  classic_hint: 'In der Classic-Web-App: Einstellungen › Backup. Ein Vollbackup enthält auch deine lokalen Audiodateien, ein Konfigurationsbackup nur die Bibliothek. Eine einzelne data.json geht auch.',
  choose_file: 'Datei auswählen oder hierher ziehen',
  resume_hint: 'Optional, für die Wiedergabepositionen: die Weiterhören-Liste der Box (resume.json in /home/dietpi/.mupibox/data/library/). Backups ab Classic 5.1.8 enthalten sie schon.',
  choose_resume_file: 'resume.json auswählen (optional)',
  target_title: 'Ziel',
  target_fresh: 'Neues NG-Backup',
  target_fresh_hint: 'Für eine neue Box oder eine Box ohne Inhalte. Die Box-Einstellungen sind NG-Standard; Sprache und Admin-Passwort wählst du hier.',
  target_merge: 'In ein Backup meiner NG-Box einfügen (empfohlen für eine schon eingerichtete Box)',
  target_merge_hint: 'Lade zuerst in NG ein Konfigurationsbackup herunter (System & Wartung › Backup und Wiederherstellung). Dessen Einstellungen, Passwort, Anmeldungen und Fortschritt bleiben; die Classic-Inhalte und RFID-Karten kommen dazu.',
  language: 'Sprache der Box',
  password: 'NG-Admin-Passwort',
  password_repeat: 'Passwort wiederholen',
  password_hint: 'Mindestens 6 Zeichen mit Buchstaben und Ziffern. Nach dem Wiederherstellen fragt NG nach diesem Passwort.',
  choose_ng_file: 'NG-Backup (ZIP) auswählen',
  mode_append: 'Classic-Inhalte zu den Inhalten der NG-Box hinzufügen',
  mode_replace: 'Kategorien und Medien der NG-Box durch die Classic-Inhalte ersetzen',
  password_optional: 'Neues Admin-Passwort (optional)',
  options_title: 'Optionen',
  opt_media: 'Audiodateien eines Vollbackups übernehmen (werden beim Wiederherstellen in den NG-Musikordner kopiert)',
  opt_resume: 'Kategorie „Weiterhören“ anlegen, wie der Fortsetzen-Reiter in Classic',
  opt_positions: 'Übernehmen, wo lokale Alben angehalten wurden (Weiterhören-Liste); NG macht dort weiter',
  opt_ard: 'ARD-Sounds-Sendungen online nachschlagen (sendet nur die Sendungsnummern an api.ardaudiothek.de; NG braucht deren neue IDs)',
  convert: 'Umwandeln',
  progress_title: 'Wird umgewandelt …',
  result_title: 'Fertig',
  download: 'NG-Backup herunterladen',
  saved_note: 'Das NG-Backup wurde in die gewählte Datei gespeichert.',
  restore_title: 'Auf der NG-Box wiederherstellen',
  restore_1: 'NG-Admin-Oberfläche öffnen: System & Wartung › Backup und Wiederherstellung.',
  restore_2: 'Unter „MuPiBox-Backup auswählen“ die umgewandelte Datei wählen.',
  restore_3: '„Enthaltene Medien ebenfalls wiederherstellen“ anhaken, damit die Audiodateien kopiert werden.',
  restore_4: '„Nur Inhalte wiederherstellen“ ausgeschaltet lassen: nur eine vollständige Wiederherstellung übernimmt die RFID-Karten. („Nur Inhalte“ behält die Box-Einstellungen, lässt aber die Karten weg.)',
  restore_5: 'Wiederherstellen, dann mit dem Admin-Passwort anmelden und dich bei Spotify, Audible und anderen Diensten neu anmelden.',
  restore_spotify: 'Dein Backup enthält Spotify-Medien: NG ab 1.1.2 sperrt Spotify, bis du es in der Admin-Oberfläche aktivierst und dort bestätigst, dass nur Erwachsene die Box nutzen. Auf Boxen für Kinder soll Spotify laut NG ausgeschaltet bleiben.',
  restore_guide: 'Umstieg von Classic (Dokumentation von MuPiBox NG)',
  restore_safe: 'Wie die offizielle Umstiegsanleitung rät: das Classic-Backup aufheben, NG zuerst auf einer zweiten SD-Karte ausprobieren und die Classic-Karte erst ausmustern, wenn NG im Alltag läuft.',
  report_title: 'Protokoll der Umwandlung',
  about_title: 'Was umgewandelt wird',
  about_1: 'Kategorien (Hörspiele, Musik, Sonstiges) mit einem Medieneintrag pro Classic-Kachel; Kacheln mit mehreren Quellen werden zu gemischten NG-Sammlungen.',
  about_2: 'Lokale Ordner, Spotify-Alben/-Künstler/-Playlists/-Shows, Webradio (mit eigenen Covern), Podcasts, ARD-Sounds-Sendungen, Audible-Hörbücher und TIDAL.',
  about_3: 'RFID-Karten des Classic-NFC-Lesers, soweit NG ihr Ziel abspielen kann (Album, Ordner, Playlist, Radiosender, Podcast, Audible-Hörbuch).',
  about_4: 'Nicht umgewandelt: Box-/Hardware-Einstellungen, Spotify-Suchanfragen und -Hörbücher, Jellyfin, NAS, Spotify- und Podcast-Positionen und Passwörter aus Classic. Das Protokoll nennt jeden ausgelassenen Eintrag.',
  about_5: 'Für MuPiBox NG 1.1.1; NG 1.1.0 stellt die Backups ebenso wieder her (beides in CI geprüft).',
  about_source: 'Quelloffen:',
  about_unofficial: 'Kein offizielles MuPiBox-Projekt.',
  // messages
  m_no_classic: 'Bitte zuerst das Classic-Backup auswählen.',
  m_no_base: 'Bitte das NG-Backup auswählen, in das eingefügt werden soll.',
  m_password_mismatch: 'Die beiden Passwörter stimmen nicht überein.',
  m_password_needed: 'Bitte ein Admin-Passwort für die NG-Box wählen.',
  m_failed: 'Umwandlung fehlgeschlagen:',
  p_read_classic: 'Classic-Backup wird gelesen …',
  p_read_ng: 'NG-Backup wird gelesen …',
  p_hash: 'Admin-Passwort wird verschlüsselt …',
  p_ard: 'ARD-Sendungen werden nachgeschlagen …',
  p_plan: 'Inhalte werden zugeordnet …',
  p_database: 'NG-Datenbank wird geschrieben …',
  p_archive: 'Backup-Datei wird geschrieben …',
  summary: '{categories} Kategorien, {rows} Medieneinträge, {cards} RFID-Karten, {files} Dateien. {skipped} Einträge ausgelassen (siehe Protokoll).',
  level_skipped: 'Ausgelassen',
  level_warning: 'Hinweis',
  level_info: 'Info',
  env_error: 'Dieser Browser kann den Konverter nicht ausführen (WebAssembly, Streams und WebCrypto werden benötigt; die Seite muss über https:// oder http://localhost geöffnet werden).',
}
const EN: Dictionary = {
  m_no_classic: 'Choose the Classic backup first.',
  m_no_base: 'Choose the NG backup to merge into.',
  m_password_mismatch: 'The two passwords differ.',
  m_password_needed: 'Choose an admin password for the NG box.',
  m_failed: 'Conversion failed:',
  p_read_classic: 'Reading the Classic backup …',
  p_read_ng: 'Reading the NG backup …',
  p_hash: 'Hashing the admin password …',
  p_ard: 'Looking up ARD shows …',
  p_plan: 'Mapping the content …',
  p_database: 'Writing the NG database …',
  p_archive: 'Writing the backup file …',
  summary: '{categories} categories, {rows} media entries, {cards} RFID cards, {files} files. {skipped} items left out (see the report).',
  level_skipped: 'Left out',
  level_warning: 'Note',
  level_info: 'Info',
  env_error: 'This browser cannot run the converter (it needs WebAssembly, streams and WebCrypto, and the page must be opened via https:// or http://localhost).',
}

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id)
  if (!el) throw new Error(`#${id} is missing in the page`)
  return el as T
}
const input = (id: string) => $<HTMLInputElement>(id)
const originals = new Map<string, string>()
let uiLang = (localStorage.getItem('mupiverter-lang') || (navigator.language || 'en')).toLowerCase().startsWith('de') ? 'de' : 'en'

function t(key: string, vars: Record<string, string | number> = {}): string {
  const dict = uiLang === 'de' ? DE : EN
  let text = dict[key] ?? EN[key] ?? originals.get(key) ?? key
  for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{${k}}`, String(v))
  return text
}

function applyLanguage() {
  document.documentElement.lang = uiLang
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
    const key = el.dataset.i18n ?? ''
    if (!originals.has(key)) originals.set(key, el.textContent ?? '')
    el.textContent = (uiLang === 'de' && DE[key]) || originals.get(key) || ''
  }
  for (const b of document.querySelectorAll<HTMLElement>('[data-ui-lang]')) b.classList.toggle('active', b.dataset.uiLang === uiLang)
  const language = $<HTMLSelectElement>('language')
  if (!language.dataset.touched) language.value = uiLang === 'de' ? 'de' : 'en'
}

for (const b of document.querySelectorAll<HTMLElement>('[data-ui-lang]')) {
  b.addEventListener('click', () => {
    uiLang = b.dataset.uiLang === 'de' ? 'de' : 'en'
    localStorage.setItem('mupiverter-lang', uiLang)
    applyLanguage()
  })
}
$('language').addEventListener('change', () => ($('language').dataset.touched = '1'))

function setupDrop(dropId: string, inputId: string, nameId: string) {
  const drop = $(dropId)
  const fileInput = input(inputId)
  const show = () => {
    const f = fileInput.files?.[0]
    $(nameId).textContent = f ? `${f.name} (${formatBytes(f.size)})` : t($(nameId).dataset.i18n ?? '')
    drop.classList.toggle('has-file', !!f)
  }
  fileInput.addEventListener('change', show)
  drop.addEventListener('dragover', (e) => {
    e.preventDefault()
    drop.classList.add('over')
  })
  drop.addEventListener('dragleave', () => drop.classList.remove('over'))
  drop.addEventListener('drop', (e) => {
    e.preventDefault()
    drop.classList.remove('over')
    if (e.dataTransfer?.files.length) {
      fileInput.files = e.dataTransfer.files
      show()
    }
  })
}
setupDrop('classic-drop', 'classic-file', 'classic-name')
setupDrop('base-drop', 'base-file', 'base-name')
setupDrop('resume-drop', 'resume-file', 'resume-name')

const checkedValue = (name: string) => document.querySelector<HTMLInputElement>(`input[name=${name}]:checked`)?.value ?? ''
const target = () => checkedValue('target')
for (const r of document.querySelectorAll('input[name=target]')) {
  r.addEventListener('change', () => {
    $('fresh-options').hidden = target() !== 'fresh'
    $('merge-options').hidden = target() !== 'merge'
  })
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n
  let u = -1
  do {
    v /= 1024
    u++
  } while (v >= 1024 && u < units.length - 1)
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[u]}`
}

let sqlPromise: Promise<SqlJsStatic> | null = null
function loadSQL(): Promise<SqlJsStatic> {
  sqlPromise ??= initSqlJs({ locateFile: () => sqlWasmUrl })
  return sqlPromise
}

function checkEnvironment() {
  const ok = typeof WebAssembly === 'object' && typeof TransformStream === 'function' && typeof CompressionStream === 'function' && !!globalThis.crypto?.subtle
  if (!ok) {
    $('env-error').textContent = t('env_error')
    $('env-error').hidden = false
    $<HTMLButtonElement>('convert').disabled = true
  }
  return ok
}

let downloadURL: string | null = null

function showError(message: string) {
  $('env-error').textContent = message
  $('env-error').hidden = false
  $('env-error').scrollIntoView({ behavior: 'smooth', block: 'center' })
}

$('form').addEventListener('submit', async (event) => {
  event.preventDefault()
  $('env-error').hidden = true
  const classicFile = input('classic-file').files?.[0]
  if (!classicFile) return showError(t('m_no_classic'))
  const merge = target() === 'merge'
  const baseFile = merge ? (input('base-file').files?.[0] ?? null) : null
  if (merge && !baseFile) return showError(t('m_no_base'))
  let adminPassword = ''
  if (merge) {
    adminPassword = input('password-merge').value
  } else {
    adminPassword = input('password').value
    if (!adminPassword) return showError(t('m_password_needed'))
    if (adminPassword !== input('password2').value) return showError(t('m_password_mismatch'))
  }
  if (adminPassword) {
    const problem = checkAdminPassword(adminPassword)
    if (problem) return showError(problem)
  }

  const options: ConvertOptions = {
    language: $<HTMLSelectElement>('language').value,
    adminPassword,
    includeMedia: input('include-media').checked,
    resumeCategory: input('resume-category').checked,
    resolveArd: input('resolve-ard').checked,
    playPositions: input('play-positions').checked,
    mode: checkedValue('mode') === 'replace' ? 'replace' : 'append',
  }

  // Large results go straight to a file where the browser allows it (no copy of the whole backup in memory).
  const now = new Date()
  let fileHandle: FileSystemFileHandle | null = null
  let output: FileSystemWritableFileStream | null = null
  const big = classicFile.size + (baseFile?.size ?? 0) > 200 * 1024 * 1024
  if (big && typeof window.showSaveFilePicker === 'function') {
    try {
      const p = (n: number) => String(n).padStart(2, '0')
      fileHandle = await window.showSaveFilePicker({
        suggestedName: `mupibox-ng-backup-from-classic-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}.zip`,
        types: [{ description: 'ZIP', accept: { 'application/zip': ['.zip'] } }],
      })
      output = await fileHandle.createWritable()
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      fileHandle = null
    }
  }

  const button = $<HTMLButtonElement>('convert')
  const bar = $<HTMLProgressElement>('progress-bar')
  button.disabled = true
  $('result').hidden = true
  $('progress').hidden = false
  bar.removeAttribute('value')
  $('progress').scrollIntoView({ behavior: 'smooth', block: 'center' })
  const phaseText: Record<Phase, string> = { 'read-classic': 'p_read_classic', 'read-ng': 'p_read_ng', 'hash-password': 'p_hash', ard: 'p_ard', plan: 'p_plan', database: 'p_database', archive: 'p_archive' }

  try {
    const SQL = await loadSQL()
    const out = await convert({
      SQL,
      classicFile,
      baseFile,
      resumeFile: input('resume-file').files?.[0] ?? null,
      target: output,
      options,
      now,
      onProgress: (p) => {
        let text = t(phaseText[p.phase])
        if (p.phase === 'archive' && p.total) {
          const done = p.done ?? 0
          bar.value = done / p.total
          text += ` ${formatBytes(done)} / ${formatBytes(p.total)}`
        }
        $('progress-text').textContent = text
      },
    })
    showResult(out, !!fileHandle)
  } catch (error) {
    console.error(error)
    if (output) await output.abort().catch(() => undefined)
    $('progress').hidden = true
    showError(`${t('m_failed')} ${errorMessage(error)}`)
  } finally {
    button.disabled = false
  }
})

function showResult(out: ConvertResult, savedToFile: boolean) {
  $('progress').hidden = true
  const files = out.stats.mediaFiles ?? 0
  const skipped = out.report.filter((r) => r.level === 'skipped').length
  $('result-summary').textContent = t('summary', {
    categories: out.stats.categories ?? 0,
    rows: out.stats.rows ?? 0,
    cards: out.stats.rfidCards ?? 0,
    files,
    skipped,
  })
  if (downloadURL) URL.revokeObjectURL(downloadURL)
  const download = $<HTMLAnchorElement>('download')
  if (savedToFile || !out.result) {
    download.hidden = true
    $('saved-note').hidden = false
  } else {
    downloadURL = URL.createObjectURL(out.result)
    download.href = downloadURL
    download.download = out.fileName
    download.hidden = false
    $('saved-note').hidden = true
  }
  $('restore-media-step').hidden = !out.manifest.includes_media
  $('restore-spotify').hidden = !out.usesSpotify

  const report = $('report')
  report.replaceChildren()
  for (const level of ['skipped', 'warning', 'info'] satisfies Level[]) {
    const items = out.report.filter((r) => r.level === level)
    if (!items.length) continue
    const details = document.createElement('details')
    details.className = `report-${level}`
    details.open = level !== 'info'
    const summary = document.createElement('summary')
    summary.textContent = `${t(`level_${level}`)} (${items.length})`
    const ul = document.createElement('ul')
    for (const item of items) {
      const li = document.createElement('li')
      li.textContent = item.text
      ul.append(li)
    }
    details.append(summary, ul)
    report.append(details)
  }
  $('result').hidden = false
  $('result').scrollIntoView({ behavior: 'smooth', block: 'start' })
}

applyLanguage()
checkEnvironment()
