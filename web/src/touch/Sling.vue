<script setup lang="ts">
// The aim stick, a slingshot (sling.ts): the thumb lands anywhere in the zone
// (the anchor) and pulls back. A weapon that aims turns and aims the character
// the other way as it goes, its flight drawn dotted from the anchor, and
// fires on release at the draw's strength if it charges; pulled back into the
// middle, nothing. The band's colour and the ring around the anchor show the
// draw, as the loading sound's pitch does (sound.ts drawSound). For a weapon
// that doesn't aim, the stick turns into a launch button, its picture and name
// what pressing it does (launch.ts: throw, drop, use...), pressed and released
// as the fire button was: held, it charges; the jet pack's thrusts while held
// (switching it on first), the walking stick steering. For a weapon that
// takes a target on the map (launch.ts), it calls in the one picked
// (target.ts), waiting (faint) until there is one.
// Everything goes to the engine as actions (session.ts command), for all.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { DEAD, REACH, draw, flight, type Draw } from './sling'
import { did } from './coach'
import { flowOf, launchIcon, launchLabel } from './launch'
import { callIn, pick } from './target'
import { command, game } from '../engine/session'
import { drawSound } from '../sound'

const AIM_EVERY = 50 // ms between the aims sent while drawing (network actions)
const SNAP_MS = 320

const zone = ref<HTMLElement>()
const aims = computed(() => game.turn?.aim ?? null)
const charges = computed(() => !!game.turn?.charge)
// While touched: the anchor in the zone (the picture) and on the page (the math).
const anchor = ref<[number, number] | null>(null)
let origin: [number, number] = [0, 0]
const pull = ref<[number, number]>([0, 0])
const drawn = ref<Draw | null>(null)
let finger = -1
const mode = ref<'aim' | 'fire' | null>(null)
let sound: ReturnType<typeof drawSound> = null
let sentAt = 0
let sent = ''
let snapping = 0

const key = (pressed: boolean) => command({ type: 'key', action: 'shoot', pressed })
// The jet pack (launch.ts 'thrust'): a shot switches it on, or off again, so
// one goes only while it is off (turn.flying) and none has been sent yet.
let switching = false
watch(() => `${game.turn?.flying} ${game.turn?.weapon} ${game.turn?.mine}`, () => (switching = false))
function thrust(on: boolean) {
  if (on && !game.turn?.flying && !switching) { key(true); key(false); switching = true }
  command({ type: 'key', action: 'up', pressed: on })
}
/** The launch button pressed or let go: the shot's key, or the jet pack's thrust. */
const hold = (on: boolean) => (flow.value.kind === 'thrust' ? thrust(on) : key(on))
function aim(d: Draw, now = performance.now()) {
  const angle = Math.round(d.angle * 2) / 2
  if (`${angle} ${d.facing}` === sent || now - sentAt < AIM_EVERY) return
  command({ type: 'aim', angle, facing: d.facing })
  sent = `${angle} ${d.facing}`
  sentAt = now
}

