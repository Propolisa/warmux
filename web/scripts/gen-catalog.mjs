#!/usr/bin/env node
// Generates web/public/catalog.json (teams, maps, game modes, languages,
// credits) from engine/data and copies only the images the menus need into
// web/public/assets. Runs before `vite dev` / `vite build` (see package.json).
// Dependency-free: the XML here is simple enough for a few regexes.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, copyFileSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const data = join(root, 'engine', 'data')
const pub = join(here, '..', 'public')
const assets = join(pub, 'assets')

const read = (p) => readFileSync(p, 'utf8').replace(/<!--[\s\S]*?-->/g, '')
const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}\\s*>`))
  return m ? unescape(m[1].trim()) : undefined
}
const num = (xml, name, dflt) => {
  const v = tag(xml, name)
  return v === undefined || Number.isNaN(Number(v)) ? dflt : Number(v)
}
const attr = (s, name) => {
  const m = s.match(new RegExp(`\\b${name}="([^"]*)"`))
  return m ? unescape(m[1]) : undefined
}
const surface = (xml, name) => {
  const m = xml.match(new RegExp(`<surface[^>]*name="${name}"[^>]*>`))
  return m ? attr(m[0], 'file') : undefined
}
// UI art keeps its engine/data path under assets/; an upscaled copy in
// public/hd/<same path> (made by the art pipeline, photos as .webp, icons cut
// from the original drawings as .svg) wins when present.
const art = {}
function useArt(rel) {
  if (!existsSync(join(data, rel))) return null
  copy(join(data, rel), join(assets, rel))
  const hd = [rel, ...['.webp', '.svg'].map((e) => rel.replace(/\.\w+$/, e))].find((r) => existsSync(join(pub, 'hd', r)))
  const file = hd ? `hd/${hd}` : `assets/${rel}`
  // Same name, new content across builds: the URL carries a content hash.
  return (art[rel] = `${file}?v=${createHash('sha256').update(readFileSync(join(pub, file))).digest('hex').slice(0, 8)}`)
}
const dirs = (p) => readdirSync(p).filter((d) => statSync(join(p, d)).isDirectory()).sort()

// Copy only when changed (keeps dev restarts instant).
let copied = 0
function copy(src, dest) {
  mkdirSync(dirname(dest), { recursive: true })
  if (existsSync(dest) && statSync(dest).size === statSync(src).size) return
  copyFileSync(src, dest)
  copied++
}

// ---- teams ----------------------------------------------------------------
const teams = []
for (const id of dirs(join(data, 'team'))) {
  const file = join(data, 'team', id, 'team.xml')
  if (!existsSync(file)) continue
  const xml = read(file)
  const characters = [...xml.matchAll(/<character\b[^>]*>/g)].map((m) => attr(m[0], 'name')).filter(Boolean)
  const flagFile = ['flag64.png', 'flag.png'].find((f) => existsSync(join(data, 'team', id, f)))
  teams.push({ id, name: tag(xml, 'name') ?? id, characters, flag: flagFile ? useArt(`team/${id}/${flagFile}`) : null })
}

// ---- maps -----------------------------------------------------------------
const maps = []
for (const id of dirs(join(data, 'map'))) {
  const file = join(data, 'map', id, 'config.xml')
  if (!existsSync(file)) continue
  const xml = read(file)
  const previewFile = surface(xml, 'preview')
  const preview = previewFile ? useArt(`map/${id}/${previewFile}`) : null
  const authorXml = tag(xml, 'author') ?? ''
  maps.push({
    id,
    name: tag(xml.replace(/<author>[\s\S]*?<\/author>/, ''), 'name') ?? id,
    preview,
    author: {
      name: tag(authorXml, 'name') ?? null,
      nickname: tag(authorXml, 'nickname') ?? null,
      country: tag(authorXml, 'country') ?? null,
    },
    random: num(xml, 'random', 0) === 1,
    open: num(xml, 'is_open', 1) === 1,
    mines: num(xml, 'nb_mine', 0),
    water: tag(xml, 'water') ?? null,
  })
}
useArt('map/random_map.jpg')

