<script setup lang="ts">
// In-game touch controls, shown while the player uses touch: a pad (walk, aim,
// precise mode) under the left thumb, fire and jumps under the right one, the
// weapon above them, and a top bar (more, center camera, next character).
// They press the engine's actions directly (wx_command key), whatever keys
// they are bound to. The battlefield itself takes the gestures the engine
// knows: tap (target, select), drag (camera), touch and hold (weapons menu),
// double-tap (drop a bonus box). Coach marks teach all of it (coach.ts).
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import CoachMark from './CoachMark.vue'
import { did, gameEnded, input, offerWalkthrough, startWalkthrough, watchHesitation, type Deed } from './coach'
import { command, game } from '../engine/session'
import { art, catalog, network, settings } from '../store'
import { t } from '../i18n'

// Touch until a mouse or pen is used (hybrid devices), from the first touch on.
const touch = ref(matchMedia('(pointer: coarse)').matches)
const onPointer = (e: PointerEvent) => {
  touch.value = e.pointerType === 'touch'
  input()
}

const mine = computed(() => game.phase === 'playing' && !!game.turn?.mine)
// The pad and the fire buttons sit beside the engine's bottom bar (centered),
// or above it when the screen is too narrow for that.
const CLUSTER_WIDTH = 180 // px, with its margin
const size = ref([innerWidth, innerHeight])
const onResize = () => (size.value = [innerWidth, innerHeight])
const lift = computed(() => {
  const [barWidth, barHeight] = game.turn?.bar ?? [0, 0]
  const [w, h] = size.value
  return (w * (1 - barWidth)) / 2 < CLUSTER_WIDTH ? barHeight * h : 0
})
const fine = ref(false) // precise mode: the "slowly" walk and aim actions
const sheet = ref(false) // the "more" sheet

// Hold buttons: an action pressed per finger, released when it lifts.
interface Key { action: string; label: string; coach: string; tile: number; deed?: Deed; slow?: boolean }
// Their pictures are the buttons of the original touch bar
// (interface/not_skin/background_control_interface.png): x of each 56px tile.
const PAD: (Key & { area: string })[] = [
  { area: 'up', action: 'up', label: 'Up', coach: 'aim', tile: 433, deed: 'aim', slow: true },
  { area: 'left', action: 'move_left', label: 'Move left', coach: 'move', tile: 3, deed: 'move', slow: true },
  { area: 'right', action: 'move_right', label: 'Move right', coach: 'move', tile: 60, deed: 'move', slow: true },
  { area: 'down', action: 'down', label: 'Down', coach: 'aim', tile: 490, deed: 'aim', slow: true },
]
const ACTIONS: (Key & { cls: string })[] = [
  { cls: 'fire', action: 'shoot', label: 'Shoot', coach: 'fire', tile: 546, deed: 'fire' },
  { cls: 'jump', action: 'jump', label: 'Jump', coach: 'jump', tile: 120 },
  { cls: 'high', action: 'high_jump', label: 'High jump', coach: 'jump', tile: 120 },
  { cls: 'back', action: 'back_jump', label: 'Back jump', coach: 'jump', tile: 120 },
]
const held = reactive(new Map<number, string>()) // pointerId → action
const isHeld = (k: Key) => [...held.values()].some((a) => a.startsWith(k.action))
const key = (action: string, pressed: boolean) => command({ type: 'key', action, pressed })
function press(e: PointerEvent, k: Key) {
  (e.currentTarget as Element).setPointerCapture(e.pointerId)
  const action = k.slow && fine.value ? `${k.action}_slowly` : k.action
  held.set(e.pointerId, action)
  key(action, true)
  navigator.vibrate?.(8)
  if (k.deed) did(k.deed)
}
function release(e: PointerEvent) {
  const action = held.get(e.pointerId)
  if (action) key(action, false)
  held.delete(e.pointerId)
}
function releaseAll() {
  held.forEach((action) => key(action, false))
  held.clear()
}
watch(mine, (m) => m || releaseAll())

const tap = (action: string) => { key(action, true); key(action, false) }
function weaponsMenu() { command({ type: 'weapons-menu' }); did('weapon') }
const weaponIcon = computed(() => game.turn && catalog.value?.weaponIcons[game.turn.weapon])

// The "more" sheet: rare actions. Volume is the Options menu's (settings).
const volume = (delta: number) => {
  for (const k of ['music', 'effects'] as const) settings[k] = Math.max(0, Math.min(100, settings[k] + delta))
}
const chat = ref('')
function sendChat() {
  if (chat.value.trim()) command({ type: 'chat', text: chat.value.trim() })
  chat.value = ''
}

// Battlefield gestures, seen (not handled: the engine does) to note what the player did.
let down: { x: number; y: number; timer: number } | null = null
const onFieldDown = (e: PointerEvent) => {
  sheet.value = false
  if (e.pointerType === 'touch') down = { x: e.clientX, y: e.clientY, timer: setTimeout(() => did('weapon'), 600) }
}
const onFieldMove = (e: PointerEvent) => {
  if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 20) { clearTimeout(down.timer); did('pan'); down = null }
}
const onFieldUp = () => { if (down) clearTimeout(down.timer); down = null }
const canvas = () => document.getElementById('canvas')!

