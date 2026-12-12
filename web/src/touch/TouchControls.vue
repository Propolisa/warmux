<script setup lang="ts">
// In-game touch controls, shown while the player uses touch: a joystick under
// the left thumb (sideways walks, the further the faster), the aim stick, a
// slingshot that aims and fires (Sling.vue: mid-screen above the sticks in
// portrait, beside the weapon in landscape), the weapon (its menu) under the
// right thumb with the jumps around it, and a top bar (more, center camera,
// next character). They press the engine's actions directly (wx_command key,
// aim, shoot-at), whatever keys they are bound to. The battlefield itself
// takes the gestures the engine knows: tap (target, select), drag (camera),
// touch and hold (weapons menu), double-tap (drop a bonus box). Coach marks
// teach all of it (coach.ts).
// A controller in use hides them (input/gamepad.ts), but not the "more" sheet.
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch, watchEffect } from 'vue'
import CoachMark from './CoachMark.vue'
import Joystick from './Joystick.vue'
import Sling from './Sling.vue'
import { BOX, DEFAULT_JUMPS, jumpArcs, type Arc } from './jumps'
import { did, gameEnded, input, offerWalkthrough, startWalkthrough, watchHesitation } from './coach'
import { Axis, split } from '../input/axis'
import { moreSheet as sheet, pad } from '../input/gamepad'
import { command, game } from '../engine/session'
import { hud } from '../hud/hud'
import { art, catalog, network, settings } from '../store'
import { t } from '../i18n'

// Touch until a mouse or pen is used (hybrid devices), from the first touch on.
const touch = ref(matchMedia('(pointer: coarse)').matches)
const onPointer = (e: PointerEvent) => {
  touch.value = e.pointerType === 'touch'
  input()
}
const shown = computed(() => touch.value && !pad.inUse)

const mine = computed(() => game.phase === 'playing' && !!game.turn?.mine)
// The sticks and the weapon's cluster sit beside the HUD (hud.rect), or above
// it when it reaches under them: `lift` is the one place that keeps them off it.
// All in CSS pixels, whatever the engine's resolution.
const ZONE = 160 // px, the walking stick's zone
const SLING = 176 // px, the aim stick's
const CLUSTER = 150 // px, the weapon and the jumps
const EDGE = 12
const size = ref([innerWidth, innerHeight])
const onResize = () => (size.value = [innerWidth, innerHeight])
/** In landscape, the aim stick beside the weapon's cluster; else mid-screen above the sticks. */
const landscape = computed(() => size.value[0] > size.value[1])
const lift = computed(() => {
  const { left, top, width, height } = hud.rect
  const [w, h] = size.value
  const right = EDGE + (landscape.value ? SLING + CLUSTER : Math.max(ZONE, CLUSTER))
  return height && (left < EDGE + ZONE || left + width > w - right) ? Math.max(0, h - top) : 0
})
/** The weapons menu takes the screen's middle: the thumbs' controls step aside. */
const aside = computed(() => !mine.value || hud.menu.open)
// The minimap (hud/Minimap.vue) keeps above the cluster, its − and + row, and the aim stick.
const ACTIONS_HEIGHT = 76 + 2 * 52 + 3 * 10 + 10 // .actions' height
watchEffect(() => {
  hud.controlsTop = shown.value && !aside.value && game.phase === 'playing'
    ? size.value[1] - EDGE - lift.value - Math.max(ACTIONS_HEIGHT, landscape.value ? SLING : ZONE + SLING) : Infinity
})
onBeforeUnmount(() => { hud.controlsTop = Infinity })

// Walking, proportional (input/axis.ts). The aim stick aims; up and down stay
// on this one for the weapons that steer with them instead (jet pack, ninja
// rope, a flying penguin...: turn.aim null).
const key = (action: string, pressed: boolean) => command({ type: 'key', action, pressed })
const walk = new Axis(['move_left', 'move_right'], { slow: true }, key)
const steer = new Axis(['down', 'up'], { slow: true, min: 0.04 }, key)
function stick(x: number, y: number) {
  const [walkBy, steerBy] = game.turn?.aim ? [x, 0] : split([x, y])
  walk.set(walkBy)
  steer.set(-steerBy) // up is up
  if (walkBy) did('move')
}

