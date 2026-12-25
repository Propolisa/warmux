<script setup lang="ts">
// The game: engine canvas (owned by App.vue), a pause button, the touch
// controls, and the overlays the engine's events drive — loading, pause (pause_menu.cpp),
// results (results_menu.cpp, with its "Save replay?" tab) and errors. Also
// plays a saved replay (the Replay screen's choice) with the same HUD.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import WxButtonPic from '../components/WxButtonPic.vue'
import WxMenu from '../components/WxMenu.vue'
import WxTabs from '../components/WxTabs.vue'
import WxCheckbox from '../components/WxCheckbox.vue'
import OptionsMenu from './OptionsMenu.vue'
import NetworkLobby from './NetworkLobby.vue'
import HelpMenu from './HelpMenu.vue'
import TouchControls from '../touch/TouchControls.vue'
import AbacusWorld from '../abacus/AbacusWorld.vue'
import GameHud from '../hud/GameHud.vue'
import WeaponsMenu from '../hud/WeaponsMenu.vue'
import WorldOverlay from '../hud/WorldOverlay.vue'
import AwayBanner from '../components/AwayBanner.vue'
import VotePrompt from '../components/VotePrompt.vue'
import PlayersMenu from '../components/PlayersMenu.vue'
import JoinPanel from '../components/JoinPanel.vue'
import InviteLink from '../components/InviteLink.vue'
import { command, game, hostNotice, me, startGame } from '../engine/session'
import { downloadSnapshot } from '../engine/snapshot'
import { attachZoom } from '../camera/controller'
import WxQuestion from '../components/WxQuestion.vue'
import CopyLog from '../components/CopyLog.vue'
import { abacus, art, catalog, go, network, replayToWatch, settings, setup, tallScene, written } from '../store'
import { play } from '../sound'
import { t } from '../i18n'

const canvas = () => document.getElementById('canvas') as HTMLCanvasElement
const sub = ref<'' | 'options' | 'help' | 'restart'>('')
const resultsTab = ref('podium')

// A replay to watch (ReplayMenu), else a game of the setup.
const watching = replayToWatch.value
replayToWatch.value = undefined
let detachZoom = () => {}
onMounted(() => {
  canvas().focus()
  detachZoom = attachZoom(canvas())
  startGame(watching ? { ...setup, map: watching.map, replay: watching.file, snapshot: watching.snapshot, network: undefined } : { ...setup, network: network.value })
})
// After a replay (its end, its stop button, Quit): back to the replays;
// after a network game, to the Online menu.
game.watching = !!watching
const done = () => go(watching ? 'replay' : game.network ? 'online' : 'main')
// Leaving the view ends the game; a network game also leaves its lobby (back
// in it after a game's results), or gives up connecting.
onBeforeUnmount(() => {
  detachZoom()
  if (game.network && game.net !== 'closed') {
    game.leaving = true
    command({ type: 'lobby-leave' })
    command({ type: 'quit' })
  } else if (game.phase !== 'results') command({ type: 'quit' })
})
function leaveLobby() { play('cancel'); game.leaving = true; done() }

// The engine pauses (Esc, the clock of its control bar, F1, the options key)
// and waits in one of our menus until we resume or quit.
watch(() => game.phase === 'paused' && game.menu, (menu) => { if (menu) sub.value = menu === 'pause' ? '' : menu })
// The pause menu's title, drawn apart from its scene (public/hd/menu/quit.webp) to sit over any crop of it.
const quitTitle = computed(() => (abacus.value ? written('quit_title') : new URL('hd/menu/quit_title.webp', document.baseURI).href))
function pause() { play('clic'); command({ type: 'pause' }) }
function resume() { sub.value = ''; command({ type: 'resume' }); canvas().focus() }
function back() { game.menu === 'pause' ? (sub.value = '') : resume() } // closes a sub-menu
function quit() { play('cancel'); done() } // unmounting quits the engine's game
// The host: the match again from scratch, same players and rules (web::Restart)
const hosting = computed(() => game.network && !game.watching && !!me.value?.master)
function restart() { sub.value = ''; command({ type: 'restart' }); command({ type: 'resume' }) }
// Esc closes the menus, as in the original (the engine handles it in game).
// On release, like the engine: its keyup then lands in the menu, not the game.
const onKey = (e: KeyboardEvent) => {
  if (e.key !== 'Escape' || !e.isTrusted) return
  if (game.phase === 'paused') sub.value ? back() : resume()
  else if (game.phase === 'playing' && game.mock) pause()
}
addEventListener('keyup', onKey)
onBeforeUnmount(() => removeEventListener('keyup', onKey))
// The phone's back (gesture or button) during a match, local or online, acts
// as Esc: it pauses, and in the pause menu goes back to battle. Leaving is the
// menu's Quit. A history entry of the page's own (same URL) takes the back.
let trapped = false
const trap = () => { if (!trapped) { history.pushState({ backPauses: true }, ''); trapped = true } }
watch(() => game.phase === 'playing' || game.phase === 'paused', (match) => match && trap(), { immediate: true })
const onPop = () => {
  if (!trapped || history.state?.backPauses) return
  trapped = false
  if (location.hash !== '#game') return // a navigation away (go(): popstate too), not the back
  if (game.phase === 'playing') pause()
  else if (game.phase === 'paused') sub.value ? back() : resume()
  else return history.back() // the match is over: the back goes on as the player meant
  trap()
}
addEventListener('popstate', onPop)
onBeforeUnmount(() => removeEventListener('popstate', onPop))

