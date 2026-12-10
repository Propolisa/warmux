<script setup lang="ts">
// In-game touch controls, shown while the player uses touch: a joystick under
// the left thumb (sideways walks, up/down aims, the further the faster), fire
// and jumps under the right one, the weapon above them, and a top bar (more,
// center camera, next character). With the two-joystick setting, the left
// stick walks and a right one aims, fire and jumps sitting beside or above it.
// They press the engine's actions directly (wx_command key), whatever keys
// they are bound to. The battlefield itself takes the gestures the engine
// knows: tap (target, select), drag (camera), touch and hold (weapons menu),
// double-tap (drop a bonus box). Coach marks teach all of it (coach.ts).
// A controller in use hides them (input/gamepad.ts), but not the "more" sheet.
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch, watchEffect } from 'vue'
import CoachMark from './CoachMark.vue'
import Joystick from './Joystick.vue'
import { BOX, DEFAULT_JUMPS, jumpArcs, type Arc } from './jumps'
import { did, gameEnded, input, offerWalkthrough, startWalkthrough, watchHesitation, type Deed } from './coach'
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
const twoSticks = computed(() => settings.twoSticks)
// The sticks and the fire buttons sit beside the HUD (hud.rect), or above it
// when it reaches under them: `lift` is the one place that keeps them off it.
// All in CSS pixels, whatever the engine's resolution.
const ZONE = 160 // px, a stick's zone
const CLUSTER = 150 // px, fire and jumps
const EDGE = 12
const size = ref([innerWidth, innerHeight])
const onResize = () => (size.value = [innerWidth, innerHeight])
const landscape = computed(() => size.value[0] > size.value[1])
/** Two sticks in landscape: fire and jumps beside the right stick, else above it. */
const besideStick = computed(() => twoSticks.value && landscape.value)
const lift = computed(() => {
  const { left, top, width, height } = hud.rect
  const [w, h] = size.value
  const right = EDGE + (besideStick.value ? ZONE + CLUSTER : Math.max(ZONE, CLUSTER))
  return height && (left < EDGE + ZONE || left + width > w - right) ? Math.max(0, h - top) : 0
})
/** The weapons menu takes the screen's middle: the thumbs' controls step aside. */
const aside = computed(() => !mine.value || hud.menu.open)
// The minimap (hud/Minimap.vue) keeps above the fire cluster and its weapon row.
const ACTIONS_HEIGHT = 76 + 2 * 52 + 3 * 10 + 10 // .actions' height
watchEffect(() => {
  const twoAbove = twoSticks.value && !besideStick.value
  hud.controlsTop = shown.value && !aside.value && game.phase === 'playing'
    ? size.value[1] - EDGE - lift.value - (twoAbove ? ZONE : 0) - ACTIONS_HEIGHT : Infinity
})
onBeforeUnmount(() => { hud.controlsTop = Infinity })

// Walking and aiming, proportional (input/axis.ts).
const key = (action: string, pressed: boolean) => command({ type: 'key', action, pressed })
const walk = new Axis(['move_left', 'move_right'], { slow: true }, key)
const aim = new Axis(['down', 'up'], { slow: true, min: 0.04 }, key)
function steer(walkBy: number | null, aimBy: number | null) {
  if (walkBy !== null) { walk.set(walkBy); if (walkBy) did('move') }
  if (aimBy !== null) { aim.set(-aimBy); if (aimBy) did('aim') } // up aims up
}
const oneStick = (x: number, y: number) => steer(...split([x, y]))

