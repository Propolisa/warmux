<script setup lang="ts">
// In-game touch controls, shown while the player uses touch: a joystick under
// the left thumb (sideways walks, the further the faster), the aim stick, a
// slingshot that aims and fires (Sling.vue: between the walking stick and the
// weapon in portrait, beside the weapon in landscape), the weapon (tap: its
// menu; hold: its fuse or angle) under the right thumb with the jumps around
// it, and a top bar (more, center camera, next character). They press the
// engine's actions directly (wx_command key, aim, shoot-at, fuse), whatever
// keys they are bound to. The battlefield itself takes the gestures the
// engine knows: tap (target, select), drag (camera), touch and hold (weapons
// menu), double-tap (drop a bonus box). Coach marks teach all of it (coach.ts).
// Weapons used otherwise (launch.ts): a target tapped on the map (Target.vue)
// with its direction or turn above the walking stick, big arrows in its place
// to steer once launched or hooked, and a line that says what to do.
// A controller in use hides them (input/gamepad.ts), but not the "more" sheet.
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch, watchEffect } from 'vue'
import CoachMark from './CoachMark.vue'
import Joystick from './Joystick.vue'
import Sling from './Sling.vue'
import Target from './Target.vue'
import { flowOf, type Steer } from './launch'
import { pick } from './target'
import { BOX, DEFAULT_JUMPS, jumpArcs, type Arc } from './jumps'
import { did, gameEnded, input, offerWalkthrough, startWalkthrough, watchHesitation } from './coach'
import { Axis, split } from '../input/axis'
import { moreSheet as sheet, pad } from '../input/gamepad'
import { command, game } from '../engine/session'
import { downloadSnapshot } from '../engine/snapshot'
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
const SLING = 116 // px, the aim stick's
const CLUSTER = 150 // px, the weapon and the jumps
const EDGE = 12
const size = ref([innerWidth, innerHeight])
const onResize = () => (size.value = [innerWidth, innerHeight])
/** In landscape, the aim stick beside the weapon's cluster; else between it and the walking stick. */
const landscape = computed(() => size.value[0] > size.value[1])
const lift = computed(() => {
  const { left, top, width, height } = hud.rect
  const [w, h] = size.value
  const right = EDGE + (landscape.value ? SLING + CLUSTER : Math.max(ZONE, CLUSTER))
  return height && !hud.top && (left < EDGE + ZONE || left + width > w - right) ? Math.max(0, h - top) : 0
})
/** The weapons menu takes the screen's middle: the thumbs' controls step aside. */
const aside = computed(() => !mine.value || hud.menu.open)
// The minimap (hud/Minimap.vue) keeps above the cluster and the aim stick.
const ACTIONS_HEIGHT = 76 + 10 + 52 // .actions' height
const SLING_BOTTOM = 52 + 10 // px above the sticks' bottom, in portrait: over the lowest jump
watchEffect(() => {
  hud.controlsTop = shown.value && !aside.value && game.phase === 'playing'
    ? size.value[1] - EDGE - lift.value - Math.max(ACTIONS_HEIGHT, landscape.value ? SLING : SLING_BOTTOM + SLING) : Infinity
})
onBeforeUnmount(() => { hud.controlsTop = Infinity })

// Walking, proportional (input/axis.ts). The aim stick aims; up and down stay
// on this one for the weapons that steer with them instead (ninja rope, a
// flying penguin...: turn.aim null), but the jet pack's launch button thrusts.
const key = (action: string, pressed: boolean) => command({ type: 'key', action, pressed })
const walk = new Axis(['move_left', 'move_right'], { slow: true }, key)
const steer = new Axis(['down', 'up'], { slow: true, min: 0.04 }, key)
function stick(x: number, y: number) {
  const [walkBy, steerBy] = game.turn?.aim || flow.value.kind === 'thrust' ? [x, 0] : split([x, y])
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
  clearTimeout(holding)
}
watch(() => mine.value && shown.value, (on) => on || releaseAll())