const team = (id: string | null) => catalog.value!.teams.find((t) => t.id === id)
const winner = computed(() => team(game.results?.winner ?? null))
const winnerPlayer = computed(() => setup.teams.find((t) => t.id === game.results?.winner)?.name)
const percent = computed(() => Math.round(game.progress.value * 1000) / 10)

// ResultsMenu's "Save replay?" tab: a file name ("Record %Y-%m-%d %HH%Mm%S.wrf")
// and a comment, saved by the Save button (or OK on this tab).
const tabs = computed(() => [{ id: 'podium', label: t('Podium') }, { id: 'stats', label: t('Team stats') },
  ...(game.results?.recorded ? [{ id: 'replay', label: t('Save replay?') }] : [])])
const pad = (n: number) => String(n).padStart(2, '0')
const now = new Date()
const replayName = ref(`Record ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}H${pad(now.getMinutes())}m${pad(now.getSeconds())}.wrf`)
const replayComment = ref(t('I like WarMUX :)'))
const saveMessage = ref<{ text: string; warning: boolean } | null>(null)
let leaveAfterSave = false
function saveReplay(leave = false) {
  if (!replayName.value.trim()) return void (saveMessage.value = { text: t('Invalid filename'), warning: true })
  play('clic')
  leaveAfterSave = leave
  command({ type: 'save-replay', name: replayName.value.trim(), comment: replayComment.value })
}
watch(() => game.replaySaved, (r) => {
  if (!r) return
  saveMessage.value = r.status === 'saved' ? { text: t('Replay saved'), warning: false }
    : { text: r.status === 'invalid' ? t('Invalid filename') : t('Failed to save replay'), warning: true }
  game.replaySaved = null
  if (r.status !== 'saved') leaveAfterSave = false
})
function closeSaveMessage() { saveMessage.value = null; if (leaveAfterSave) afterResults() }
// OK saves on the replay tab (ResultsMenu::signal_ok), then leaves: to the
// lobby when the network game goes on (the engine is back in it).
function resultsOk() { resultsTab.value === 'replay' ? saveReplay(true) : afterResults() }
function afterResults() {
  if (game.network && game.net !== 'closed') game.phase = 'lobby'
  else done()
}

// Players who left a network game: a notice for a few seconds (the game goes on
// without their teams, or ends, as in the original).
const clock = ref(Date.now())
const ticking = setInterval(() => (clock.value = Date.now()), 1000)
onBeforeUnmount(() => clearInterval(ticking))
const recent = (at: number) => clock.value - at < 6000
const leftNotice = computed(() => game.left.filter((p) => recent(p.at)).map((p) => p.name))
// The host left lately: its heir hosts the match
const hostNews = computed(() => game.migration && recent(game.migration.at) ? hostNotice.value : '')
const connecting = computed(() => game.network && game.net === 'connecting' && game.progress.label === t('Initialisation'))
</script>