// Hold buttons: an action pressed per finger, released when it lifts.
interface Key { action: string; label: string; coach: string; deed?: Deed }
// Fire shows the original touch bar's button, the jumps their flight (jumps.ts),
// turned the way the active character faces.
const arcs = computed(() => jumpArcs(game.turn?.jumps ?? DEFAULT_JUMPS))
const facingLeft = computed(() => game.turn?.facing === -1)
const actions = computed((): (Key & { cls: string; arc?: Arc })[] => [
  { cls: 'fire', action: 'shoot', label: t('Shoot'), coach: 'fire', deed: 'fire' },
  { cls: 'jump', action: 'jump', label: t('Jump'), coach: 'jump', arc: arcs.value.jump },
  { cls: 'high', action: 'high_jump', label: t('High jump'), coach: 'jump', arc: arcs.value.high_jump },
  { cls: 'back', action: 'back_jump', label: t('Back jump'), coach: 'jump', arc: arcs.value.back_jump },
])
const held = reactive(new Map<number, string>()) // pointerId → action
const isHeld = (k: Key) => [...held.values()].includes(k.action)
function press(e: PointerEvent, k: Key) {
  (e.currentTarget as Element).setPointerCapture(e.pointerId)
  held.set(e.pointerId, k.action)
  key(k.action, true)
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
  walk.stop()
  aim.stop()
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
    v-if="game.phase === 'playing'" class="touch" :class="{ two: twoSticks, beside: besideStick }" @contextmenu.prevent
    :style="{ '--art': `url(${art('interface/not_skin/background_control_interface.png')})`, '--lift': `${lift}px`, '--zone': `${ZONE}px`, '--cluster': `${CLUSTER}px`, '--edge': `${EDGE}px` }"
  >
    <template v-if="shown">
      <nav class="top" data-coach="top" data-label-avoid>
        <button type="button" class="ctl small" :aria-label="t('More')" :aria-expanded="sheet" @pointerdown.prevent @click="sheet = !sheet"><b>⋯</b></button>
        <button type="button" class="ctl small" :aria-label="t('Center on active character')" @pointerdown.prevent @click="tap('center')"><b>⌖</b></button>
        <button v-if="mine" type="button" class="ctl small" :aria-label="t('Next character')" @pointerdown.prevent @click="tap('next_character')">
          <img :src="art('menu/player_local_human.png')" alt="" />
        </button>
      </nav>

      <Joystick
        v-if="twoSticks" class="stick left" :class="{ off: aside }" data-coach="move"
        @move="(x) => steer(x, null)"
      />
      <Joystick
        v-else class="stick left" :class="{ off: aside }" data-coach="move aim"
        @move="oneStick"
      />
      <Joystick
        v-if="twoSticks" class="stick right" :class="{ off: aside }" data-coach="aim"
        @move="(_, y) => steer(null, y)"
      />

      <div class="actions" :class="{ off: aside, mirrored: facingLeft }">
        <button
          v-for="k in actions" :key="k.action" type="button" class="ctl" :class="[k.cls, { on: isHeld(k) }]" :data-coach="k.coach"
          :aria-label="k.label" @pointerdown.prevent="press($event, k)" @pointerup="release" @pointercancel="release"
        >
          <svg v-if="k.arc" class="arc" :viewBox="`0 0 ${BOX} ${BOX}`" aria-hidden="true">
            <g v-for="layer in ['edge', 'ink']" :key="layer" :class="layer">
              <path :d="k.arc.d" /><polygon :points="k.arc.head" /><circle :cx="k.arc.from[0]" :cy="k.arc.from[1]" r="3" />
            </g>
          </svg>
          <i v-else class="tile" />
        </button>
        <div class="weapon" data-coach="weapon">
          <button type="button" class="ctl small" :aria-label="t('Decrease explosion delay')" @pointerdown.prevent @click="command({ type: 'wheel', up: false })"><b>−</b></button>
          <button type="button" class="ctl" :aria-label="t('Weapons')" @pointerdown.prevent @click="weaponsMenu">
            <img v-if="weaponIcon" :src="art(weaponIcon)" alt="" />
          </button>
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

/* Sticks in the bottom corners; the zone is where a thumb may land. */
.stick { bottom: var(--bottom); }
.stick.left { left: calc(var(--safe-l) + var(--edge) / 2); }
.stick.right { right: calc(var(--safe-r) + var(--edge) / 2); }

/* Fire in the corner, the jumps on an arc around it, the weapon above; with
   two sticks, above the right one (portrait) or beside it (landscape). */
.actions {
  right: calc(var(--safe-r) + var(--edge)); bottom: var(--bottom);
  width: var(--cluster); height: calc(var(--fire) + 2 * var(--b) + 3 * var(--gap-t) + 10px);
}
.two .actions { bottom: calc(var(--bottom) + var(--zone)); }
.two.beside .actions { bottom: var(--bottom); right: calc(var(--safe-r) + var(--edge) + var(--zone)); }
.actions > .ctl { position: absolute; --r: calc(var(--fire) / 2 + var(--gap-t) + var(--b) / 2); }
.fire { --b: var(--fire); right: 0; bottom: 0; }
.jump { right: calc(var(--fire) / 2 + var(--r) - var(--b) / 2); bottom: calc((var(--fire) - var(--b)) / 2); }
.high { right: calc(var(--fire) / 2 + var(--r) * 0.7071 - var(--b) / 2); bottom: calc(var(--fire) / 2 + var(--r) * 0.7071 - var(--b) / 2); }
.back { right: calc((var(--fire) - var(--b)) / 2); bottom: calc(var(--fire) / 2 + var(--r) - var(--b) / 2); }
/* Fire: its 56px tile of the original bar (the HD art, its panel cut away). */
.tile {
  --t: calc(var(--b) * 0.8);
  width: var(--t); height: var(--t); pointer-events: none;
  background: var(--art) calc(546 * var(--t) / -56) calc(var(--t) * -11.5 / 56) / calc(var(--t) * 615 / 56) auto no-repeat;
}
/* A jump's flight in the Warmux way: blue, outlined; mirrored as the character faces. */
.arc { width: 72%; height: 72%; overflow: visible; pointer-events: none; transition: scale var(--dur); }
.mirrored .arc { scale: -1 1; }
.arc g { stroke-linecap: round; stroke-linejoin: round; }
.arc path { fill: none; }
.edge { stroke: var(--c-hud-border); fill: var(--c-hud-border); stroke-width: 15; }
.ink { stroke: var(--c-jump); fill: var(--c-jump); stroke-width: 8; }
.weapon { position: absolute; right: 0; top: 0; display: flex; align-items: center; gap: 4px; }

.off { opacity: 0; pointer-events: none; transition: opacity var(--dur); }
.stick, .actions { transition: opacity var(--dur), bottom var(--dur); }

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

