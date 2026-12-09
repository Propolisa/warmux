<script setup lang="ts">
// main_menu.cpp: a bordered box of picture buttons (4 per row) centered on
// background_main.jpg, version and website in orange at the bottom.
// (Benchmark, Replay and Quit have no meaning in a browser tab.)
import WxButtonPic from '../components/WxButtonPic.vue'
import { art, catalog, go, type View } from '../store'
import { play } from '../sound'
import { install, installPrompt } from '../pwa'
import { t } from '../i18n'

const ITEMS: { view: View; label: string; icon: string }[] = [
  { view: 'local', label: 'Play', icon: 'menu/i_play.png' },
  { view: 'online', label: 'Network Game', icon: 'menu/i_network.png' },
  { view: 'options', label: 'Options', icon: 'menu/i_options.png' },
  { view: 'help', label: 'Help', icon: 'menu/i_help.png' },
  { view: 'credits', label: 'Credits', icon: 'menu/i_credits.png' },
]
const open = (v: View) => { play('clic'); go(v) }
</script>

<template>
  <main class="main" :style="{ '--bg-main': `url(${art('menu/background_main.jpg')})`, '--bg': `url(${art('menu/background.jpg')})` }">
    <h1 class="visually-hidden">Warmux</h1>
    <nav class="grid wx-box">
      <WxButtonPic v-for="item in ITEMS" :key="item.view" :icon="item.icon" :label="item.label" @click="open(item.view)" />
    </nav>
    <button v-if="installPrompt" type="button" class="install wx-box" @click="install">
      <img :src="art('icon/install_64x64.png')" alt="" /><span class="bold small">{{ t('Install') }}</span>
    </button>
    <footer>
      <p>{{ t('Version') }} {{ catalog?.version }}</p>
      <p>www.wormux.org</p>
    </footer>
  </main>
</template>

<style scoped>
.main {
  position: fixed; inset: 0; display: grid; place-items: center;
  background: #000 var(--bg-main) center / 100% 100% no-repeat;
  padding: calc(var(--safe-t) + var(--gap)) calc(var(--safe-r) + var(--gap)) calc(var(--safe-b) + var(--gap)) calc(var(--safe-l) + var(--gap));
}
/* Portrait: the whole picture (title, goat, penguin) on top, continued
   below by its own bottom-edge colors, so there is no seam. */
@media (orientation: portrait) {
  .main {
    background: var(--bg-main) center top / 100% auto no-repeat,
      linear-gradient(to right, rgb(54 80 32), rgb(87 108 67), rgb(120 137 103));
    place-items: end center; padding-bottom: calc(var(--safe-b) + 4.5em);
  }
}
/* GridBox(2 rows, 4 columns), filled left to right. */
.grid {
  display: grid; grid-template-columns: repeat(4, calc(120 * var(--px))); gap: calc(6 * var(--px));
  border-width: calc(3 * var(--px)); max-width: 100%;
}
@media (max-width: 560px) { .grid { grid-template-columns: repeat(2, calc(120 * var(--px))); } }
.install {
  position: absolute; top: calc(var(--safe-t) + var(--gap)); right: calc(var(--safe-r) + var(--gap));
  display: flex; align-items: center; gap: var(--margin); min-height: var(--hit); color: var(--c-text);
}
.install:hover { color: var(--c-text-hover); border-color: var(--c-hover-frame); }
.install img { width: calc(24 * var(--px)); height: calc(24 * var(--px)); }
footer {
  position: absolute; left: 0; right: 0; bottom: calc(var(--safe-b) + 1.5vh);
  text-align: center; color: var(--c-orange); font-weight: var(--bold); text-shadow: var(--text-shadow); line-height: 1.25;
}
</style>
