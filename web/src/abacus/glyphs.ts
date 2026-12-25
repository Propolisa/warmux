// The Abacus quality's characters: the page is text, white on black. Colour
// is only for what is worth seeing at a glance (teams, health, danger,
// pickups, water); whatever is no fighter has its own character too.

export const COLORS = { danger: '#ff5a4a', fire: '#ffa030', good: '#6be36b', prize: '#ffe04a', water: '#4aa8ff' }

/** A fighter, whatever its team: it has a head, a belly and a foot. */
export const BODY = '&'
/** The teams' colours, in the order they play (their fighters' names say it too). */
export const TEAMS = ['#ffb000', '#4cc9ff', '#ff7ad1', '#8dfc6a', '#c8a2ff', '#ff8a6a', '#fff07a', '#5affd0']
export const teamLook = (order: number): [glyph: string, color: string] => [BODY, TEAMS[Math.max(0, order) % TEAMS.length]]
export const DEAD = '†'

/** What stands in the world, by engine/src/web/text.cpp's `Thing`; a fighter's (the first) in its team's colour. */
export const THINGS: [glyph: string, color?: string][] = [
  [BODY], ['·'], ['+'], ['·'], ['*', COLORS.fire], ['✚', COLORS.good], ['?', COLORS.prize], ['Θ', COLORS.danger], ['¤', COLORS.danger],
  ['🦄'], ['»'], ['!', COLORS.danger], ['o', COLORS.danger], ['§', COLORS.danger], ['●', COLORS.fire],
]
export const FIGHTER = 0

/** A cell of ground by its quarters (1 top left, 2 top right, 4 bottom left, 8 bottom right): plain ASCII, all as wide in any font. */
export const GROUND = ' \'`".[/F.\\]7_LJ#'

/** Rows of text from `cells`, a byte each. */
export function groundText(cells: Uint8Array, cols: number): string {
  let text = ''
  for (let i = 0; i < cells.length; i++) {
    if (i && i % cols === 0) text += '\n'
    text += GROUND[cells[i] & 15]
  }
  return text
}

/** An image's opaque parts (RGBA) as ground text of `cols` × `rows`. */
export function maskText(rgba: ArrayLike<number>, width: number, height: number, cols: number, rows: number): string {
  const cells = new Uint8Array(cols * rows)
  for (let r = 0; r < rows * 2; r++) for (let c = 0; c < cols * 2; c++) {
    const x = Math.floor((c + 0.5) / 2 / cols * width), y = Math.floor((r + 0.5) / 2 / rows * height)
    if (rgba[(y * width + x) * 4 + 3] >= 128) cells[(r >> 1) * cols + (c >> 1)] |= 1 << ((r & 1) * 2 + (c & 1))
  }
  return groundText(cells, cols)
}

const RAMP = ' .:-=+*#%@'
/** A picture (RGBA) in shades of text, a character a pixel. */
export function shadeText(rgba: ArrayLike<number>, width: number): string {
  let text = ''
  for (let i = 0; i < rgba.length; i += 4) {
    if (i && (i / 4) % width === 0) text += '\n'
    const light = (0.3 * rgba[i] + 0.59 * rgba[i + 1] + 0.11 * rgba[i + 2]) / 255 * rgba[i + 3] / 255
    text += RAMP[Math.min(RAMP.length - 1, Math.floor(light * RAMP.length))]
  }
  return text
}

/** `share` (0-1) of a rod's beads, on its left. */
export function rod(share: number, beads = 9): string {
  const on = Math.round(Math.max(0, Math.min(1, share)) * beads)
  return `${'●'.repeat(on)}──${'○'.repeat(beads - on)}`
}