// The jumps: hold buttons, an action pressed per finger, released when it
// lifts; showing their flight (jumps.ts), turned the way the active character faces.
interface Key { action: string; label: string }
const arcs = computed(() => jumpArcs(game.turn?.jumps ?? DEFAULT_JUMPS))
const facingLeft = computed(() => game.turn?.facing === -1)
const jumps = computed((): (Key & { cls: string; arc: Arc })[] => [
  { cls: 'jump', action: 'jump', label: t('Jump'), arc: arcs.value.jump },
  { cls: 'high', action: 'high_jump', label: t('High jump'), arc: arcs.value.high_jump },
  { cls: 'back', action: 'back_jump', label: t('Back jump'), arc: arcs.value.back_jump },
])
const held = reactive(new Map<number, string>()) // pointerId → action
const isHeld = (k: Key) => [...held.values()].includes(k.action)
function press(e: PointerEvent, k: Key) {
  (e.currentTarget as Element).setPointerCapture(e.pointerId)
  held.set(e.pointerId, k.action)
  key(k.action, true)
  navigator.vibrate?.(8)
}
function release(e: PointerEvent) {
  const action = held.get(e.pointerId)
  if (action) key(action, false)
  held.delete(e.pointerId)
}
function releaseAll() {
  held.forEach((action) => key(action, false))
  held.clear()
  walk.stop()
  steer.stop()
}
watch(() => mine.value && shown.value, (on) => on || releaseAll())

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

// Walkthrough and hints, for touch or the controller (coach.pad).
const coached = computed(() => shown.value || pad.inUse)
let played = false // touch or a controller was used in this game (first games get hints)
watch(() => coached.value && mine.value, (on) => { if (on) { played = true; offerWalkthrough() } }, { immediate: true })
const stopHints = watchHesitation(() => coached.value && mine.value && !sheet.value)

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
  sheet.value = false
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
    v-if="game.phase === 'playing'" class="touch" :class="{ landscape }" @contextmenu.prevent
    :style="{ '--art': `url(${art('interface/not_skin/background_control_interface.png')})`, '--lift': `${lift}px`, '--zone': `${ZONE}px`, '--sling': `${SLING}px`, '--cluster': `${CLUSTER}px`, '--edge': `${EDGE}px` }"
  >
    <template v-if="shown">
      <nav class="top" data-coach="top" data-label-avoid>
        <button type="button" class="ctl small" :aria-label="t('More')" :aria-expanded="sheet" @pointerdown.prevent @click="sheet = !sheet"><b>⋯</b></button>
        <button type="button" class="ctl small" :aria-label="t('Center on active character')" @pointerdown.prevent @click="tap('center')"><b>⌖</b></button>
        <button v-if="mine" type="button" class="ctl small" :aria-label="t('Next character')" @pointerdown.prevent @click="tap('next_character')">
          <img :src="art('menu/player_local_human.png')" alt="" />
        </button>
      </nav>

      <Joystick class="stick" :class="{ off: aside }" data-coach="move" @move="stick" />
      <Sling class="sling" :class="{ off: aside }" data-coach="aim" />

      <div class="actions" :class="{ off: aside, mirrored: facingLeft }">
        <button type="button" class="ctl weapon" data-coach="weapon" :aria-label="t('Weapons')" @pointerdown.prevent @click="weaponsMenu">
          <img v-if="weaponIcon" :src="art(weaponIcon)" alt="" />
        </button>
        <button
          v-for="k in jumps" :key="k.action" type="button" class="ctl" :class="[k.cls, { on: isHeld(k) }]" data-coach="jump"
          :aria-label="k.label" @pointerdown.prevent="press($event, k)" @pointerup="release" @pointercancel="release"
        >
          <svg class="arc" :viewBox="`0 0 ${BOX} ${BOX}`" aria-hidden="true">
            <g v-for="layer in ['edge', 'ink']" :key="layer" :class="layer">
              <path :d="k.arc.d" /><polygon :points="k.arc.head" /><circle :cx="k.arc.from[0]" :cy="k.arc.from[1]" r="3" />
            </g>
          </svg>
        </button>
        <div class="adjust" data-coach="weapon">
          <button type="button" class="ctl small" :aria-label="t('Decrease explosion delay')" @pointerdown.prevent @click="command({ type: 'wheel', up: false })"><b>−</b></button>
          <button type="button" class="ctl small" :aria-label="t('Increase explosion delay')" @pointerdown.prevent @click="command({ type: 'wheel', up: true })"><b>+</b></button>
        </div>
      </div>
    </template>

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
      <button type="button" class="item" @click="sheet = false; startWalkthrough()"><img :src="art('interface/whitetheme/cursors/hand-cursor.png')" alt="" />{{ pad.inUse ? t('Controller') : t('Touch controls') }}</button>
      <button type="button" class="item" @click="sheet = false; tap('help')"><img :src="art('menu/i_help.png')" alt="" />{{ t('Help') }}</button>
      <form v-if="network" class="row" @submit.prevent="sendChat">
        <input v-model="chat" class="wx-input" :placeholder="t('Chat')" enterkeyhint="send" />
        <button type="submit" class="step" :aria-label="t('Send')"><img :src="art('menu/send_txt.png')" alt="" /></button>
      </form>
      <button type="button" class="item close" data-pad-back @click="sheet = false"><img :src="art('menu/cancel.png')" alt="" />{{ t('Close') }}</button>
    </div>

    <CoachMark v-if="shown || pad.inUse" />
  </div>