<template>
  <div class="game">
    <div v-if="game.phase === 'loading'" class="loading wx-scene tall" :style="{ '--scene': `url(${art('menu/background_loading.jpg')})`, '--scene-tall': tallScene }">
      <p class="huge">{{ t('loading...') }}</p>
      <div class="progress" role="progressbar" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100">
        <i :style="{ width: `${percent}%` }" />
      </div>
      <p class="label">{{ game.progress.stalled ? t('Slow connection, retrying...') : connecting ? t('Connecting to %s...', network?.room ?? '') : game.progress.label }}</p>
    </div>

    <NetworkLobby v-if="game.phase === 'lobby' && game.lobby" class="overlay" :lobby="game.lobby" @leave="leaveLobby" />
    <!-- The host left: the room goes on, hosted again by its heir, the others rejoin. -->
    <div v-else-if="game.phase === 'lobby'" class="loading wx-scene" :style="{ '--scene': `url(${art('menu/background_network.jpg')})` }">
      <p class="label" role="status">{{ hostNotice || (game.resyncing ? t('Resynchronizing…') : t('Connecting to %s...', network?.room ?? '')) }}</p>
    </div>
    <!-- Top centre, over the game and the lobby, not in their way: who is away
         (the host dropped: it may come back; the player may not wait), who
         left, a vote to kick, the offer to join. The world's labels and
         messages keep clear of them. -->
    <div class="notices" data-label-avoid>
      <AwayBanner @quit="leaveLobby" />
      <!-- A match its host started alone: it waits, frozen, until a friend joins by the link. -->
      <div v-if="game.alone && game.phase === 'playing'" class="alone wx-box wx-panel" role="status">
        <p>{{ t('Waiting for friends to join... share the link') }}</p>
        <InviteLink />
      </div>
      <!-- Our game went out of sync: it takes the match again from the host, play goes on for the others
           (the in-game notice; the connecting screen says it in its own words meanwhile). -->
      <div v-if="game.resyncing && game.phase === 'playing'" class="resync wx-box wx-panel" role="status"><p>{{ t('Resynchronizing…') }}</p></div>
      <div v-if="(leftNotice.length || hostNews) && !game.hostAway && game.phase !== 'lobby'" class="left-notice wx-box wx-panel" role="alert">
        <img :src="art('menu/warning.png')" alt="" />
        <p v-if="hostNews" class="host-notice">{{ hostNews }}</p>
        <p v-for="name in leftNotice" :key="name">{{ t('%s left the game', name) }}</p>
      </div>
      <VotePrompt v-if="game.network" />
      <JoinPanel v-if="game.network && game.phase === 'playing'" />
    </div>
    <PlayersMenu v-if="game.network && game.phase === 'playing'" />

    <button v-if="game.phase === 'playing'" type="button" class="pause-btn" data-label-avoid :aria-label="t('Pause')" :title="`${t('Pause')} (Esc)`" @click="pause">II</button>
    <template v-if="game.phase === 'playing' || game.phase === 'paused'">
      <AbacusWorld v-if="abacus" />
      <WorldOverlay />
      <GameHud />
      <WeaponsMenu />
    </template>
    <TouchControls />

    <div v-if="game.phase === 'paused'" class="overlay">
      <OptionsMenu v-if="sub === 'options'" :back="back" />
      <HelpMenu v-else-if="sub === 'help'" :back="back" />
      <WxMenu v-else-if="sub === 'restart'" :ok="true" :back="back" @ok="restart">
        <p class="restart-ask big bold">{{ t('Restart the match from the start, for everyone?') }}</p>
      </WxMenu>
      <div v-else class="pause">
        <div class="card">
          <img class="scene" :src="art('menu/quit.png')" alt="" aria-hidden="true">
          <h2><img :src="quitTitle" :alt="t('Quit')"></h2>
          <nav class="wx-box grid">
            <WxButtonPic icon="menu/i_backtobattle.png" :label="t('Back to battle')" data-pad-back @click="resume" />
            <WxButtonPic icon="menu/i_options.png" :label="t('Options menu')" @click="sub = 'options'" />
            <WxButtonPic icon="menu/i_help.png" :label="t('Help')" @click="sub = 'help'" />
            <WxButtonPic v-if="hosting" icon="menu/i_update.png" :label="t('Restart match')" @click="sub = 'restart'" />
            <WxButtonPic icon="menu/i_quit.png" :label="t('Quit game')" @click="quit" />
          </nav>
          <!-- More friends welcome mid-match: they join by the room's link (network/join.h). -->
          <InviteLink v-if="game.network && !game.watching" class="invite-box wx-box" />
          <WxCheckbox v-if="game.network && !game.lobby?.room.ai" v-model="settings.aiStandIn" class="stand-in wx-box" :label="t('The AI plays for me when I am away')" />
          <button v-if="!game.watching" type="button" class="snapshot wx-box small bold" @click="downloadSnapshot">{{ t('Download debug snapshot') }}</button>
        </div>
      </div>
    </div>

    <WxMenu v-if="game.phase === 'results' && game.results" class="overlay" :ok="true" :cancel="false" @ok="resultsOk">
      <p v-if="hostNotice" class="host-notice notice title" role="status">{{ hostNotice }}</p>
      <WxTabs v-model="resultsTab" :tabs="tabs">
        <div v-if="resultsTab === 'podium'" class="podium">
          <p class="title big">{{ t('Winner') }}</p>
          <img v-if="winner?.flag" class="flag" :src="winner.flag" alt="" />
          <p class="bold">{{ winner?.name ?? t('Nobody!') }}</p>
          <p v-if="winnerPlayer" class="small">{{ t('Controlled by: ') }}{{ winnerPlayer }}</p>
          <img class="podium-img" :src="art('menu/podium.png')" alt="" />
        </div>
        <div v-else-if="resultsTab === 'replay'" class="save-replay">
          <button type="button" class="save" :style="{ backgroundImage: `url(${art('menu/save.png')})` }" :aria-label="t('Save')" :title="t('Save')" @click="saveReplay()" />
          <label class="field"><span>{{ t('Filename:') }}</span><input v-model="replayName" class="wx-input" maxlength="120" @keydown.enter="saveReplay()" /></label>
          <label class="field"><span>{{ t('Comment:') }}</span><input v-model="replayComment" class="wx-input" maxlength="200" @keydown.enter="saveReplay()" /></label>
        </div>
        <table v-else class="stats">
          <tr v-for="t in game.results.teams" :key="t.id">
            <td><img :src="team(t.id)?.flag ?? ''" alt="" /></td>
            <td class="bold">{{ t.name }}</td>
            <td>{{ t.energy }}</td>
          </tr>
        </table>
      </WxTabs>
    </WxMenu>

    <WxQuestion v-if="saveMessage" :message="saveMessage.text" :warning="saveMessage.warning" @close="closeSaveMessage" />

    <WxMenu v-if="game.phase === 'error'" class="overlay" :ok="true" :cancel="false" @ok="done()">
      <div class="wx-box error"><p class="title danger">{{ t('Error') }}</p><p>{{ game.error }}</p><CopyLog /></div>
    </WxMenu>
  </div>