// The engine's pictures (their paths in engine/data) as a few characters; the first match counts.
const ICONS: [RegExp, string, string?][] = [
  [/background|annulus|menu\/quit\./, ''],
  [/\/dead\./, DEAD],
  [/quit_title/, 'QUIT?'],
  [/i_backtobattle|\/left\.|big_left/, '«'], [/\/right\.|big_right/, '»'],
  [/i_play/, '▶'], [/network/, '<->'], [/i_options/, '[=]'], [/i_help/, '?'], [/i_credits/, '(c)'], [/i_replay|i_update|refresh|random_map/, '(~)'],
  [/cancel|i_quit|del_custom/, '×', COLORS.danger], [/disabled/, '×'], [/validate|enabled/, '√', COLORS.good], [/warning/, '/!\\', COLORS.prize],
  [/save/, '[v]'], [/send_txt/, '>_'], [/padlock/, '[#]'], [/add_custom/, '+'], [/podium/, '_1_'], [/install/, '[+]'], [/ico_maps/, '/\\/'],
  [/_ai_strong/, '@@'], [/_ai_dumb/, '@~'], [/_ai/, '@@'], [/player_|i_human/, ':)'],
  [/music|sound|bip/, '♪'], [/wind/, '~~~'], [/energy|medkit/, '+++', COLORS.good], [/bonus_box/, '?', COLORS.prize], [/display_name|language/, 'Abc'],
  [/multisky|sky/, '***'], [/fullscreen|resolution|scroll_on/, '[ ]'], [/hand-cursor/, '^'], [/mouse|cursor|key/, '<|'], [/fps/, '0-9'], [/timing/, '0:0'], [/gravity/, '|v|'],
  [/lastfire/, '^'], [/team_number/, '&&&'],
]
// The weapons', by their directory: no two alike. Fire burns or bursts, danger lies in wait.
const WEAPONS: Record<string, [string, string?]> = {
  air_attack: ['»»', COLORS.fire], airhammer: ['|T|'], anvil: ['T'], baseball: ['--o'], bazooka: ['==>', COLORS.fire], blowtorch: ['-=<', COLORS.fire],
  bounce_ball: ['(o)', COLORS.fire], cluster_bomb: ['o:.', COLORS.fire], cluzooka: ['=>:', COLORS.fire], construct: ['###'], disco_grenade: ["O'*", COLORS.fire],
  dynamite: ['!!', COLORS.danger], flamethrower: ['-<~', COLORS.fire], footbomb: ['<o>', COLORS.fire], gnu: ['🦄'], grapple: ['~~J'], grenade: ["o'", COLORS.fire],
  gun: ['r='], jet_pack: ['/^\\'], lowgrav: ['|^|'], m16: ['=r=-'], mine: ['¤', COLORS.danger], parachute: ['(|)'], polecat: ['§', COLORS.danger],
  rail_gun: ['=#=-'], riot_bomb: ['=o)', COLORS.fire], shotgun: ['==-:'], skip_turn: ['>>|'], slap: ['\\_o'], snipe_rifle: ['-,=='], suicide: ['***', COLORS.danger],
  supertux: ['&^', COLORS.fire], syringe: ['-|-'], teleportation: ['..:'],
}
const AUTOMATIC: [string, string?] = ['=>>', COLORS.fire] // (its picture is in the bazooka's directory)
/** A picture's characters, and their colour. */
export function icon(path: string): [text: string, color: string] {
  const weapon = /weapon\/.*auto/.test(path) ? AUTOMATIC : WEAPONS[path.match(/weapon\/(\w+)\//)?.[1] ?? '']
  if (weapon) return [weapon[0], weapon[1] ?? '#fff']
  const known = ICONS.find(([re]) => re.test(path))
  return known ? [known[1], known[2] ?? '#fff'] : [path.replace(/.*\//, '').replace(/\..*/, '').slice(0, 2), '#fff']
}

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
const uri = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`
const FONT = 'font-family="monospace" font-weight="bold" xml:space="preserve"'
/** Characters where an <img> or a CSS background wants a picture. */
export function textPicture([text, color]: [string, string]): string {
  const size = Math.min(56, 100 / Math.max(1, [...text].length)), wide = text.length > 4 ? 3 : 1
  return uri(`<svg xmlns="http://www.w3.org/2000/svg" width="${64 * wide}" height="64" viewBox="0 0 ${64 * wide} 64"><text x="50%" y="50%" dy=".35em" text-anchor="middle" font-size="${wide > 1 ? 52 : size}" fill="${color}" ${FONT}>${escape(text)}</text></svg>`)
}
/** Rows of text as a picture, each row as wide as it. */
export function rowsPicture(text: string, width: number, height: number): string {
  const rows = text.split('\n'), h = height / rows.length
  return uri(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-size="${h}" fill="#fff" ${FONT}>${
    rows.map((r, i) => `<text y="${((i + 0.8) * h).toFixed(1)}" textLength="${width}" lengthAdjust="spacingAndGlyphs">${escape(r)}</text>`).join('')}</svg>`)
}
