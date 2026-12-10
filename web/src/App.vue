<script setup lang="ts">
// View switch (no router needed: the hash is the route, see store.ts).
// The canvas lives here, outside the views, because the engine keeps it for
// the whole page lifetime.
import { computed, type Component } from 'vue'
import { catalog, catalogError, view, type View } from './store'
import MainMenu from './views/MainMenu.vue'
import LocalSetup from './views/LocalSetup.vue'
import OnlineMenu from './views/OnlineMenu.vue'
import OptionsMenu from './views/OptionsMenu.vue'
import HelpMenu from './views/HelpMenu.vue'
import CreditsMenu from './views/CreditsMenu.vue'
import GameView from './views/GameView.vue'
import TitleBar from './components/TitleBar.vue'
import PadToast from './input/PadToast.vue'

const VIEWS: Record<View, Component> = {
  main: MainMenu, local: LocalSetup, online: OnlineMenu, options: OptionsMenu,
  help: HelpMenu, credits: CreditsMenu, game: GameView,
}
const current = computed(() => VIEWS[view.value])
</script>

<template>
  <TitleBar />
  <canvas id="canvas" v-show="view === 'game'" tabindex="0" @contextmenu.prevent />
  <p v-if="catalogError" class="fatal">Could not load game data ({{ catalogError }}).</p>
  <Transition v-else-if="catalog" name="fade" mode="out-in">
    <component :is="current" :key="view" />
  </Transition>
  <PadToast />
</template>

<style>
#canvas {
  position: fixed; inset: 0; width: 100%; height: 100%; z-index: var(--z-canvas);
  display: block; background: #000; touch-action: none; outline: none;
  image-rendering: pixelated; /* drawn at its device-pixel size: never smoothed */
}
.fatal { padding: var(--s-5); text-align: center; }
.fade-enter-active, .fade-leave-active { transition: opacity var(--dur-2) var(--ease); }
.fade-enter-from, .fade-leave-to { opacity: 0; }
</style>