// The weapon's way (launch.ts): the steering arrows instead of the walking
// stick once its angle is locked (or always for one that never aims), and
// its line for a while once taken (or launched).
const flow = computed(() => flowOf(game.turn?.weapon))
const ARROWS: Record<Steer, { label: () => string; turn: number }> = {
  move_left: { label: () => t('Move left'), turn: 180 }, up: { label: () => t('Up'), turn: -90 },
  down: { label: () => t('Down'), turn: 90 }, move_right: { label: () => t('Move right'), turn: 0 },
}
const steering = computed(() => (mine.value && !game.turn?.aim && (!flow.value.flies || game.turn?.flying) && flow.value.steer) || [])
// A tux in flight: only its arrows and the detonator, the jumps and weapons aside.
const flying = computed(() => !!flow.value.flies && steering.value.length > 0)
const arrows = computed(() => steering.value.map((action) => ({ action, label: ARROWS[action].label(), turn: ARROWS[action].turn })))
const tip = ref('')
let tipTimer = 0
watch(() => mine.value && `${game.turn?.weapon} ${!game.turn?.aim}`, (on) => {
  clearTimeout(tipTimer)
  tip.value = (on && flow.value.hint?.()) || ''
  if (tip.value) tipTimer = setTimeout(() => (tip.value = ''), 8000)
}, { immediate: true })
onBeforeUnmount(() => clearTimeout(tipTimer))

