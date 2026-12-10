<script setup lang="ts">
// A vote to kick a player out (engine/vote.ts), over the lobby or the match
// and never in its way: who, big thumbs with the live tally, the time left as
// a shrinking ring; then the verdict for a moment. Its target only watches.
// With a controller in a match, LT brings the focus here (B gives it back).
// On the host's page it also counts the votes.
import { computed, onBeforeUnmount, ref, watch, watchEffect } from 'vue'
import VoteIcon from './VoteIcon.vue'
import { command, game, me, players } from '../engine/session'
import { tick, vote, VOTE_MS } from '../engine/vote'
import { pad } from '../input/gamepad'
import { catalog } from '../store'
import { play } from '../sound'
import { t } from '../i18n'

const now = ref(Date.now())
const ticking = setInterval(() => {
  now.value = Date.now()
  const target = vote.current?.target
  const host = players.value.find((p) => p.master)?.id ?? -1
  const kind = tick(players.value.map((p) => p.id), host, me.value?.id ?? -1, now.value)
  if (kind && target !== undefined) command({ type: 'vote', kind, target })
}, 250)
onBeforeUnmount(() => clearInterval(ticking))

const shown = computed(() => vote.current ?? vote.result)
// Its target as last seen: one voted out leaves the lobby while its verdict shows.
const target = ref<NonNullable<typeof game.lobby>['players'][number]>()
watchEffect(() => {
  const p = game.lobby?.players.find((p) => p.id === shown.value?.target)
  if (p || target.value?.id !== shown.value?.target) target.value = p
})
const flag = computed(() => catalog.value?.teams.find((c) => c.id === target.value?.teams[0])?.flag)
const ballots = computed(() => Object.values(vote.current?.ballots ?? {}))
const mine = computed(() => vote.current?.ballots[me.value?.id ?? -1])
const voter = computed(() => !!vote.current && vote.current.target !== me.value?.id)
const left = computed(() => Math.max(0, (vote.current?.ends ?? 0) - now.value))
function cast(yes: boolean) {
  play(yes ? 'clic' : 'cancel')
  command({ type: 'vote', kind: yes ? 'yes' : 'no', target: vote.current!.target })
  vote.focused = false
}
watch(() => vote.current, (v) => v || (vote.focused = false))
</script>

<template>
  <section v-if="shown && target" class="vote wx-box" :class="{ result: !vote.current }" role="status" :data-pad-scope="vote.focused ? '' : undefined"
           :aria-label="t('Kick %s?', target.name)">
    <img v-if="flag" class="flag" :src="flag" alt="" />
    <template v-if="vote.current">
      <div class="who">
        <p class="title">{{ t('Kick %s?', target.name) }}</p>
        <p v-if="!voter" class="small">{{ t('They are voting on you!') }}</p>
      </div>
      <div class="thumbs">
        <button v-for="yes in [true, false]" :key="String(yes)" type="button" class="thumb" :class="yes ? 'up' : 'down'"
                :aria-pressed="mine === yes" :disabled="!voter" :aria-label="yes ? t('Yes') : t('No')" @click="cast(yes)">
          <VoteIcon :up="yes" />
          <b>{{ ballots.filter((b) => b === yes).length }}</b>
        </button>
      </div>
      <span class="ring" :style="{ '--left': left / VOTE_MS }"><b>{{ Math.ceil(left / 1000) }}</b></span>
      <span v-if="pad.inUse && voter && !vote.focused && game.phase === 'playing'" class="pad small">{{ 'LT' }}</span>
      <button v-if="vote.focused" type="button" class="later" data-pad-back :aria-label="t('Close')" @click="vote.focused = false">×</button>
    </template>
    <p v-else class="title verdict">{{ vote.result!.kicked ? t('%s kicked from game', target.name) : t('%s stays in the game', target.name) }}</p>
  </section>
</template>

<style scoped>
.vote {
  position: relative; display: flex; align-items: center; gap: var(--gap); pointer-events: auto; max-width: min(92vw, 34em);
  background: rgb(59 88 129 / 0.94); color: var(--c-text-light); text-shadow: var(--text-shadow);
  animation: pop var(--dur-2) var(--ease);
}
.flag { width: calc(40 * var(--px)); height: calc(40 * var(--px)); object-fit: contain; flex: none; }
.who { flex: 1; min-width: 0; }
.who p { margin: 0; }
.title { font-size: var(--f-medium); color: var(--c-title); }
.thumbs { display: flex; gap: var(--margin); }
.thumb {
  position: relative; display: grid; place-items: center; padding: 0; border: var(--border) solid transparent; border-radius: 50%;
  width: max(52px, calc(60 * var(--px))); aspect-ratio: 1; background: rgb(0 0 0 / 0.25);
  transition: scale var(--dur), border-color var(--dur), background var(--dur);
}
.thumb svg { width: 78%; filter: drop-shadow(0 2px 0 rgb(0 0 0 / 0.4)); }
.thumb b {
  position: absolute; right: -4px; bottom: -4px; min-width: 1.6em; padding: 0 0.3em; border-radius: 1em;
  background: var(--c-box); border: 1px solid var(--c-box-border); color: var(--c-text-light); font-size: var(--f-small); line-height: 1.5;
}
.thumb:hover:not(:disabled), .thumb:focus-visible { scale: 1.1; outline: none; border-color: var(--c-hover-frame); }
.thumb:active:not(:disabled) { scale: 0.92; }
.up[aria-pressed='true'] { background: rgb(90 200 60 / 0.45); border-color: rgb(140 240 90); }
.down[aria-pressed='true'] { background: rgb(220 60 40 / 0.45); border-color: rgb(255 120 90); }
.thumb:disabled { opacity: 0.85; cursor: default; }
/* The time left: a ring that empties, the seconds inside. */
.ring { position: relative; flex: none; display: grid; place-items: center; width: calc(34 * var(--px)); min-width: 28px; aspect-ratio: 1; font-size: var(--f-small); }
.ring::before {
  content: ''; position: absolute; inset: 0; border-radius: 50%;
  background: conic-gradient(var(--c-annulus) calc(var(--left) * 360deg), rgb(0 0 0 / 0.35) 0);
  mask: radial-gradient(closest-side, transparent 64%, #000 66%);
}
.pad, .later { position: absolute; top: -0.7em; right: -0.5em; padding: 0 0.4em; border-radius: 0.5em; background: var(--c-box); border: 1px solid var(--c-box-border); }
.later { min-width: var(--hit); min-height: var(--hit); top: -1em; font-weight: var(--bold); color: var(--c-text-light); }
.verdict { margin: 0; }
.result { animation: pop var(--dur-2) var(--ease); }
@keyframes pop { from { scale: 0.6; opacity: 0; } 70% { scale: 1.06; } }
@media (prefers-reduced-motion: reduce) { .vote, .result { animation: none; } }
</style>