</template>

<style scoped>
.overlay { position: fixed; inset: 0; z-index: var(--z-overlay); }
.loading {
  position: fixed; inset: 0; z-index: var(--z-overlay); display: grid; place-content: center; justify-items: center; gap: var(--gap);
  color: var(--c-text-light); text-shadow: var(--text-shadow);
}
.huge { font-size: var(--f-huge); margin-bottom: calc(40 * var(--px)); }
.progress { width: min(80vw, calc(400 * var(--px))); height: calc(12 * var(--px)); border: 1px solid #000; background: rgb(153 153 153 / 0.4); }
.progress i { display: block; height: 100%; background: var(--c-annulus); transition: width var(--dur); }
.label { font-size: var(--f-medium); font-weight: var(--bold); }
.pause-btn {
  position: fixed; z-index: var(--z-touch); top: calc(var(--safe-t) + 8px); left: calc(var(--safe-l) + 8px);
  width: max(36px, var(--hit)); height: max(36px, var(--hit)); border: 1px solid var(--c-touch-edge); border-radius: 50%;
  background: var(--c-touch-solid); box-shadow: var(--touch-shadow); font-weight: var(--bold); /* as the touch controls' (touch/TouchControls.vue) */
}
.pause { position: absolute; inset: 0; display: grid; place-items: safe center; overflow-y: auto; filter: drop-shadow(0 0.5em 1.5em rgb(0 0 0 / 0.5)); } /* (taller than the screen: it scrolls) */
/* The scene (quit.png; its HD copy without the title) is a card's backdrop at
   any aspect, cropped like `cover`; the title over it, the buttons below. */
.pause .card {
  position: relative; isolation: isolate; display: grid; place-items: center; align-content: space-evenly; gap: var(--margin);
  width: min(94vw, 120dvh, 1024px); aspect-ratio: 4 / 3; /* grows taller when the buttons need it */
  padding: calc(var(--margin) * 2);
  --radius: calc(var(--margin) * 2); border-radius: var(--radius);
  clip-path: inset(0 round var(--radius)); /* not overflow, which would stop it growing */
}
.pause .card::after { content: ''; position: absolute; inset: 0; border: var(--border) solid var(--c-box-border); border-radius: inherit; pointer-events: none; }
.pause .scene { position: absolute; z-index: -1; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.pause h2 { margin: 0; line-height: 0; }
.pause .stand-in { padding: 0 var(--gap); font-weight: var(--bold); }
.pause .invite-box { flex: none; justify-content: center; padding: 0 var(--gap); }
.pause .snapshot { min-height: var(--hit); padding: 2px var(--gap); color: var(--c-text); } /* a bug report's, out of the way */
.pause .snapshot:hover, .pause .snapshot:focus-visible { border-color: var(--c-hover-edge); box-shadow: var(--c-hover-shadow); outline: none; }
.pause h2 img { width: min(24rem, 60vw, 45dvh); filter: drop-shadow(0 0.15em 0.2em rgb(0 0 0 / 0.4)); }
/* Over the art, under its title (as the original's, centred); short screens: in one row. */
.pause .grid { display: grid; grid-template-columns: repeat(2, auto); gap: var(--margin); }
@media (max-height: 500px) { .pause .card { width: auto; aspect-ratio: auto; } .pause .grid { grid-template-columns: repeat(5, auto); --icon: calc(64 * var(--px)); } .pause .grid > * { width: calc(96 * var(--px)); } }
.podium { display: grid; justify-items: center; gap: var(--margin); }
.big { font-size: var(--f-big); }
.flag { width: calc(64 * var(--px)); }
.podium-img { max-width: 60%; }
.stats { border-collapse: collapse; margin: 0 auto; }
.stats td { padding: 2px var(--gap); }
.stats img { width: 32px; }
.error { max-width: 40rem; margin: auto; }
/* The network game's notices: top centre, over the game and the lobby, clicks
   passing through but for their buttons. */
.notices {
  position: fixed; z-index: calc(var(--z-overlay) + 2); top: calc(var(--safe-t) + 8px); left: 50%; translate: -50% 0;
  display: flex; flex-direction: column; align-items: center; gap: var(--margin); pointer-events: none; width: max-content;
  /* centred, clear of the minimap on the right (Minimap.vue) */
  max-width: max(min(92vw, 100vw - 2 * (var(--minimap-w, 0px) + var(--margin))), 18rem);
}
/* Portrait: under the pause and Players buttons, which they would cover, the players' list when open, and the minimap. */
@media (orientation: portrait) {
  .notices { top: max(calc(var(--safe-t) + 24px + 2 * max(36px, var(--hit))), var(--players-bottom, 0px) + var(--margin), var(--minimap-b, 0px) + var(--margin));
    max-width: 92vw; }
}
.left-notice {
  display: grid; grid-template-columns: auto 1fr; align-items: center; gap: 0 var(--gap);
  font-size: var(--f-medium); font-weight: var(--bold);
}
.left-notice img { grid-row: span 9; width: calc(32 * var(--px)); }
.alone { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: var(--margin) var(--gap); pointer-events: auto; font-size: var(--f-medium); font-weight: var(--bold); }
.alone p { margin: 0; }
.resync { font-size: var(--f-medium); font-weight: var(--bold); }
.restart-ask { text-align: center; max-width: 30em; margin: auto; }
.resync p { margin: 0; }
.alone .invite { flex: none; }
/* The "Save replay?" tab: the save button (menu/save.png, 64) beside the file name and comment. */
.save-replay {
  display: grid; grid-template-columns: calc(64 * var(--px)) 1fr; grid-template-rows: auto auto; gap: var(--margin) var(--gap);
  align-items: center; font-size: var(--f-medium);
}
.save { grid-row: span 2; width: calc(64 * var(--px)); height: calc(64 * var(--px)); border: var(--border) solid var(--c-box-border); border-radius: var(--radius-s); padding: 0; background: center / contain no-repeat; }
.save:hover { border-color: var(--c-hover-edge); box-shadow: var(--c-hover-shadow); }
.field { display: grid; grid-template-columns: minmax(5.5em, auto) 1fr; align-items: center; gap: var(--gap); font-weight: var(--bold); }
</style>