const tap = (action: string) => { key(action, true); key(action, false) }
// The weapon: a tap opens its menu; held, it steps its setting every HOLD_MS,
// as the mouse wheel does: the fuse (round from the longest to 1 s), else the
// girder's angle.
const HOLD_MS = 450
const weaponIcon = computed(() => game.turn && catalog.value?.weaponIcons[game.turn.weapon])
let holding = 0, stepped = false
function step() {
  const fuse = game.turn?.fuse
  command(fuse ? { type: 'fuse', seconds: (fuse[0] % fuse[1]) + 1 } : { type: 'wheel', up: true })
  stepped = true
  navigator.vibrate?.(6)
  holding = setTimeout(step, HOLD_MS)
}
function weaponDown() { stepped = false; holding = setTimeout(step, HOLD_MS) }
function weaponUp(e: PointerEvent) {
  clearTimeout(holding)
  if (e.type === 'pointerup' && !stepped) { command({ type: 'weapons-menu' }); did('weapon') }
}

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
    :style="{ '--tip-under': hud.top ? `${hud.rect.height + 8}px` : '0px', '--lift': `${lift}px`, '--zone': `${ZONE}px`, '--sling': `${SLING}px`, '--cluster': `${CLUSTER}px`, '--edge': `${EDGE}px` }"
  >
    <template v-if="shown">
      <nav class="top" data-coach="top" data-label-avoid>
        <button type="button" class="ctl small" :aria-label="t('More')" :aria-expanded="sheet" @pointerdown.prevent @click="sheet = !sheet"><b>⋯</b></button>
        <button type="button" class="ctl small" :aria-label="t('Center on active character')" @pointerdown.prevent @click="tap('center')"><b>⌖</b></button>
        <button v-if="mine" type="button" class="ctl small" :aria-label="t('Next character')" @pointerdown.prevent @click="tap('next_character')">
          <img :src="art('menu/player_local_human.png')" alt="" />
        </button>
      </nav>

      <Joystick class="stick" :class="{ off: aside || arrows.length }" data-coach="move" @move="stick" />
      <div v-if="arrows.length && !aside" class="steer" :class="`n${arrows.length}`">
        <button
          v-for="k in arrows" :key="k.action" type="button" class="ctl" :class="[k.action, { on: isHeld(k) }]" :aria-label="k.label"
          @pointerdown.prevent="press($event, k)" @pointerup="release" @pointercancel="release"
        >
          <svg class="arc" viewBox="0 0 48 48" aria-hidden="true" :style="{ rotate: `${k.turn}deg` }">
            <g v-for="layer in ['edge', 'ink']" :key="layer" :class="layer"><path d="M8 24h22" /><polygon points="42,24 28,13 28,35" /></g>
          </svg>
        </button>
      </div>
      <Target v-if="mine && flow.target" />
      <div v-if="mine && !aside && (flow.facing || flow.rotate)" class="options">
        <button
          v-if="flow.facing" type="button" class="ctl" :aria-label="t('Direction')" :title="t('Direction')"
          @pointerdown.prevent @click="pick.facing = pick.facing < 0 ? 1 : -1"
        >
          <svg class="arc" viewBox="0 0 48 48" aria-hidden="true" :style="{ scale: `${pick.facing} 1` }">
            <g v-for="layer in ['edge', 'ink']" :key="layer" :class="layer"><path d="M8 24h22" /><polygon points="42,24 28,13 28,35" /></g>
          </svg>
        </button>
        <template v-if="flow.rotate">
          <button
            v-for="up in [true, false]" :key="String(up)" type="button" class="ctl" :aria-label="t('Turn')" :title="t('Turn')"
            @pointerdown.prevent @click="command({ type: 'wheel', up })"
          >
            <svg class="arc" viewBox="0 0 48 48" aria-hidden="true" :style="{ scale: `${up ? 1 : -1} 1` }">
              <g v-for="layer in ['edge', 'ink']" :key="layer" :class="layer"><path d="M13 33A14 14 0 1 1 31 37" /><polygon points="23,42 35,31 37,44" /></g>
            </svg>
          </button>
        </template>
      </div>
      <p v-if="tip && !aside" class="tip wx-box" role="status" data-label-avoid @click="tip = ''">{{ tip }}</p>
      <Sling class="sling" :class="{ off: aside }" data-coach="aim" />

      <div class="actions" :class="{ off: aside || flying, mirrored: facingLeft }">
        <button
          type="button" class="ctl weapon" data-coach="weapon" data-weapons-toggle :aria-label="t('Weapons')"
          @pointerdown.prevent="weaponDown" @pointerup="weaponUp" @pointercancel="weaponUp" @pointerleave="weaponUp"
        >
          <img v-if="weaponIcon" :src="art(weaponIcon)" alt="" />
          <span v-if="game.turn?.fuse" class="fuse">{{ game.turn.fuse[0] }}</span>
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
      <button type="button" class="item" @click="hud.hidden = !!hud.bar?.shown; tap('toggle_interface')"><img :src="art('menu/resolution.png')" alt="" />{{ t('Toggle interface') }}</button>
      <button type="button" class="item" @click="sheet = false; startWalkthrough()"><img :src="art('interface/whitetheme/cursors/hand-cursor.png')" alt="" />{{ pad.inUse ? t('Controller') : t('Touch controls') }}</button>
      <button type="button" class="item" @click="sheet = false; tap('help')"><img :src="art('menu/i_help.png')" alt="" />{{ t('Help') }}</button>
      <button v-if="!game.watching" type="button" class="item" @click="sheet = false; downloadSnapshot()"><img :src="art('menu/save.png')" alt="" />{{ t('Download debug snapshot') }}</button>
      <form v-if="network" class="row" @submit.prevent="sendChat">
        <input v-model="chat" class="wx-input" :placeholder="t('Chat')" enterkeyhint="send" />
        <button type="submit" class="step" :aria-label="t('Send')"><img :src="art('menu/send_txt.png')" alt="" /></button>
      </form>
      <button type="button" class="item close" data-pad-back @click="sheet = false"><img class="frames" :src="art('menu/cancel.png')" alt="" />{{ t('Close') }}</button>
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
/* A group of buttons is only their box: its buttons take the touches, its empty
   corners let them through (the cluster's box reaches over the launch button). */
.top, .steer, .options, .actions { pointer-events: none; }
.ctl { pointer-events: auto; }
.off .ctl { pointer-events: none; }