</template>

<style scoped>
.touch {
  --b: 52px; --fire: 76px; --gap-t: 10px;
  --bottom: calc(var(--safe-b) + var(--edge) + var(--lift));
  user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
}
.touch > * { position: fixed; z-index: var(--z-touch); }

/* A round button on the translucent white of the original bar. */
.ctl {
  display: grid; place-items: center; width: var(--b); height: var(--b); padding: 0; overflow: hidden;
  border: 1px solid var(--c-touch-edge); border-radius: 50%; touch-action: none;
  background: var(--c-touch); box-shadow: var(--touch-shadow);
  color: var(--c-text); font-weight: var(--bold); transition: scale var(--dur), background-color var(--dur);
}
.ctl:active, .ctl.on { background-color: var(--c-touch-on); scale: 0.94; }
.ctl.small { --b: max(var(--hit), 44px); }
.ctl b { font-size: calc(var(--b) * 0.45); line-height: 1; }
.ctl img { width: 70%; height: 70%; object-fit: contain; }

.top { top: calc(var(--safe-t) + 8px); left: calc(var(--safe-l) + 8px + max(36px, var(--hit)) + 8px); display: flex; gap: 8px; }

/* The walking stick in the bottom left corner; a zone is where a thumb may land.
   The aim stick mid-screen, above the walking stick's zone and the jumps (between
   them and − +), or beside the weapon's cluster in landscape. */
.stick { bottom: var(--bottom); left: calc(var(--safe-l) + var(--edge) / 2); }
.sling { left: calc(50% - var(--sling) / 2); bottom: calc(var(--bottom) + var(--zone)); }
.landscape .sling { left: auto; right: calc(var(--safe-r) + var(--edge) + var(--cluster)); bottom: var(--bottom); }

/* The weapon in the corner, the jumps on an arc around it, − and + above. */
.actions {
  right: calc(var(--safe-r) + var(--edge)); bottom: var(--bottom);
  width: var(--cluster); height: calc(var(--fire) + 2 * var(--b) + 3 * var(--gap-t) + 10px);
}
.actions > .ctl { position: absolute; --r: calc(var(--fire) / 2 + var(--gap-t) + var(--b) / 2); }
.ctl.weapon { --b: var(--fire); right: 0; bottom: 0; }
.jump { right: calc(var(--fire) / 2 + var(--r) - var(--b) / 2); bottom: calc((var(--fire) - var(--b)) / 2); }
.high { right: calc(var(--fire) / 2 + var(--r) * 0.7071 - var(--b) / 2); bottom: calc(var(--fire) / 2 + var(--r) * 0.7071 - var(--b) / 2); }
.back { right: calc((var(--fire) - var(--b)) / 2); bottom: calc(var(--fire) / 2 + var(--r) - var(--b) / 2); }
/* A jump's flight in the Warmux way: blue, outlined; mirrored as the character faces. */
.arc { width: 72%; height: 72%; overflow: visible; pointer-events: none; transition: scale var(--dur); }
.mirrored .arc { scale: -1 1; }
.arc g { stroke-linecap: round; stroke-linejoin: round; }
.arc path { fill: none; }
.edge { stroke: var(--c-hud-border); fill: var(--c-hud-border); stroke-width: 15; }
.ink { stroke: var(--c-jump); fill: var(--c-jump); stroke-width: 8; }
.adjust { position: absolute; right: 0; top: 0; display: flex; align-items: center; gap: 4px; }

.off { opacity: 0; pointer-events: none; transition: opacity var(--dur); }
.stick, .sling, .actions { transition: opacity var(--dur), bottom var(--dur); }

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