let played = false // touch was used in this game (first touch games get hints)
watch(() => touch.value && mine.value, (on) => { if (on) { played = true; offerWalkthrough() } }, { immediate: true })
const stopHints = watchHesitation(() => touch.value && mine.value && !sheet.value)

onMounted(() => {
  addEventListener('pointerdown', onPointer, { capture: true, passive: true })
  addEventListener('resize', onResize)
  addEventListener('keydown', input, { capture: true, passive: true })
  canvas().addEventListener('pointerdown', onFieldDown, { passive: true })
  canvas().addEventListener('pointermove', onFieldMove, { passive: true })
  addEventListener('pointerup', onFieldUp, { passive: true })
})
onBeforeUnmount(() => {
  releaseAll()
  stopHints()
  if (played) gameEnded()
  removeEventListener('pointerdown', onPointer, { capture: true })
  removeEventListener('resize', onResize)
  removeEventListener('keydown', input, { capture: true })
  canvas().removeEventListener('pointerdown', onFieldDown)
  canvas().removeEventListener('pointermove', onFieldMove)
  removeEventListener('pointerup', onFieldUp)
})
</script>

<template>
  <div
    v-if="touch && game.phase === 'playing'" class="touch" @contextmenu.prevent
    :style="{ '--art': `url(${art('interface/not_skin/background_control_interface.png')})`, '--lift': `${lift}px` }"
  >
    <nav class="top" data-coach="top">
      <button type="button" class="ctl small" :aria-label="t('More')" :aria-expanded="sheet" @pointerdown.prevent @click="sheet = !sheet"><b>⋯</b></button>
      <button type="button" class="ctl small" :aria-label="t('Center on active character')" @pointerdown.prevent @click="tap('center')"><b>⌖</b></button>
      <button v-if="mine" type="button" class="ctl small" :aria-label="t('Next character')" @pointerdown.prevent @click="tap('next_character')">
        <img :src="art('menu/player_local_human.png')" alt="" />
      </button>
    </nav>

    <div class="pad" :class="{ off: !mine }">
      <button
        v-for="k in PAD" :key="k.action" type="button" class="ctl" :class="{ on: isHeld(k) }" :style="{ gridArea: k.area }" :data-coach="k.coach"
        :aria-label="t(k.label)" @pointerdown.prevent="press($event, k)" @pointerup="release" @pointercancel="release"
      ><i class="tile" :style="{ '--x': k.tile }" /></button>
      <button
        type="button" class="ctl fine" :class="{ on: fine }" data-coach="fine" :aria-pressed="fine" :aria-label="t('Precise')"
        @pointerdown.prevent @click="fine = !fine"
      ><b>{{ t('Fine') }}</b></button>
    </div>

    <!-- Out of the way of the engine's weapons menu while it is open. -->
    <div class="actions" :class="{ off: !mine || game.turn?.menu }">
      <button
        v-for="k in ACTIONS" :key="k.action" type="button" class="ctl" :class="[k.cls, { on: isHeld(k) }]" :data-coach="k.coach"
        :aria-label="t(k.label)" @pointerdown.prevent="press($event, k)" @pointerup="release" @pointercancel="release"
      ><i class="tile" :style="{ '--x': k.tile }" /></button>
      <div class="weapon" data-coach="weapon">
        <button type="button" class="ctl small" :aria-label="t('Decrease explosion delay')" @pointerdown.prevent @click="command({ type: 'wheel', up: false })"><b>−</b></button>
        <button type="button" class="ctl" :aria-label="t('Weapons')" @pointerdown.prevent @click="weaponsMenu">
          <img v-if="weaponIcon" :src="art(weaponIcon)" alt="" />
        </button>
        <button type="button" class="ctl small" :aria-label="t('Increase explosion delay')" @pointerdown.prevent @click="command({ type: 'wheel', up: true })"><b>+</b></button>
      </div>
    </div>

    <!-- Last: over the controls. -->
    <div v-if="sheet" class="sheet wx-box" role="dialog" :aria-label="t('More')">
      <div class="row">
        <button type="button" class="item" @click="tap('minimap_from_game')"><img :src="art('menu/ico_maps.png')" alt="" />{{ t('Minimap') }}</button>
        <button type="button" class="step" :aria-label="t('Decrease minimap size')" @click="tap('decrease_minimap')">−</button>
        <button type="button" class="step" :aria-label="t('Increase minimap size')" @click="tap('increase_minimap')">+</button>
      </div>
      <div class="row">
        <span class="item"><img :src="art('menu/music_enable.png')" alt="" />{{ settings.music }}%</span>
        <button type="button" class="step" :aria-label="t('Decrease sound volume')" @click="volume(-10)">−</button>
        <button type="button" class="step" :aria-label="t('Increase sound volume')" @click="volume(10)">+</button>
      </div>
      <button type="button" class="item" @click="tap('toggle_interface')"><img :src="art('menu/resolution.png')" alt="" />{{ t('Toggle interface') }}</button>
      <button type="button" class="item" @click="sheet = false; startWalkthrough()"><img :src="art('interface/whitetheme/cursors/hand-cursor.png')" alt="" />{{ t('Touch controls') }}</button>
      <button type="button" class="item" @click="sheet = false; tap('help')"><img :src="art('menu/i_help.png')" alt="" />{{ t('Help') }}</button>
      <form v-if="network" class="row" @submit.prevent="sendChat">
        <input v-model="chat" class="wx-input" :placeholder="t('Chat')" enterkeyhint="send" />
        <button type="submit" class="step" :aria-label="t('Send')"><img :src="art('menu/send_txt.png')" alt="" /></button>
      </form>
    </div>

    <CoachMark />
  </div>