/* A round button in the white of the original bar, solid. */
.ctl {
  display: grid; place-items: center; width: var(--b); height: var(--b); padding: 0; overflow: hidden;
  border: 1px solid var(--c-touch-edge); border-radius: 50%; touch-action: none;
  background: var(--c-touch-solid); box-shadow: var(--touch-shadow);
  color: var(--c-text); font-weight: var(--bold); transition: scale var(--dur), background-color var(--dur);
}
.ctl:active, .ctl.on { background-color: var(--c-touch-on); scale: 0.94; }
.ctl.small { --b: max(var(--hit), 44px); }
.ctl b { font-size: calc(var(--b) * 0.45); line-height: 1; }
.ctl img { width: 70%; height: 70%; object-fit: contain; }

.top { top: calc(var(--safe-t) + 8px); left: calc(var(--safe-l) + 8px + max(36px, var(--hit)) + 8px); display: flex; gap: 8px; }

/* The walking stick in the bottom left corner; a zone is where a thumb may land.
   The aim stick a little right of the middle, past the walking stick's zone and
   over the lowest jump, or beside the weapon's cluster in landscape. */
.stick { bottom: var(--bottom); left: calc(var(--safe-l) + var(--edge) / 2); }
.sling {
  left: max(calc(var(--safe-l) + var(--edge) / 2 + var(--zone)), calc(53% - var(--sling) / 2));
  bottom: calc(var(--bottom) + var(--b) + var(--gap-t));
}
.landscape .sling { left: auto; right: calc(var(--safe-r) + var(--edge) + var(--cluster)); bottom: var(--bottom); }

/* The weapon in the corner, the jumps on an arc around it. */
.actions {
  right: calc(var(--safe-r) + var(--edge)); bottom: var(--bottom);
  width: var(--cluster); height: calc(var(--fire) + var(--gap-t) + var(--b));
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
/* The fuse (seconds), as the engine writes it over the character. */
.fuse {
  position: absolute; left: 50%; bottom: 3%; translate: -50% 0; min-width: 1.6em; padding: 0 4px; border-radius: 1em;
  background: var(--c-hud-border); color: var(--c-text-light); font-size: var(--f-small); line-height: 1.6em; pointer-events: none;
}

/* The steering arrows where the walking stick is, big: left and right apart,
   up over down between them. */
.steer { left: calc(var(--safe-l) + var(--edge)); bottom: var(--bottom); display: grid; gap: var(--gap-t); align-items: center; grid-auto-flow: column; }
.steer .ctl { --b: var(--fire); }
.steer.n3 .up, .steer.n4 .up, .steer.n4 .down { --b: 60px; }
.steer.n4 { grid-template: 'l u r' 'l d r' / auto auto auto; }
.steer.n4 .move_left { grid-area: l; } .steer.n4 .up { grid-area: u; } .steer.n4 .down { grid-area: d; } .steer.n4 .move_right { grid-area: r; }
.steer .arc, .options .arc { width: 64%; height: 64%; }
.options { left: calc(var(--safe-l) + var(--edge)); bottom: calc(var(--bottom) + var(--zone) + var(--gap-t)); display: flex; gap: var(--gap-t); }
/* What to do with the weapon in hand (launch.ts hint): under the top bar (or the HUD at the top). */
.tip {
  top: calc(var(--safe-t) + 16px + max(36px, var(--hit)) + var(--tip-under, 0px)); left: 50%; translate: -50% 0;
  width: max-content; max-width: min(22rem, 100vw - 16px); margin: 0; padding: 6px var(--margin);
  border-radius: 8px; box-shadow: 0 4px 16px rgb(0 0 0 / 0.35); font-weight: var(--bold); text-align: center;
  animation: tip-in var(--dur) ease-out;
}
@keyframes tip-in { from { opacity: 0; translate: -50% -6px; } }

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
/* A two-frame sprite (menu/cancel.png): the first, the second on hover (WxSprite's). */
.sheet .item img.frames { object-fit: cover; object-position: top; }
.sheet .item:hover img.frames, .sheet .item:focus-visible img.frames { object-position: bottom; }
.sheet button.item:active { background: var(--c-list-hover); }
.sheet .step { width: var(--hit); height: var(--hit); border: 1px solid var(--c-box-border); border-radius: var(--radius-s); background: var(--c-box); font-weight: var(--bold); font-size: 1.3em; }
.sheet .step img { margin: auto; }
</style>