function down(e: PointerEvent) {
  if (finger >= 0 || !game.turn?.mine) return
  cancelAnimationFrame(snapping)
  finger = e.pointerId
  zone.value!.setPointerCapture(e.pointerId)
  const r = zone.value!.getBoundingClientRect()
  origin = [e.clientX, e.clientY]
  mode.value = aims.value ? 'aim' : 'fire'
  anchor.value = mode.value === 'aim' ? [e.clientX - r.left, e.clientY - r.top] : [r.width / 2, r.height / 2] // the button stays put
  pull.value = [0, 0]
  navigator.vibrate?.(8)
  if (mode.value === 'fire') {
    if (!flow.value.target) hold(true)
    else if (!callIn(!!flow.value.facing)) navigator.vibrate?.([6, 60, 6]) // no target yet
    did('fire')
  }
  else if (charges.value) sound = drawSound()
}
function move(e: PointerEvent) {
  if (e.pointerId !== finger || mode.value !== 'aim' || !aims.value) return
  const [dx, dy] = [e.clientX - origin[0], e.clientY - origin[1]]
  const scale = Math.min(1, REACH / (Math.hypot(dx, dy) || 1))
  pull.value = [dx * scale, dy * scale]
  const before = drawn.value
  drawn.value = draw(dx, dy, [aims.value[0], aims.value[1]], game.turn!.facing)
  if (!drawn.value) { if (before) navigator.vibrate?.(6); return } // back in the middle: off
  aim(drawn.value)
  did('aim')
  sound?.energy(charges.value ? drawn.value.power : 0)
  if (charges.value && Math.floor(drawn.value.power * 4) > Math.floor((before?.power ?? 0) * 4)) navigator.vibrate?.(4) // each quarter, felt
}
function up(e: PointerEvent) {
  if (e.pointerId !== finger) return
  finger = -1
  sound?.stop()
  sound = null
  if (mode.value === 'fire' && !flow.value.target) hold(false)
  const d = e.type === 'pointerup' ? drawn.value : null
  if (mode.value === 'aim' && d) {
    sent = ''
    sentAt = 0
    aim(d) // the last one, before the shot
    if (charges.value) command({ type: 'shoot-at', strength: d.power })
    else { key(true); key(false) }
    did('fire')
    navigator.vibrate?.(18)
    return snap()
  }
  rest()
}
function rest() {
  mode.value = null
  anchor.value = null
  drawn.value = null
  pull.value = [0, 0]
}
// The band snaps back past the anchor and settles, the ball gone.
function snap() {
  const from = pull.value, start = performance.now()
  drawn.value = null
  const frame = (now: number) => {
    const t = Math.min(1, (now - start) / SNAP_MS)
    const k = (1 - t) ** 2 * Math.cos(3 * Math.PI * t)
    pull.value = [from[0] * k, from[1] * k]
    snapping = t < 1 ? requestAnimationFrame(frame) : (rest(), 0)
  }
  snapping = requestAnimationFrame(frame)
}
// The turn over (or the controls hidden) mid-draw: nothing fired.
watch(() => game.turn?.mine, (mine) => { if (!mine && finger >= 0) up(new PointerEvent('pointercancel', { pointerId: finger })) })
onBeforeUnmount(() => { sound?.stop(); cancelAnimationFrame(snapping) })

// The picture: the anchor (the zone's middle at rest), the pouch at the thumb,
// the band from the fork's prongs to the pouch, the flight from the anchor.
const at = computed((): [number, number] => anchor.value ?? [0, 0])
const pouch = computed(() => [at.value[0] + pull.value[0], at.value[1] + pull.value[1]])
const prongs = computed(() => {
  const [dx, dy] = pull.value, len = Math.hypot(dx, dy) || 1, w = 14
  return [-1, 1].map((s) => [at.value[0] - (s * dy * w) / len, at.value[1] + (s * dx * w) / len])
})
// The flight: the draw's, else the current aim (faint) for a weapon that aims.
const dots = computed(() => {
  const t = game.turn
  const d = drawn.value ?? (t?.aim && !anchor.value ? { angle: t.aim[2], facing: t.facing, power: 0.4 } : null)
  return d ? flight(d, charges.value).map(([x, y]) => [at.value[0] + x, at.value[1] + y]) : []
})
const power = computed(() => (charges.value ? drawn.value?.power ?? 0 : 0))
const flow = computed(() => flowOf(game.turn?.weapon))
const launch = computed(() => flow.value.kind)
// dim while there's nothing to do: no target picked yet, or the steered thing gone (the turn ending)
const waiting = computed(() => !aims.value && ((flow.value.target && !pick.at) || (flow.value.flies && !game.turn?.flying)))
</script>

<template>
  <div
    ref="zone" class="zone" :class="{ on: anchor, aims, button: !aims, drawn, idle: !anchor, waiting }"
    :role="aims ? undefined : 'button'" :aria-label="aims ? undefined : launchLabel(launch)" :title="aims ? undefined : launchLabel(launch)"
    :style="{ '--power': power }"
    @pointerdown.prevent="down" @pointermove="move" @pointerup="up" @pointercancel="up"
  >
    <div class="pin">
      <svg aria-hidden="true">
        <circle class="socket" :cx="at[0]" :cy="at[1]" :r="REACH * 0.8" />
        <circle class="dead" :cx="at[0]" :cy="at[1]" :r="DEAD" />
        <circle
          v-if="charges && drawn" class="charge" :cx="at[0]" :cy="at[1]" :r="REACH * 0.8"
          pathLength="1" :stroke-dasharray="`${power} 1`" :transform="`rotate(-90 ${at[0]} ${at[1]})`"
        />
        <g class="flight">
          <circle v-for="([x, y], i) in dots" :key="i" :cx="x" :cy="y" :r="i === dots.length - 1 ? 5 : 2.2" />
        </g>
        <template v-if="anchor && mode === 'aim'">
          <line v-for="([x, y], i) in prongs" :key="i" class="band" :x1="x" :y1="y" :x2="pouch[0]" :y2="pouch[1]" />
          <circle v-for="([x, y], i) in prongs" :key="`p${i}`" class="prong" :cx="x" :cy="y" r="4" />
        </template>
      </svg>
      <span class="knob" :style="{ left: `${pouch[0]}px`, top: `${pouch[1]}px` }"><img class="glyph" :src="launchIcon(launch)" alt="" /></span>
    </div>
  </div>
