<script setup lang="ts">
// The players of a network match, from a button under the pause button: the
// game goes on meanwhile. A worded thumb starts a vote to kick one out
// (VotePrompt; a bare thumb read as a verdict on the AI playing for them).
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import VoteIcon from './VoteIcon.vue'
import { command, me, players } from '../engine/session'
import { vote } from '../engine/vote'
import { catalog } from '../store'
import { play } from '../sound'
import { t } from '../i18n'

const open = ref(false)
// Where it ends (--players-bottom), for what goes under it (GameView's notices, in portrait).
const panel = ref<HTMLElement>()
const root = document.documentElement.style
const measure = new ResizeObserver(() => root.setProperty('--players-bottom', `${panel.value?.getBoundingClientRect().bottom ?? 0}px`))
watch(panel, (el, old) => {
  if (old) measure.unobserve(old)
  if (el) measure.observe(el)
  else root.removeProperty('--players-bottom')
})
onBeforeUnmount(() => { measure.disconnect(); root.removeProperty('--players-bottom') })
const others = computed(() => players.value.filter((p) => p.id !== me.value?.id))
const flag = (team?: string) => catalog.value?.teams.find((c) => c.id === team)?.flag ?? ''
function kick(id: number) {
  play('clic')
  command({ type: 'vote', kind: 'start', target: id })
  open.value = false
}
</script>

<template>
  <button type="button" class="players-btn" data-label-avoid :aria-expanded="open" @click="play('clic'); open = !open">{{ t('Players') }}</button>
  <div v-if="open" ref="panel" class="players wx-box wx-panel" data-label-avoid role="dialog" :aria-label="t('Players')" @keydown.esc.stop.prevent="open = false">
    <p class="title">{{ t('Players') }}</p>
    <ul>
      <li v-for="p in others" :key="p.id">
        <img v-for="id in p.teams" :key="id" :src="flag(id)" alt="" />
        <span class="bold">{{ p.name }}</span>
        <button type="button" class="kick" :disabled="!!vote.current" :title="t('Vote to kick %s', p.name)" @click="kick(p.id)"><VoteIcon /><span>{{ t('Kick %s?', p.name) }}</span></button>
      </li>
    </ul>
    <button type="button" class="close" data-pad-back :aria-label="t('Close')" @click="open = false">×</button>
  </div>
</template>

<style scoped>
.players-btn {
  position: fixed; z-index: var(--z-touch); top: calc(var(--safe-t) + 16px + max(36px, var(--hit))); left: calc(var(--safe-l) + 8px);
  min-height: max(36px, var(--hit)); padding: 0 var(--gap); border: var(--border) solid var(--c-box-border); border-radius: var(--radius-s); background: var(--c-box);
  color: var(--c-text); font: inherit; font-weight: var(--bold);
}
.players {
  position: fixed; z-index: calc(var(--z-overlay) + 2); top: calc(var(--safe-t) + 24px + 2 * max(36px, var(--hit))); left: calc(var(--safe-l) + 8px);
  min-width: 14rem; max-width: min(90vw, 24rem); max-height: calc(100% - 100px); overflow: auto; display: grid; gap: var(--margin);
}
.title { margin: 0; font-size: var(--f-medium); color: var(--c-title); }
ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
li { display: flex; align-items: center; gap: var(--margin); }
li img { width: calc(22 * var(--px)); height: calc(22 * var(--px)); object-fit: contain; }
li .bold { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kick {
  flex: none; display: flex; align-items: center; gap: calc(var(--gap) / 2); min-height: var(--hit); padding: 0 var(--gap) 0 0;
  border: 1px solid var(--c-text-light); background: none; color: inherit; font: inherit;
}
.kick svg { width: calc(30 * var(--px)); }
.kick:hover:not(:disabled), .kick:focus-visible { scale: 1.12; outline: none; }
.kick:disabled { opacity: 0.35; }
.close { position: absolute; top: 0; right: 0; min-width: var(--hit); min-height: var(--hit); border: 0; background: none; font-weight: var(--bold); color: var(--c-text-light); }
</style>
