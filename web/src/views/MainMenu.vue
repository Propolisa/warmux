<script setup lang="ts">
// main_menu.cpp + data/menu.xml: 3×2 grid of picture buttons centered on
// background_main.jpg, version and website in green at the bottom.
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
  <main class="main" :style="{ backgroundImage: `url(${art('menu/background_main.jpg')})` }">
    <h1 class="visually-hidden">Warmux</h1>
    <nav class="grid">
      <WxButtonPic v-for="item in ITEMS" :key="item.view" :icon="item.icon" :label="item.label" @click="open(item.view)" />
    </nav>
    <footer>
      <p class="v1">Version :</p>
      <p class="v2">{{ catalog?.version }}</p>
      <p class="v1">http://www.warmux.org</p>
    </footer>
  </main>
</template>

<style scoped>
.main {
  position: fixed; inset: 0; display: grid; place-items: center;
  background: #000 center / 100% 100% no-repeat;
  padding: var(--safe-t) var(--safe-r) var(--safe-b) var(--safe-l);
}
@media (orientation: portrait) { .main { background-size: cover; background-position: 50% 0; } }
.grid {
  display: flex; flex-wrap: wrap; justify-content: center; align-content: center; gap: calc(2 * var(--px));
  width: min(100%, calc(3 * 122 * var(--px) + 8px)); min-height: calc(220 * var(--px));
}
footer {
  position: absolute; left: 0; right: 0; bottom: calc(var(--safe-b) + 2vh);
  text-align: center; color: var(--c-version); font-weight: var(--bold); line-height: 1.6;
}
.v1 { font-size: calc(16 * var(--px)); }
.v2 { font-size: calc(17 * var(--px)); }
</style>
