// Activity alerts of a network game: who joins, leaves or is ready, the game
// starting, our turn, a vote, being kicked... while the player looks
// elsewhere. Opt-in per kind (the Options' Alerts tab; the lobby's toggle):
//  - in the tab's title, "(Room): Levi has joined!", alternating with the
//    page's own title until the page is back in front;
//  - as a system notification (Notification API, through the service
//    worker's registration where there is one, so an installed app shows it;
//    a click brings the game back, public/sw.js), once the player turned them
//    on, which asks the browser's permission then, never before.
// Only while the page is alive: a closed tab, or an app the phone's system
// stopped, hears nothing (no Web Push). Events come from what the page
// already hears from the engine (engine/session.ts): explicit ones (a vote,
// the turn, the phase), the rest told apart by diffing the players and the chat.
import { reactive, ref, watch } from 'vue'
import { game, hostNotice, players, VOTED_OUT } from './engine/session'
import { vote } from './engine/vote'
import { network, persisted } from './store'
import { t } from './i18n'
import type { LobbyPlayer } from './engine/bridge'

type Group = 'players' | 'match' | 'you'
interface Kind {
  group: Group
  /** Alerted in the title by default (system notifications: once turned on, those with `system`). */
  tab: boolean
  system: boolean
  /** Its name in the Options' Alerts tab. */
  label: () => string
  /** The alert's text, from what the event says (a player's name, a line). */
  text: (what: string) => string
}

/** Every kind of alert, in the order shown. Their ids are stable: settings
 *  and a later push sender may use them. */
export const KINDS = {
  join: { group: 'players', tab: true, system: true, label: () => t('A player joins'), text: (name) => t('%s has joined!', name) },
  leave: { group: 'players', tab: false, system: false, label: () => t('A player leaves'), text: (name) => t('%s left the game', name) },
  ready: { group: 'players', tab: false, system: false, label: () => t('A player is ready'), text: (name) => t('%s is ready', name) },
  chat: { group: 'players', tab: false, system: false, label: () => t('Chat messages'), text: (line) => line },
  start: { group: 'match', tab: true, system: true, label: () => t('The game starts'), text: () => t('The game has started!') },
  turn: { group: 'match', tab: true, system: true, label: () => t('Your turn'), text: () => t("It's your turn!") },
  over: { group: 'match', tab: false, system: false, label: () => t('The game ends'), text: () => t('The game is over') },
  host: { group: 'match', tab: false, system: false, label: () => t('The host changes'), text: (notice) => notice },
  idle: { group: 'match', tab: true, system: true, label: () => t('The room is idle'), text: () => t('No one has played in this room for a while: come back to keep it') },
  vote: { group: 'you', tab: false, system: true, label: () => t('A vote needs you'), text: (name) => t('Kick %s?', name) },
  offer: { group: 'you', tab: false, system: true, label: () => t('You may join the match'), text: () => t('Join the match') },
  kicked: { group: 'you', tab: true, system: true, label: () => t('You are kicked'), text: () => t("You've been kicked!") },
  ended: { group: 'you', tab: false, system: false, label: () => t('The connection ends'), text: (message) => message },
} satisfies Record<string, Kind>
export type AlertKind = keyof typeof KINDS
export const GROUPS: { id: Group; label: () => string }[] = [
  { id: 'players', label: () => t('Players') }, { id: 'match', label: () => t('Match') }, { id: 'you', label: () => t('For you') },
]
const ids = Object.keys(KINDS) as AlertKind[]

/** Per kind: in the title, as a notification; `system`: notifications turned on. */
export const alerts = persisted<{ system: boolean } & Record<AlertKind, { tab: boolean; system: boolean }>>('warmux.alerts', {
  system: false,
  ...Object.fromEntries(ids.map((id) => [id, { tab: KINDS[id].tab, system: KINDS[id].system }])) as Record<AlertKind, { tab: boolean; system: boolean }>,
})

// ---- system notifications: permission ----------------------------------------
type Permission = NotificationPermission | 'unsupported'
const supported = typeof Notification !== 'undefined'
/** The browser's answer so far ('default': not asked yet). */
export const permission = ref<Permission>(supported ? Notification.permission : 'unsupported')
// Turned off in the browser's site settings meanwhile: they show as off.
if (alerts.system && permission.value !== 'granted') alerts.system = false