</template>

<style scoped>
.touch {
  --b: 52px; --fire: 76px; --gap-t: 10px; --edge: 12px;
  user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
}
.touch > * { position: fixed; z-index: var(--z-touch); }

/* A round button on the translucent white of the original bar. */
.ctl {
  display: grid; place-items: center; width: var(--b); height: var(--b); padding: 0; overflow: hidden; isolation: isolate;
  border: 1px solid rgb(124 124 124); border-radius: 50%; touch-action: none;
  background: rgb(255 255 255 / 0.6); box-shadow: 0 2px 6px rgb(0 0 0 / 0.35);
  color: var(--c-text); font-weight: var(--bold); transition: scale var(--dur), background-color var(--dur);
}
.ctl:active, .ctl.on { background-color: rgb(255 192 0 / 0.85); scale: 0.94; }
.ctl.small { --b: max(var(--hit), 44px); }
.ctl b { font-size: calc(var(--b) * 0.45); line-height: 1; }
.ctl img { width: 70%; height: 70%; object-fit: contain; }
/* A tile of the original bar (its middle 56px square), its white multiplied away. */
.tile {
  --t: calc(var(--b) * 0.8);
  width: var(--t); height: var(--t); mix-blend-mode: multiply; pointer-events: none;
  background: var(--art) calc(var(--x) * var(--t) / -56) calc(var(--t) * -11.5 / 56) / calc(var(--t) * 615 / 56) auto no-repeat;
}

.top { top: calc(var(--safe-t) + 8px); left: calc(var(--safe-l) + 8px + max(36px, var(--hit)) + 8px); display: flex; gap: 8px; }

.pad {
  left: calc(var(--safe-l) + var(--edge)); bottom: calc(var(--safe-b) + var(--edge) + var(--lift));
  display: grid; grid-template: '. up .' var(--b) 'left fine right' var(--b) '. down .' var(--b) / var(--b) var(--b) var(--b); gap: 2px;
}
.fine { grid-area: fine; --b: 46px; place-self: center; }
.fine b { font-size: 12px; }

/* Fire in the corner, the jumps on an arc around it, the weapon above. */
.actions { right: calc(var(--safe-r) + var(--edge)); bottom: calc(var(--safe-b) + var(--edge) + var(--lift)); width: 150px; height: calc(var(--fire) + 2 * var(--b) + 3 * var(--gap-t) + 10px); }
.actions > .ctl { position: absolute; --r: calc(var(--fire) / 2 + var(--gap-t) + var(--b) / 2); }
.fire { --b: var(--fire); right: 0; bottom: 0; }
.jump { right: calc(var(--fire) / 2 + var(--r) - var(--b) / 2); bottom: calc((var(--fire) - var(--b)) / 2); }
.high { right: calc(var(--fire) / 2 + var(--r) * 0.7071 - var(--b) / 2); bottom: calc(var(--fire) / 2 + var(--r) * 0.7071 - var(--b) / 2); }
.high .tile { rotate: -65deg; }
.back { right: calc((var(--fire) - var(--b)) / 2); bottom: calc(var(--fire) / 2 + var(--r) - var(--b) / 2); }
.back .tile { scale: -1 1; }
.weapon { position: absolute; right: 0; top: 0; display: flex; align-items: center; gap: 4px; }

.off { opacity: 0; pointer-events: none; transition: opacity var(--dur); }
.pad, .actions { transition: opacity var(--dur), bottom var(--dur); }

.sheet {
  top: calc(var(--safe-t) + 16px + max(36px, var(--hit))); left: calc(var(--safe-l) + 8px);
  display: grid; gap: 4px; min-width: 14rem; max-height: calc(100% - 80px); overflow: auto;
}
.sheet .row { display: flex; gap: 4px; align-items: center; }
.sheet .item {
  flex: 1; display: flex; align-items: center; gap: var(--gap); min-height: var(--hit); padding: 0 var(--margin);
  border: 0; background: none; text-align: left; font-weight: var(--bold);
}
.sheet .item img { width: 32px; height: 32px; object-fit: contain; }
.sheet button.item:active { background: var(--c-list-hover); }
.sheet .step { width: var(--hit); height: var(--hit); border: 1px solid var(--c-box-border); background: var(--c-box); font-weight: var(--bold); font-size: 1.3em; }
.sheet .step img { margin: auto; }
</style>
