<script setup lang="ts">
// Who is away from the network game (engine/src/network/away.h): a player
// whose page is hidden or paused, or whose link went silent. While the match
// waits for them (nobody's clock runs), how long so far, or how long it still
// waits if the room gives up; then that the AI plays for them (as for one who
// left, its teams kept), or that the match plays on without them. Their team's
// flag dozes. A worded thumb starts a vote to kick them out (a bare thumb read
// as a verdict on the AI standing in). A host gone silent is
// waited for anyway (web_socket.js): Quit leaves. And when no one did
// anything in the room for a while (server/protocol.js, "Activity"): for how
// long, and when a public room may be taken over or deleted; any input (or
// "I'm here") keeps it.
import { computed, onBeforeUnmount, ref } from 'vue'
import VoteIcon from './VoteIcon.vue'
import { active, command, game, me } from '../engine/session'
import { vote } from '../engine/vote'
import { art, catalog } from '../store'
import { play } from '../sound'
import { t } from '../i18n'

defineEmits<{ quit: [] }>()

const now = ref(Date.now())
const ticking = setInterval(() => (now.value = Date.now()), 500)
onBeforeUnmount(() => clearInterval(ticking))

const clock = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }
const players = computed(() => {
  const a = game.away
  if (!a || game.phase === 'lobby') return []
  return a.players.filter((p) => p.id !== me.value?.id).map((p) => {
    const away = now.value - a.at + p.for
    const waited = a.wait && !p.out && !p.ai && !p.left && (!a.timeout || away < a.timeout)
    return {
      ...p, flag: catalog.value?.teams.find((c) => c.id === p.team)?.flag,
      text: p.ai ? t('%s is away: the AI plays for them', p.name) : !waited ? t('%s is away: playing on without them', p.name)
        : a.timeout ? t('%s is away: waiting %s more', p.name, clock(a.timeout - away)) : t('%s is away: waiting... %s', p.name, clock(away)),
    }
  })
})
const minutes = (ms: number) => Math.max(0, Math.round(ms / 60_000))
const idle = computed(() => {
  const i = game.roomIdle
  if (!i) return ''
  const since = t('No one has played in this room for %s min.', minutes(now.value - i.lastActive))
  return i.abandonAt && i.abandonAt > now.value ? `${since} ${t('In %s min, anyone may take it over or delete it.', minutes(i.abandonAt - now.value))}`
    : i.abandonAt ? `${since} ${t('Anyone may take it over or delete it now.')}` : since
})
function kick(id: number) { play('clic'); command({ type: 'vote', kind: 'start', target: id }) }
</script>

<template>
  <div v-if="game.hostAway" class="away host-away wx-box wx-panel" role="alert">
    <img :src="art('menu/warning.png')" alt="" />
    <p>{{ t('%s lost connection: waiting for them to come back...', game.hostAway) }}</p>
    <button type="button" class="quit bold" @click="$emit('quit')">{{ t('Quit') }}</button>
  </div>
  <div v-if="idle" class="away idle wx-box wx-panel" role="alert">
    <img :src="art('menu/warning.png')" alt="" />
    <p>{{ idle }}</p>
    <button type="button" class="quit bold" @click="play('clic'); active()">{{ t("I'm here") }}</button>
  </div>
  <div v-for="p in players" :key="p.id" class="away wx-box wx-panel" role="status">
    <span class="dozing"><img :src="p.flag ?? art('menu/warning.png')" alt="" /></span>
    <p>{{ p.text }}</p>
    <button type="button" class="kick" :disabled="!!vote.current" :title="t('Vote to kick %s', p.name)" @click="kick(p.id)"><VoteIcon /><span>{{ t('Kick %s?', p.name) }}</span></button>
  </div>
</template>

<style scoped>
.away {
  display: flex; align-items: center; gap: var(--gap); max-width: min(92vw, 36em); pointer-events: auto;
  font-size: var(--f-medium); font-weight: var(--bold); animation: drop-in var(--dur-2) var(--ease);
}
.away p { margin: 0; flex: 1; font-variant-numeric: tabular-nums; }
.away > img { width: calc(32 * var(--px)); }
.host-away, .idle { flex-wrap: wrap; justify-content: center; }
.quit {
  min-height: var(--hit); padding: 2px var(--gap);
  border: 1px solid var(--c-text-light); background: none; color: var(--c-text-light);
}
.quit:hover, .quit:focus-visible { border-color: var(--c-danger); background: var(--c-danger); outline: none; } /* (it leaves: red) */
/* The team's flag dozes: it sways, and Zs rise from it. */
.dozing { position: relative; flex: none; width: calc(36 * var(--px)); height: calc(36 * var(--px)); }
.dozing img { width: 100%; height: 100%; object-fit: contain; animation: sway 3s ease-in-out infinite; transform-origin: 50% 90%; }
.dozing::before, .dozing::after {
  content: 'z'; position: absolute; right: -0.3em; top: -0.2em; font-size: var(--f-small); color: var(--c-title);
  animation: snore 2.4s ease-out infinite; opacity: 0;
}
.dozing::after { content: 'Z'; animation-delay: 1.2s; }
.kick {
  flex: none; display: flex; align-items: center; gap: calc(var(--gap) / 2); min-height: var(--hit); padding: 0 var(--gap) 0 0;
  border: 1px solid var(--c-text-light); background: none; color: inherit; font: inherit; text-shadow: inherit;
}
.kick svg { width: calc(30 * var(--px)); }
.kick:hover:not(:disabled), .kick:focus-visible { scale: 1.12; outline: none; }
.kick:disabled { opacity: 0.35; }
@keyframes sway { 50% { rotate: -8deg; } }
@keyframes snore { 0% { opacity: 0; translate: 0 0; } 30% { opacity: 1; } 100% { opacity: 0; translate: 0.6em -1.2em; } }
@keyframes drop-in { from { opacity: 0; translate: 0 -1em; } }
@media (prefers-reduced-motion: reduce) { .dozing img, .dozing::before, .dozing::after, .away { animation: none; } }
</style>
