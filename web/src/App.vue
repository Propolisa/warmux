<script setup lang="ts">
// View switch (no router needed: the hash is the route, see store.ts).
// The canvas lives here, outside the views, because the engine keeps it for
// the whole page lifetime.
import { computed, watchEffect, type Component } from 'vue'
import { abacus, catalog, catalogError, settings, view, type View } from './store'
import { thrift } from './render/quality'
import MainMenu from './views/MainMenu.vue'
import LocalSetup from './views/LocalSetup.vue'
import OnlineMenu from './views/OnlineMenu.vue'
import ReplayMenu from './views/ReplayMenu.vue'
import OptionsMenu from './views/OptionsMenu.vue'
import HelpMenu from './views/HelpMenu.vue'
import CreditsMenu from './views/CreditsMenu.vue'
import GameView from './views/GameView.vue'
import TitleBar from './components/TitleBar.vue'
import PadToast from './input/PadToast.vue'
import WxQuestion from './components/WxQuestion.vue'
import CopyLog from './components/CopyLog.vue'
import { answer, game } from './engine/session'
import { t } from './i18n'

const VIEWS: Record<View, Component> = {
  main: MainMenu, local: LocalSetup, online: OnlineMenu, replay: ReplayMenu, options: OptionsMenu,
  help: HelpMenu, credits: CreditsMenu, game: GameView,
}
const current = computed(() => VIEWS[view.value])
// The Toaster Oven and the Abacus have nothing to spare for the page's own animations over a game.
watchEffect(() => document.documentElement.classList.toggle('still', view.value === 'game' && thrift(settings.graphics) > 0))
watchEffect(() => document.documentElement.classList.toggle('abacus', abacus.value)) // (abacus/theme.css)
</script>

<template>
  <TitleBar />
  <canvas id="canvas" v-show="view === 'game'" tabindex="0" @contextmenu.prevent />
  <div v-if="catalogError" class="fatal"><p>{{ t('Could not load game data (%s).', catalogError) }}</p><CopyLog /></div>
  <!-- Swapped in the same frame, as the original's menus: never a blank frame between. -->
  <component :is="current" v-else-if="catalog" :key="view" />
  <PadToast />
  <!-- The engine's questions (gui/question.cpp), in game or not: it waits for the answer. -->
  <WxQuestion v-if="game.question" :key="game.question.text" class="engine-question" :message="t(game.question.text)" :warning="game.question.warning" @close="answer" />
  <!-- What ended a network game (the host left, a lost connection...), over whatever screen follows. -->
  <WxQuestion v-else-if="game.netMessage" class="engine-question net-message" :message="game.netMessage" warning @close="game.netMessage = ''" />
</template>

<style>
#canvas {
  position: fixed; inset: 0; width: 100%; height: 100%; z-index: var(--z-canvas);
  display: block; background: #000; touch-action: none; outline: none;
  image-rendering: pixelated; /* drawn at its device-pixel size: never smoothed */
  cursor: var(--wx-cursor, auto) !important; /* the engine's pointer (hud/pointer.ts), over SDL's inline one */
}
.still *, .still *::before, .still *::after { animation: none !important; }
.still *:not(.abacus-world *), .still *::before, .still *::after { transition: none !important; } /* (the text world glides: abacus/world.ts) */
.engine-question { z-index: calc(var(--z-overlay) + 1); }
.fatal { display: grid; gap: var(--gap); padding: var(--s-5); text-align: center; }
.fade-enter-active, .fade-leave-active { transition: opacity var(--dur); }
.fade-enter-from, .fade-leave-to { opacity: 0; }
</style>