// ---- game modes -----------------------------------------------------------
const MODE_ORDER = ['classic', 'unlimited', 'blitz'] // GameMode::ListGameModes()
const gameModes = []
for (const id of MODE_ORDER) {
  const file = join(data, 'game_mode', `${id}.xml`)
  if (!existsSync(file)) continue
  const xml = read(file)
  const energy = xml.match(/<energy\b[^>]*>/)?.[0] ?? ''
  gameModes.push({
    id,
    rules: tag(xml, 'rules') ?? 'classic',
    turnDuration: num(xml, 'duration_turn', 60),
    deathModeDelay: num(xml, 'duration_before_death_mode', 600),
    deathModeDamage: num(xml, 'damage_per_turn_during_death_mode', 5),
    gravity: num(xml, 'gravity', 30),
    maxTeams: num(xml, 'max_teams', 8),
    nbCharacters: num(xml, 'nb_characters', 6),
    initialEnergy: Number(attr(energy, 'initial') ?? 100),
    maxEnergy: Number(attr(energy, 'maximum') ?? 200),
    characterSwitching: tag(xml, 'allow_character_selection') ?? 'before_first_action',
  })
}

// ---- weapon icons (Game tab's weapon settings; the list itself is the engine's)
const weaponIcons = Object.fromEntries([...read(join(data, 'weapons.xml')).matchAll(/<surface name="(\w+)_ico" file="([^"]+)"/g)]
  .filter(([, , file]) => useArt(file)).map(([, id, file]) => [id, file]))

// ---- in-game HUD art (hud/GameHud.vue): the wind's leaves, the teams' death flags
useArt('interface/whitetheme/wind.png')
for (const t of teams) useArt(`team/${t.id}/dead.png`)
// ...and what is drawn over the world (hud/WorldOverlay.vue, hud/Minimap.vue)
for (const f of ['interface/not_skin/background_help.png', 'interface/whitetheme/lastfire.png', 'object/medkit.png', 'object/bonus_box.png', 'interface/whitetheme/box_big.png']) useArt(f)

// ...the mouse pointers over the world (cursors.xml: file and hotspot)
const cursors = Object.fromEntries([...read(join(data, 'cursors.xml')).matchAll(/<mouse_cursor\b[^>]*>/g)]
  .map(([m]) => [attr(m, 'name'), { file: attr(m, 'file'), x: Number(attr(m, 'x')), y: Number(attr(m, 'y')) }])
  .filter(([, c]) => useArt(c.file)))

// ---- default key bindings ---------------------------------------------------
const cfg = read(join(data, 'warmux_default_config.xml'))
const kb = cfg.match(/<section name="default_keyboard_layout">([\s\S]*?)<\/section>/)?.[1] ?? ''
const keyBindings = [...kb.matchAll(/<bind\b[^>]*>/g)].map((m) => ({
  key: attr(m[0], 'key'),
  action: attr(m[0], 'action'),
  shift: attr(m[0], 'shift') === 'true' || undefined,
  control: attr(m[0], 'control') === 'true' || undefined,
  alt: attr(m[0], 'alt') === 'true' || undefined,
}))

