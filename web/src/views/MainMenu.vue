<script setup lang="ts">
// engine/src/menu/main_menu.cpp: Play, Network game, Options, Help, Credits
// (Quit and Benchmark make no sense in a browser tab).
import { catalog, go, type View } from '../store'

const ITEMS: { view: View; label: string; icon: string }[] = [
  { view: 'local', label: 'Play', icon: 'i_play' },
  { view: 'online', label: 'Play online', icon: 'i_network' },
  { view: 'options', label: 'Options', icon: 'i_options' },
  { view: 'help', label: 'Help', icon: 'i_help' },
  { view: 'credits', label: 'Credits', icon: 'i_credits' },
]
</script>

<template>
  <main class="main">
    <h1 class="logo"><img src="assets/ui/logo.png" alt="" />Warmux</h1>
    <nav>
      <button v-for="(item, i) in ITEMS" :key="item.view" type="button" :class="{ hero: i === 0 }" @click="go(item.view)">
        <img :src="`assets/ui/${item.icon}.png`" alt="" />
        <span>{{ item.label }}</span>
      </button>
    </nav>
    <p class="version dim">Version {{ catalog?.version }}</p>
  </main>
</template>

<style scoped>
.main {
  height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: space-between;
  gap: var(--s-3);
  padding: calc(var(--safe-t) + var(--s-4)) calc(var(--safe-r) + var(--s-3)) calc(var(--safe-b) + var(--s-2)) calc(var(--safe-l) + var(--s-3));
  background: url('/assets/ui/background.jpg') center bottom / cover;
}
.logo {
  display: flex; flex-direction: column; align-items: center; gap: var(--s-1);
  font-size: var(--t-hero); letter-spacing: 0.04em; text-shadow: 0 3px 10px rgb(0 0 0 / 0.45);
}
.logo img { width: clamp(96px, 26vmin, 180px); filter: drop-shadow(0 6px 12px rgb(0 0 0 / 0.35)); }

/* Landscape: the original artwork already carries the WARMUX title. */
@media (orientation: landscape) {
  .main { background-image: url('/assets/ui/background_main.jpg'); background-position: center top; justify-content: flex-end; }
  .logo { visibility: hidden; position: absolute; }
}

nav {
  display: grid; grid-template-columns: repeat(2, 1fr); gap: var(--s-2);
  width: min(100%, 26rem);
}
@media (orientation: landscape) {
  nav { grid-template-columns: repeat(5, 1fr); width: min(100%, 52rem); }
}
button {
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--s-1);
  min-height: calc(var(--hit) * 2); padding: var(--s-2);
  border: 1px solid var(--c-line); border-radius: var(--r-2);
  background: var(--c-surface); box-shadow: var(--shadow); backdrop-filter: blur(4px);
  font-weight: 700; cursor: pointer; touch-action: manipulation;
  transition: transform var(--dur-1) var(--ease), background var(--dur-1);
}
button:hover { background: var(--c-surface-2); }
button:active { transform: scale(0.96); }
button img { width: clamp(44px, 11vmin, 72px); aspect-ratio: 1; }
button.hero { grid-column: 1 / -1; flex-direction: row; gap: var(--s-3); background: var(--c-accent); color: var(--c-accent-ink); font-size: var(--t-title); }
@media (orientation: landscape) {
  button.hero { grid-column: auto; flex-direction: column; font-size: inherit; gap: var(--s-1); }
}
.version { align-self: flex-end; }
</style>
