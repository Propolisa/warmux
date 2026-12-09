<script setup lang="ts">
// main_menu.cpp: a bordered box of picture buttons (4 per row) centered on
// background_main.jpg, version and website in orange at the bottom.
// (Benchmark, Replay and Quit have no meaning in a browser tab.)
import WxButtonPic from '../components/WxButtonPic.vue'
import { art, catalog, go, type View } from '../store'
import { play } from '../sound'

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
    <footer>
      <p>Version {{ catalog?.version }}</p>
      <p>www.wormux.org</p>
    </footer>
  </main>
</template>

<style scoped>
.main {
  position: fixed; inset: 0; display: grid; place-items: center;
  background: #000 var(--bg-main) center / 100% 100% no-repeat;
  padding: var(--safe-t) var(--safe-r) var(--safe-b) var(--safe-l);
}
/* Portrait: keep the whole title visible, the plain background fills below. */
@media (orientation: portrait) {
  .main { background: var(--bg-main) center top / 180% auto no-repeat, #000 var(--bg) center bottom / cover no-repeat; }
}
.grid {
  display: flex; flex-wrap: wrap; justify-content: center; gap: calc(6 * var(--px));
  width: min(100%, calc(4 * 120 * var(--px) + 3 * 6 * var(--px) + 2 * (var(--margin) + var(--border))));
  border-width: calc(3 * var(--px));
}
footer {
  position: absolute; left: 0; right: 0; bottom: calc(var(--safe-b) + 1.5vh);
  text-align: center; color: var(--c-orange); font-weight: var(--bold); text-shadow: var(--text-shadow); line-height: 1.25;
}
</style>