// ---- languages (same list as the native options menu) ----------------------
const optionsCpp = readFileSync(join(root, 'engine', 'src', 'menu', 'options_menu.cpp'), 'utf8')
const languages = [...optionsCpp.matchAll(/AddLanguageItem\("([^"]+)",\s*"([^"]+)"/g)]
  .map((m) => ({ code: m[2], name: m[1] }))

// ---- translations: engine/po/<lang>.po -> assets/locale/<lang>.json -------
// {msgid: msgstr} of the engine's catalog; the menus' labels are its msgids.
// (Fuzzy and untranslated entries are skipped, as gettext does.)
const poString = (lines) => lines.map((l) => JSON.parse(l.replace(/^(msgid|msgstr(\[0\])?)\s+/, ''))).join('')
mkdirSync(join(assets, 'locale'), { recursive: true })
for (const f of readdirSync(join(root, 'engine', 'po')).filter((f) => f.endsWith('.po'))) {
  const messages = {}
  for (const entry of readFileSync(join(root, 'engine', 'po', f), 'utf8').split(/\n\s*\n/)) {
    if (/^#,.*fuzzy/m.test(entry)) continue
    const lines = entry.split('\n').filter((l) => !l.startsWith('#'))
    const start = (re) => lines.findIndex((l) => re.test(l))
    const id = start(/^msgid /), str = start(/^msgstr(\[0\])? /)
    if (id < 0 || str < 0) continue
    const end = (i) => { let j = i + 1; while (j < lines.length && lines[j].startsWith('"')) j++; return j }
    const msgid = poString(lines.slice(id, end(id)))
    const msgstr = poString(lines.slice(str, end(str)))
    if (msgid && msgstr) messages[msgid] = msgstr
  }
  writeFileSync(join(assets, 'locale', f.replace(/\.po$/, '.json')), JSON.stringify(messages))
}

// ---- credits --------------------------------------------------------------
const authorsXml = read(join(data, 'authors.xml'))
const credits = ['team', 'contributors', 'thanks'].map((group) => ({
  title: group.toUpperCase(),
  sections: [...(tag(authorsXml, group) ?? '').matchAll(/<section title="([^"]*)">([\s\S]*?)<\/section>/g)].map((s) => ({
  title: unescape(s[1]),
  people: [...s[2].matchAll(/<author>([\s\S]*?)<\/author>/g)].map((a) => ({
    name: tag(a[1], 'name') ?? '',
    nickname: tag(a[1], 'nickname') ?? null,
    description: tag(a[1], 'description') ?? null,
    country: tag(a[1], 'country') ?? null,
  })),
  })),
}))

// ---- UI art, sounds, font (paths as in engine/data, see useArt) ----------
for (const f of readdirSync(join(data, 'menu'))) if (/\.(png|jpg)$/.test(f) && !f.startsWith('help_')) useArt(`menu/${f}`)
for (const f of ['help_team_selection.jpg', 'help_game_mode.jpg', 'help_ingame.jpg', 'help_interface.png', 'help_touch_interface.png', 'help_replay.png', 'help_minimap.png']) useArt(`menu/${f}`)
// Touch controls: the original touch bar's buttons, the pointing hand of the coach marks.
for (const f of ['interface/not_skin/background_control_interface.png', 'interface/whitetheme/cursors/hand-cursor.png']) useArt(f)
for (const f of ['cancel', 'clic', 'error', 'ok']) useArt(`sound/default/misc/${f}.ogg`)
useArt('music/menu/Divertissement_pour_flute.ogg')
useArt('font/Ubuntu-R.ttf')
// PWA icons (public/manifest.webmanifest); the maskable one is the SVG logo
// inset into the safe zone on the theme color.
for (const f of ['warmux_128x128.png', 'warmux_192x192.png', 'warmux_256x256.png', 'warmux_512x512.png', 'warmux.svg', 'install_64x64.png']) useArt(`icon/${f}`)
const logo = read(join(data, 'icon', 'warmux.svg')).replace(/<\?xml[^>]*>/, '')
writeFileSync(join(assets, 'icon', 'warmux-maskable.svg'),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#3b5881"/>` +
  logo.replace(/<svg\b[^>]*>/, (tag) => tag.replace(/\s(width|height)="[^"]*"/g, '')
    .replace('<svg', '<svg x="15" y="15" width="70" height="70" viewBox="0 0 512 512"')) + '</svg>')
copy(join(root, 'logo.png'), join(assets, 'logo.png'))

function engineVersion() {
  for (const [f, re] of [['CMakeLists.txt', /set\(VERSION "([^"]+)"\)/], ['configure.ac', /AC_INIT\(\[?[^,]+\]?,\s*\[?([^\],)]+)/]]) {
    const p = join(root, 'engine', f)
    const m = existsSync(p) && readFileSync(p, 'utf8').match(re)
    if (m) return m[1]
  }
  return 'web'
}
const version = engineVersion()

const catalog = { version, teams, maps, gameModes, weaponIcons, cursors, keyBindings, languages, credits, art }
mkdirSync(pub, { recursive: true })
writeFileSync(join(pub, 'catalog.json'), JSON.stringify(catalog))
console.log(`catalog: ${teams.length} teams, ${maps.length} maps, ${gameModes.length} modes, ${languages.length} languages; ${copied} assets copied`)
