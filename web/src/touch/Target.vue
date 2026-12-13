<script setup lang="ts">
// A weapon that takes a target on the map (launch.ts Flow.target), by touch:
// a tap on the battlefield places a reticle there (the engine doesn't take
// the tap: it would fire at once), which stays on that spot of the world;
// a drag still looks around. The launch button calls it in (Sling.vue,
// target.ts); the planes' direction and the girder's turn are beside the
// walking stick (TouchControls.vue).
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { pick } from './target'
import { command, game } from '../engine/session'
import { lastFrame, onFrame, toPage, toWorld } from '../hud/frame'

watch(() => [game.turn?.weapon, game.turn?.mine], () => { pick.at = null; pick.facing = game.turn?.facing ?? 1 }, { immediate: true })

// A tap: a press on the battlefield that doesn't move, however long (a slow
// frame stretches a tap; the engine would take a long one as its click).
let down: { id: number; x: number; y: number } | null = null
const onDown = (e: PointerEvent) => { down = (e.target as Element).id === 'canvas' && e.isPrimary ? { id: e.pointerId, x: e.clientX, y: e.clientY } : null }
function onUp(e: PointerEvent) {
  const d = down
  down = null
  if (!d || d.id !== e.pointerId || !lastFrame || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 12) return
  command({ type: 'cancel-press' }) // its release is no click for the engine
  pick.at = toWorld(lastFrame, e.clientX, e.clientY)
  navigator.vibrate?.(10)
}

const reticle = ref<HTMLElement>()
const offFrame = onFrame((d) => {
  const el = reticle.value
  if (!el || !pick.at) return
  const [x, y] = toPage(d, pick.at[0], pick.at[1])
  el.style.transform = `translate(${x}px, ${y}px)`
})
onMounted(() => {
  addEventListener('pointerdown', onDown, { capture: true, passive: true })
  addEventListener('pointerup', onUp, { capture: true, passive: true })
})
onBeforeUnmount(() => {
  offFrame()
  pick.at = null
  removeEventListener('pointerdown', onDown, { capture: true })
  removeEventListener('pointerup', onUp, { capture: true })
})
const place = computed(() => pick.at && lastFrame ? toPage(lastFrame, pick.at[0], pick.at[1]) : null)
</script>

<template>
  <!-- The reticle: the call-in picture's target, from above. -->
  <svg
    v-if="place" ref="reticle" class="reticle" viewBox="-32 -32 64 64" aria-hidden="true"
    :style="{ transform: `translate(${place[0]}px, ${place[1]}px)` }"
  >
    <circle r="27" class="ring" /><circle r="17" class="inner" /><circle r="4.5" class="dot" />
    <path d="M0-31v12M0 19v12M-31 0h12M19 0h12" class="hair" />
  </svg>
</template>

<style scoped>
/* Over the world, under the controls; the call-in picture's reds. */
.reticle {
  position: fixed; left: -32px; top: -32px; width: 64px; height: 64px; z-index: var(--z-touch); pointer-events: none;
  filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.5)); animation: land 300ms cubic-bezier(0.3, 1.4, 0.5, 1);
}
.ring { fill: rgb(255 255 255 / 0.55); stroke: #8e0b0b; stroke-width: 2.6; }
.inner { fill: none; stroke: #e02020; stroke-width: 4; }
.dot { fill: #e02020; }
.hair { stroke: #8e0b0b; stroke-width: 3; stroke-linecap: round; }
@keyframes land { from { scale: 1.8; opacity: 0; } }
</style>
