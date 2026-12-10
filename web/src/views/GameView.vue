<script setup lang="ts">
// The game: engine canvas (owned by App.vue), a pause button, the touch
// controls, and the overlays the engine's events drive — loading, pause (pause_menu.cpp),
// results (results_menu.cpp) and errors.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import WxButtonPic from '../components/WxButtonPic.vue'
import WxMenu from '../components/WxMenu.vue'
import WxTabs from '../components/WxTabs.vue'
import OptionsMenu from './OptionsMenu.vue'
import HelpMenu from './HelpMenu.vue'
import TouchControls from '../touch/TouchControls.vue'
import GameHud from '../hud/GameHud.vue'
import WeaponsMenu from '../hud/WeaponsMenu.vue'
import WorldOverlay from '../hud/WorldOverlay.vue'
import { command, game, startGame } from '../engine/session'
import { art, catalog, go, network, setup } from '../store'
import { play } from '../sound'
import { t } from '../i18n'

const canvas = () => document.getElementById('canvas') as HTMLCanvasElement
const sub = ref<'' | 'options' | 'help'>('')
const resultsTab = ref('podium')

onMounted(() => {
  canvas().focus()
  startGame({ ...setup, network: network.value })
})
onBeforeUnmount(() => { if (game.phase !== 'results') command({ type: 'quit' }) })

// The engine pauses (Esc, the clock of its control bar, F1, the options key)
// and waits in one of our menus until we resume or quit.
watch(() => game.phase === 'paused' && game.menu, (menu) => { if (menu) sub.value = menu === 'pause' ? '' : menu })
function pause() { play('clic'); command({ type: 'pause' }) }
function resume() { sub.value = ''; command({ type: 'resume' }); canvas().focus() }
function back() { game.menu === 'pause' ? (sub.value = '') : resume() } // closes a sub-menu
function quit() { play('cancel'); go('main') } // unmounting quits the engine's game
// Esc closes the menus, as in the original (the engine handles it in game).
// On release, like the engine: its keyup then lands in the menu, not the game.
const onKey = (e: KeyboardEvent) => {
  if (e.key !== 'Escape' || !e.isTrusted) return
  if (game.phase === 'paused') sub.value ? back() : resume()
  else if (game.phase === 'playing' && game.mock) pause()
}
addEventListener('keyup', onKey)
onBeforeUnmount(() => removeEventListener('keyup', onKey))
// A rotated screen gets frames of its new shape.
let resizing = 0
const onResize = () => { clearTimeout(resizing); resizing = setTimeout(() => command({ type: 'resize' }), 250) }
addEventListener('resize', onResize)
onBeforeUnmount(() => removeEventListener('resize', onResize))

const team = (id: string | null) => catalog.value!.teams.find((t) => t.id === id)
const winner = computed(() => team(game.results?.winner ?? null))
const winnerPlayer = computed(() => setup.teams.find((t) => t.id === game.results?.winner)?.name)
const percent = computed(() => Math.round(game.progress.value * 1000) / 10)
</script>

<template>
  <div class="game">
    <div v-if="game.phase === 'loading'" class="loading wx-scene" :style="{ '--scene': `url(${art('menu/background_loading.jpg')})` }">
      <p class="huge">{{ t('loading...') }}</p>
      <div class="progress" role="progressbar" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100">
        <i :style="{ width: `${percent}%` }" />
      </div>
      <p class="label">{{ game.progress.stalled ? t('Slow connection, retrying...') : t(game.progress.label) }}</p>
    </div>

    <button v-if="game.phase === 'playing'" type="button" class="pause-btn" :aria-label="t('Pause')" :title="`${t('Pause')} (Esc)`" @click="pause">II</button>
    <template v-if="game.phase === 'playing' || game.phase === 'paused'">
      <WorldOverlay />
      <GameHud />
      <WeaponsMenu />
    </template>
    <TouchControls />

    <div v-if="game.phase === 'paused'" class="overlay">
      <OptionsMenu v-if="sub === 'options'" :back="back" />
      <HelpMenu v-else-if="sub === 'help'" :back="back" />
      <div v-else class="pause" :style="{ backgroundImage: `url(${art('menu/quit.png')})` }">
        <nav class="wx-box grid">
          <WxButtonPic icon="menu/i_backtobattle.png" label="Back to battle" data-pad-back @click="resume" />
          <WxButtonPic icon="menu/i_options.png" label="Options menu" @click="sub = 'options'" />
          <WxButtonPic icon="menu/i_help.png" label="Help" @click="sub = 'help'" />
          <WxButtonPic icon="menu/i_quit.png" label="Quit game" @click="quit" />
        </nav>
      </div>
    </div>

    <WxMenu v-if="game.phase === 'results' && game.results" class="overlay" :ok="true" :cancel="false" @ok="go('main')">
      <WxTabs v-model="resultsTab" :tabs="[{ id: 'podium', label: 'Podium' }, { id: 'stats', label: 'Team stats' }]">
        <div v-if="resultsTab === 'podium'" class="podium">
          <p class="title big">{{ t('Winner') }}</p>
          <img v-if="winner?.flag" class="flag" :src="winner.flag" alt="" />
          <p class="bold">{{ winner?.name ?? t('Nobody!') }}</p>
          <p v-if="winnerPlayer" class="small">{{ t('Controlled by: ') }}{{ winnerPlayer }}</p>
          <img class="podium-img" :src="art('menu/podium.png')" alt="" />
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

    <WxMenu v-if="game.phase === 'error'" class="overlay" :ok="true" :cancel="false" @ok="go('main')">
      <div class="wx-box error"><p class="title">Error</p><p>{{ game.error }}</p></div>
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
  width: max(36px, var(--hit)); height: max(36px, var(--hit)); border: var(--border) solid var(--c-box-border); background: var(--c-box); font-weight: var(--bold);
}
.pause { position: absolute; inset: 0; display: grid; place-items: center; background: center / 100% 100% no-repeat; }
@media (max-height: 500px) { .pause { place-items: end center; padding-bottom: 3vh; } }
.pause .grid { display: grid; grid-template-columns: repeat(2, auto); gap: var(--margin); }
.podium { display: grid; justify-items: center; gap: var(--margin); }
.big { font-size: var(--f-big); }
.flag { width: calc(64 * var(--px)); }
.podium-img { max-width: 60%; }
.stats { border-collapse: collapse; margin: 0 auto; }
.stats td { padding: 2px var(--gap); }
.stats img { width: 32px; }
.error { max-width: 40rem; margin: auto; }
</style>
