<script setup lang="ts">
// main_menu.cpp: a bordered box of picture buttons (4 per row) centered on
// background_main.jpg, version and website in orange at the bottom.
// (Benchmark and Quit have no meaning in a browser tab.)
import { computed } from 'vue'
import WxButtonPic from '../components/WxButtonPic.vue'
import { art, go, type View } from '../store'
import { play } from '../sound'
import { install, installPrompt } from '../pwa'
import { t } from '../i18n'

const items = computed((): { view: View; label: string; icon: string }[] => [
  { view: 'local', label: t('Play'), icon: 'menu/i_play.png' },
  { view: 'online', label: t('Network Game'), icon: 'menu/i_network.png' },
  { view: 'replay', label: t('Replay'), icon: 'menu/i_replay.png' },
  { view: 'options', label: t('Options'), icon: 'menu/i_options.png' },
  { view: 'help', label: t('Help'), icon: 'menu/i_help.png' },
  { view: 'credits', label: t('Credits'), icon: 'menu/i_credits.png' },
])
const open = (v: View) => { play('clic'); go(v) }
// Footer: when this build was published (in the player's own time and format) and its commit.
// Portrait: the same picture drawn taller (more sky and meadow), in place of the 4:3 one.
const tall = new URL('hd/menu/background_main_tall.webp', document.baseURI).href
const build = __BUILD__
const published = `${new Date(build.time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} · ${build.commit.slice(0, 7)}`
</script>

<template>
  <main class="main wx-scene" :style="{ '--scene': `url(${art('menu/background_main.jpg')})`, '--scene-tall': `url(${tall})` }">
    <h1 class="visually-hidden">Warmux</h1>
    <nav class="grid wx-box">
      <WxButtonPic v-for="item in items" :key="item.view" :icon="item.icon" :label="item.label" @click="open(item.view)" />
    </nav>
    <button v-if="installPrompt" type="button" class="install wx-box" @click="install">
      <img :src="art('icon/install_64x64.png')" alt="" /><span class="bold small">{{ t('Install') }}</span>
    </button>
    <footer>
      <p>{{ t('Version') }} {{ published }}</p>
      <p><a :href="`https://github.com/propolisa/warmux/commit/${build.commit}`" target="_blank" rel="noopener">github.com/propolisa/warmux</a></p>
    </footer>
  </main>
</template>

<style scoped>
.main {
  position: fixed; inset: 0; display: grid; place-items: center; container-type: size;
  --menu-px: var(--px); /* the global unit, for .grid to cap */
  padding: calc(var(--safe-t) + var(--gap)) calc(var(--safe-r) + var(--gap)) calc(var(--safe-b) + var(--gap)) calc(var(--safe-l) + var(--gap));
}
/* Portrait: the menu below the whole picture (title, goat, penguin). */
@media (orientation: portrait) {
  .main { place-items: end center; padding-bottom: calc(var(--safe-b) + 2 * var(--gap) + 1.5vh + 2.5em + 28px); } /* just above the footer */
  .main.wx-scene { background: rgb(198 217 221) var(--scene-tall) center top / cover no-repeat; }
}
/* GridBox(2 rows, 4 columns), filled left to right. Its pixel shrinks so the
   box (cols × 126 + 10 by rows × 116 + 10 engine px) always fits the safe area. */
.grid {
  --cols: 4; --rows: 2; --fit-h: var(--menu-px);
  --px: min(var(--menu-px), 100cqi / (var(--cols) * 126 + 10), var(--fit-h));
  --icon: calc(100 * var(--px)); --f-small: calc(12 * var(--px)); --margin: calc(5 * var(--px));
  display: grid; grid-template-columns: repeat(var(--cols), calc(120 * var(--px))); gap: calc(6 * var(--px));
  border-width: calc(3 * var(--px));
}
@media (max-width: 560px) { .grid { --cols: 2; --rows: 3; } }
/* Portrait, where room allows: its top below the goat, whose feet are at 43.7%
   of the tall picture (drawn to cover, from the top). */
@media (orientation: portrait) {
  .grid {
    --fit-h: max(0.6 * var(--menu-px), (100cqb + var(--safe-t) + var(--gap) - 0.437 * max(100dvh, 100vw * 1672 / 941)) / (var(--rows) * 116 + 10));
  }
}
.install {
  position: absolute; top: calc(var(--safe-t) + var(--gap)); right: calc(var(--safe-r) + var(--gap));
  display: flex; align-items: center; gap: var(--margin); min-height: var(--hit); color: var(--c-text);
}
.install:hover { color: var(--c-text-hover); border-color: var(--c-hover-frame); }
.install img { width: calc(24 * var(--px)); height: calc(24 * var(--px)); }
footer {
  position: absolute; left: 0; right: 0; bottom: calc(var(--safe-b) + 2 * var(--gap) + 1.5vh);
  text-align: center; color: var(--c-orange); font-weight: var(--bold); text-shadow: var(--text-shadow); line-height: 1.25;
}
footer a { color: inherit; text-decoration: none; }
</style>
