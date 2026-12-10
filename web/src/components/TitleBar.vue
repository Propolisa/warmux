<script setup lang="ts">
// The installed app's title bar (Window Controls Overlay only; see
// titlebar.ts): logo, name, current screen, and Pause while playing.
// The strip is draggable; its buttons are not.
import { computed, watchEffect } from 'vue'
import { bindTitlebarCss, titlebar } from '../titlebar'
import { art, view, type View } from '../store'
import { command, game } from '../engine/session'
import { t } from '../i18n'

watchEffect(() => bindTitlebarCss(titlebar, document.documentElement.style))
const subtitle = computed(() => (view.value === 'game' ? (game.phase === 'paused' ? t('Pause') : '') : ({
  main: '', local: t('Play'), online: t('Network Game'), replay: t('Replay'), options: t('Options'), help: t('Help'), credits: t('Credits'), game: '',
} satisfies Record<View, string>)[view.value]))
</script>

<template>
  <Teleport to="body">
    <header v-if="titlebar.visible" class="titlebar">
      <div class="area">
        <img :src="art('icon/warmux_128x128.png')" alt="" />
        <span class="name">Warmux</span>
        <span v-if="subtitle" class="sub">{{ subtitle }}</span>
        <button v-if="view === 'game' && game.phase === 'playing'" type="button" @click="command({ type: 'pause' })">{{ t('Pause') }}</button>
      </div>
    </header>
  </Teleport>
</template>

<style scoped>
.titlebar {
  position: fixed; top: 0; left: 0; right: 0; height: var(--titlebar-h); z-index: var(--z-overlay);
  background: var(--c-box-border); color: var(--c-text-light); -webkit-app-region: drag; app-region: drag;
  font-size: 13px; user-select: none;
}
.area {
  position: absolute; left: var(--titlebar-x); width: var(--titlebar-w); top: 0; bottom: 0;
  display: flex; align-items: center; gap: 8px; padding: 0 10px;
}
img { width: 20px; height: 20px; }
.name { font-weight: var(--bold); text-shadow: var(--text-shadow); }
.sub::before { content: '·'; margin-right: 8px; opacity: 0.7; }
button {
  margin-left: auto; -webkit-app-region: no-drag; app-region: no-drag;
  height: 24px; padding: 0 10px; border: 1px solid rgb(255 255 255 / 0.5); background: rgb(255 255 255 / 0.15); color: inherit;
}
button:hover { background: rgb(255 255 255 / 0.3); }
</style>