</template>

<style scoped>
.zone { --morph: 260ms cubic-bezier(0.3, 1.4, 0.5, 1); --tension: color-mix(in srgb, var(--c-title) calc(var(--power) * 100%), var(--c-orange)); width: var(--sling); height: var(--sling); touch-action: none; }
.pin { position: absolute; inset: 0; pointer-events: none; }
.pin svg { width: 100%; height: 100%; overflow: visible; }
/* At rest, the anchor (0, 0) waits in the middle. */
.idle .pin { translate: calc(var(--sling) / 2) calc(var(--sling) / 2); }
/* The socket, as the joystick's: the original touch bar's translucent white. */
.socket {
  fill: var(--c-touch); stroke: var(--c-touch-edge); stroke-width: 2; opacity: 0.7; filter: drop-shadow(var(--touch-shadow));
  transform-box: fill-box; transform-origin: center; transition: opacity var(--dur), scale var(--morph);
}
.on .socket { opacity: 1; }
.dead { fill: none; stroke: var(--c-touch-edge); stroke-width: 1.5; stroke-dasharray: 3 4; opacity: 0; }
.on.aims .dead { opacity: 0.8; }
.charge { fill: none; stroke: var(--tension); stroke-width: 6; stroke-linecap: round; }
/* The flight, in the jump arrows' blue on the HUD's border; faint at rest. */
.flight circle { fill: var(--c-jump); stroke: var(--c-hud-border); stroke-width: 1.5; }
.flight { opacity: 0.55; transition: opacity var(--dur); }
.drawn .flight { opacity: 1; }
.band { stroke: var(--tension); stroke-width: calc(5px - 2.5px * var(--power)); stroke-linecap: round; filter: drop-shadow(0 1px 1px rgb(0 0 0 / 0.4)); }
.on:not(.drawn) .band { stroke: var(--c-touch-edge); }
.prong { fill: var(--c-hud-border); }
/* The pouch: the joystick's knob, orange once drawn. */
.knob {
  --k: 40px;
  position: absolute; width: var(--k); height: var(--k); translate: -50% -50%; border-radius: 50%; pointer-events: none;
  display: grid; place-items: center; overflow: hidden;
  border: 2px solid var(--c-touch-edge); background: radial-gradient(circle at 40% 35%, white, var(--c-touch-knob));
  box-shadow: var(--touch-shadow); transition: width var(--morph), height var(--morph), scale var(--dur), background-color var(--dur);
}
.drawn .knob { background: radial-gradient(circle at 40% 35%, white, var(--tension)); }
/* A weapon that doesn't aim: the socket shrinks away and the knob grows into a
   launch button, as the weapon and jump buttons (TouchControls.vue .ctl). */
.button .socket { scale: 0; opacity: 0; }
.button .knob { --k: var(--fire); border-width: 1px; background: var(--c-touch-solid); }
.button.on .knob { background: var(--c-touch-on); scale: 0.94; }
/* What pressing it does (launch.ts), drawn in the game's GUI style; it gives
   a little under the thumb and springs back. */
.glyph {
  width: 74%; height: 74%; opacity: 0; scale: 0.6; pointer-events: none;
  transition: opacity var(--morph), scale var(--morph);
}
.button .glyph { opacity: 1; scale: 1; }
.waiting .glyph { opacity: 0.4; } /* no target picked yet */
.button.on .glyph { scale: 0.86; transition-duration: 90ms; }
</style>