/** Turns system notifications on or off; on asks the browser (call it from a click). */
export async function setSystem(on: boolean) {
  if (!on || !supported) return void (alerts.system = false)
  if (permission.value === 'default') permission.value = await Notification.requestPermission()
  alerts.system = permission.value === 'granted'
}
/** Why notifications can't show (one line), else ''. */
export const blockedHint = () => permission.value === 'unsupported' ? t("This browser can't show notifications: the tab's title still alerts you.")
  : permission.value === 'denied' ? t('Notifications are blocked for this site: allow them in the browser\'s site settings.') : ''

// ---- alerting -----------------------------------------------------------------
/** Whether the player looks elsewhere: the page hidden, or its window not in front. */
const away = () => document.hidden || !document.hasFocus()
const title = reactive({ base: '', text: '', count: 0 })
let flashing: ReturnType<typeof setInterval> | undefined

function flash(text: string) {
  if (!flashing) {
    title.base = document.title
    let on = false
    flashing = setInterval(() => (document.title = (on = !on) ? title.base || 'Warmux' : title.text), 1000)
  }
  title.count++
  title.text = `${title.count > 1 ? `[${title.count}] ` : ''}${text}`
  document.title = title.text
}
function restore() {
  if (away() || !flashing) return
  clearInterval(flashing)
  flashing = undefined
  document.title = title.base
  title.count = 0
}
addEventListener('focus', restore)
document.addEventListener('visibilitychange', restore)

async function notify(kind: AlertKind, room: string, body: string) {
  const options: NotificationOptions = { body, tag: `warmux-${kind}`, icon: 'assets/icon/warmux_256x256.png' }
  const registration = await navigator.serviceWorker?.getRegistration().catch(() => undefined)
  if (registration) return registration.showNotification(room, options)
  const n = new Notification(room, options)
  n.onclick = () => { window.focus(); n.close() }
}

/** Tells the player of an event, as they chose, if they look elsewhere. */
export function tell(kind: AlertKind, what = '') {
  const choice = alerts[kind]
  if (!away() || !(choice.tab || (alerts.system && choice.system))) return
  const room = network.value?.room || 'Warmux', text = KINDS[kind].text(what)
  if (choice.tab) flash(`(${room}): ${text}`)
  if (alerts.system && choice.system && permission.value === 'granted') notify(kind, room, text).catch((e) => console.warn('[warmux] notification:', e))
}

// ---- the events -----------------------------------------------------------------
const online = () => game.network && game.net === 'connected'

// The players, by id: who came, who went, who got ready. Not across a
// reconnection (a new host gives new ids): it starts again from what it finds.
let known: Map<number, LobbyPlayer> | null = null
watch(players, (list) => {
  if (!online() || !list.length) return void (known = null)
  const now = new Map(list.map((p) => [p.id, p]))
  if (known) {
    for (const p of list) {
      const was = known.get(p.id)
      if (p.me) continue
      if (!was) tell('join', p.name)
      else if (p.ready && !was.ready && game.phase === 'lobby') tell('ready', p.name)
    }
    for (const [id, p] of known) if (!now.has(id) && !p.me) tell('leave', p.name)
  }
  known = now
}, { deep: true })

// The lobby's chat: the lines new since the last snapshot (it keeps the last 40), said by others.
let lines: string[] = []
watch(() => game.lobby?.chat.map((c) => c.text) ?? [], (now) => {
  let kept = Math.min(lines.length, now.length)
  while (kept > 0 && lines.slice(lines.length - kept).join('\n') !== now.slice(0, kept).join('\n')) kept--
  const me = players.value.find((p) => p.me)?.name
  if (lines.length) for (const line of now.slice(kept)) if (/^.+?> /.test(line) && !line.startsWith(`${me}> `)) tell('chat', line)
  lines = now
})

watch(() => game.phase, (phase, was) => {
  if (!game.network) return
  if (phase === 'playing' && was === 'loading') tell('start')
  if (phase === 'results') tell('over')
})
watch(() => game.network && game.phase === 'playing' && !!game.turn?.mine, (mine) => mine && tell('turn'))
watch(() => vote.current, (v, was) => {
  const me = players.value.find((p) => p.me)
  if (!v || v === was || !me || v.target === me.id || v.by === me.id) return
  tell('vote', players.value.find((p) => p.id === v.target)?.name ?? '')
})
watch(() => game.joinMax > 0, (offered) => offered && tell('offer'))
watch(() => game.migration, (m) => m && tell('host', hostNotice.value))
watch(() => game.roomIdle, (idle) => idle && tell('idle'))
watch(() => game.netMessage, (message) => message && tell(message === VOTED_OUT() ? 'kicked' : 'ended', message))
