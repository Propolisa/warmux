<script setup lang="ts">
// The engine's bottom bar (interface/interface.cpp), drawn in HTML and SVG so
// it stays sharp and reflows: the playing character (team flag, name, energy,
// team, head commander), the weapon (stock, icon, name), the turn timer, the
// hourglass and the game clock, the wind, and every team's energy. Hidden by
// F9 or while walking, it slides down and the small panel (wind and timer)
// rises, as the engine's does; on a touch screen it comes back once the
// character rests, and a tap on the small panel brings it back. There, it
// moves to the top while the view is zoomed out over the map's bottom edge
// (hud.ts barOnTop), at a calm moment. Its clicks are the engine's (hud-click).
// In replays the replay toolbar (Interface::DrawReplayInfo) takes its place:
// play/pause, stop, the progress bar (a click skips 30 s, a long one 60 s),
// the clocks, the wind (a click shows the normal bar, whose wind brings the
// toolbar back), slower, faster and the speed.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Hourglass from './Hourglass.vue'
import ReplayIcon from './ReplayIcon.vue'
import { barOnTop, energyColor, hud, publishRect, windColor } from './hud'
import { F, LABEL, character, onFrame, view } from './frame'
import { command, game } from '../engine/session'
import { art, catalog } from '../store'
import { t } from '../i18n'

const bar = computed(() => hud.bar)
const time = computed(() => hud.time)
const flag = (id: string, dead: boolean) =>
  (!dead && catalog.value?.teams.find((t) => t.id === id)?.flag) || art(`team/${id}/${dead ? 'dead' : 'flag'}.png`)
const weaponIcon = computed(() => bar.value && catalog.value?.weaponIcons[bar.value.weapon])
const percent = computed(() => (bar.value ? Math.max(0, Math.min(100, (100 * bar.value.energy) / Math.max(1, bar.value.maxEnergy))) : 0))
const stock = computed(() => (bar.value?.ammo === -1 ? t('(unlimited)') : `${t('Stock:')}${bar.value?.ammo ?? 0}`))
const wind = computed(() => bar.value?.wind ?? 0)
const replay = computed(() => hud.replay)
const toolbar = computed(() => !!replay.value?.toolbar)
type ReplayAction = 'play' | 'stop' | 'skip' | 'skip-long' | 'slower' | 'faster' | 'bar'
const rp = (action: ReplayAction) => command({ type: 'replay', action })

// Layout: one row like the original where it fits, else two rows (portrait).
const barBox = ref<HTMLElement>()
const smallBox = ref<HTMLElement>()
const stacked = ref(false)
const teamCount = computed(() => Math.max(1, bar.value?.teams.length ?? 2))
function layout() {
  const el = barBox.value
  if (!el) return
  const panel = el.firstElementChild
  const u = (panel && parseFloat(getComputedStyle(panel).borderTopLeftRadius) / 15) || 1 // its radius is 15 engine pixels
  // character ≥ 140 + weapon ~140 + clock 64 + wind 86 + teams + borders, in engine pixels
  const need = toolbar.value ? 615 : 140 + 140 + 64 + 86 + Math.min(174, teamCount.value * 30 + 8) + 6
  stacked.value = el.clientWidth / u < need
}

// The rectangle the HUD takes, for the touch controls (--hud-*) and the
// strength bar: the bar's place, shown or not, so that hiding it moves nothing.
function measure() {
  const box = barBox.value
  const app = document.getElementById('app')?.getBoundingClientRect()
  if (!box || !app || !bar.value) return publishRect({ left: 0, top: 0, width: 0, height: 0 }, app?.height ?? 0)
  const r = box.getBoundingClientRect()
  publishRect({ left: r.left - app.left, top: r.top - app.top, width: r.width, height: r.height }, app.height)
  const canvas = document.getElementById('canvas')?.getBoundingClientRect()
  if (canvas?.height) command({ type: 'hud-rect', bottom: Math.max(0, Math.min(1, (canvas.bottom - r.top) / canvas.height)) })
}
let observer: ResizeObserver | undefined
const refresh = () => { layout(); measure() }
onMounted(() => {
  observer = new ResizeObserver(refresh)
  addEventListener('resize', refresh)
})
onBeforeUnmount(() => {
  observer?.disconnect()
  removeEventListener('resize', refresh)
  publishRect({ left: 0, top: 0, width: 0, height: 0 }, 0)
})
watch(() => [bar.value?.shown, !!bar.value, teamCount.value, game.phase, toolbar.value, hud.top], () => nextTick(refresh))

// Touch screens (the last press a finger's): the view decides where the bar
// sits, and the bar comes back once the character has rested a second and
// the view is calm after walking, a jump or a shot hid it (the engine shows
// it again on a mouse's motion only).
const touch = ref(matchMedia('(pointer: coarse)').matches)
let pressed = 0, still = 0, rest = 0, shownAt = 0
const onDown = (e: PointerEvent) => { touch.value = e.pointerType === 'touch'; pressed++ }
const onUp = () => { pressed = Math.max(0, pressed - 1) }
let camera = '', active = ''
const offFrame = onFrame((d) => {
  const now = performance.now()
  const cam = `${Math.round(d[F.worldX] / 2)} ${Math.round(d[F.worldY] / 2)} ${d[F.zoom].toFixed(3)}`
  if (cam !== camera || pressed || d[F.strength] > 0) still = now // the view moves, a finger is down, a shot charges
  camera = cam
  let me = ''
  for (let i = 0; i < d[F.characters]; i++) {
    const c = character(d, i)
    if (c.flags & LABEL.active) me = `${Math.round(d[F.worldX] + c.x / d[F.zoom])} ${Math.round(d[F.worldY] + c.y / d[F.zoom])}`
  }
  if (me !== active) rest = now
  active = me
  if (!touch.value || game.watching) return void (hud.top = false)
  const top = barOnTop(hud.top, view.top + (d[F.worldH] - d[F.worldY]) * d[F.zoom] * view.scale, innerHeight, d[F.zoom], d[F.zoomMin])
  if (top !== hud.top && now - still > 600) hud.top = top // at a calm moment only: not while the camera follows a shot
  if (bar.value?.shown === false && !hud.hidden && game.turn && now - rest > 1000 && now - still > 600 && now - shownAt > 1500) show()
})
function show() {
  shownAt = performance.now()
  hud.hidden = false
  if (bar.value?.shown === false) for (const pressed of [true, false]) command({ type: 'key', action: 'toggle_interface', pressed })
}
onMounted(() => {
  addEventListener('pointerdown', onDown, { capture: true, passive: true })
  addEventListener('pointerup', onUp, { capture: true, passive: true })
  addEventListener('pointercancel', onUp, { capture: true, passive: true })
})
onBeforeUnmount(() => {
  offFrame()
  hud.top = false
  removeEventListener('pointerdown', onDown, { capture: true })
  removeEventListener('pointerup', onUp, { capture: true })
  removeEventListener('pointercancel', onUp, { capture: true })
})
watch(barBox, (el) => { if (el) { observer?.observe(el); nextTick(refresh) } })
watch(smallBox, (el) => { if (el) observer?.observe(el) })

// The touch controls lift above the bar when it leaves them no room beside it
// (game.turn.bar, fractions of the screen): this HUD's size, not the engine's.
watch([() => game.turn, () => hud.rect, () => hud.top], () => {
  if (game.turn) game.turn.bar = [hud.rect.width / Math.max(1, innerWidth), (innerHeight - hud.rect.top) / Math.max(1, innerHeight) * +(!!hud.rect.height && !hud.top)]
}, { immediate: true })

// A press is a click, or a long click once held 600 ms (Mouse::LongClick).
// The replay's progress bar skips (ReplayClick's skip_button).
type Target = 'character' | 'weapon' | 'clock' | 'skip'
const click = (target: Target, long: boolean) => target === 'skip'
  ? rp(long ? 'skip-long' : 'skip')
  : command({ type: long ? 'hud-long-click' : 'hud-click', target })
let hold: { target: Target; timer: number } | null = null
function down(e: PointerEvent, target: Target) {
  if (e.button !== 0) return
  hold = { target, timer: setTimeout(() => { click(target, true); hold = null }, 600) }
}
function up(target: Target) {
  if (hold?.target !== target) return
  clearTimeout(hold.timer)
  hold = null
  click(target, false)
}
function cancel() { if (hold) clearTimeout(hold.timer); hold = null }
// Keyboard activation (Enter, Space): a click.
const key = (e: MouseEvent, target: Target) => { if (e.detail === 0) click(target, false) }
// A right click anywhere opens the weapons menu, as on the battlefield.
const menu = () => command({ type: 'weapons-menu' })
const press = (target: Target) => ({
  onPointerdown: (e: PointerEvent) => down(e, target), onPointerup: () => up(target),
  onPointercancel: cancel, onPointerleave: cancel, onClick: (e: MouseEvent) => key(e, target),
})
</script>

<template>
  <!-- To the top and back: out one way, in the other (hud.top). -->
  <Transition name="move" mode="out-in" :duration="250">
  <div v-if="bar && game.phase !== 'loading'" :key="String(hud.top)" class="hud" :class="{ stacked, top: hud.top }" :style="{ '--n': teamCount }" @contextmenu.prevent="menu">
    <!-- The bar; its box stays put (measured), the panel inside slides. -->
    <div ref="barBox" class="dock">
      <section v-if="replay && toolbar" class="replay panel" :aria-label="t('Replay')">
        <button type="button" class="rbtn play" :aria-label="replay.paused ? t('Play') : t('Pause')" :aria-pressed="!replay.paused" @click="rp('play')">
          <ReplayIcon :kind="replay.paused ? 'play' : 'pause'" />
        </button>
        <button type="button" class="rbtn stop" :aria-label="t('Stop')" @click="rp('stop')"><ReplayIcon kind="stop" /></button>
        <button type="button" class="skip" :aria-label="t('Skip')" v-bind="press('skip')">
          <span class="progress" role="progressbar" :aria-valuenow="Math.round(replay.progress * 100)" aria-valuemin="0" aria-valuemax="100">
            <i :style="{ width: `${replay.progress * 100}%` }" />
          </span>
        </button>
        <button type="button" class="clock" :class="{ emergency: time?.emergency }" :aria-label="t('Pause')" v-bind="press('clock')">
          <span class="turn" :class="{ off: time?.turn == null }" role="timer">{{ time?.turn ?? '' }}</span>
          <Hourglass class="glass" :left="time?.turn ?? 0" :total="time?.total ?? 0" :emergency="!!time?.emergency" />
          <span class="global" role="timer">{{ time?.clock ?? '0:00' }}</span>
        </button>
        <button type="button" class="wind" :aria-label="t('Wind')" :title="`${t('Wind')}: ${wind}`" @click="rp('bar')">
          <img class="leaves" :src="art('interface/whitetheme/wind.png')" alt="" draggable="false" />
          <span class="gauge"><i :style="{ left: `${50 + Math.min(0, wind) / 2}%`, width: `${Math.abs(wind) / 2}%`, background: windColor(wind) }" /></span>
        </button>
        <button type="button" class="rbtn slower" :aria-label="t('Slower')" :disabled="replay.speed <= 1" @click="rp('slower')"><ReplayIcon kind="play" /></button>
        <button type="button" class="rbtn faster" :aria-label="t('Faster')" :disabled="replay.speed >= 8" @click="rp('faster')"><ReplayIcon kind="fast" /></button>
        <span class="speed" role="status">x{{ replay.speed }}</span>
      </section>
      <section v-else class="bar panel" :class="{ down: !bar.shown }" :aria-hidden="!bar.shown" :inert="!bar.shown">
        <button type="button" class="who" :aria-label="`${bar.character}, ${bar.teamName}`" v-bind="press('character')">
          <img class="flag" :src="flag(bar.team, bar.energy === 0)" alt="" draggable="false" />
          <span class="info">
            <span class="name">{{ bar.character }}</span>
            <span class="energy" role="meter" :aria-valuenow="bar.energy" aria-valuemin="0" :aria-valuemax="bar.maxEnergy">
              <i :style="{ width: `${percent}%`, background: energyColor(percent) }" />
              <b>{{ bar.dead ? t('(dead)') : `${bar.energy}%` }}</b>
            </span>
            <span class="team">{{ bar.teamName }}</span>
            <span class="player">{{ t('Head commander') }}: {{ bar.player }}</span>
          </span>
        </button>

        <button type="button" class="weapon" data-weapons-toggle :aria-label="`${t('Weapons')}: ${bar.weaponName}, ${stock}`" :aria-expanded="bar.menu" v-bind="press('weapon')">
          <span class="stock">{{ stock }}</span>
          <img v-if="weaponIcon" class="icon" :src="art(weaponIcon)" alt="" draggable="false" />
          <span class="wname">{{ bar.weaponName }}</span>
        </button>

        <button type="button" class="clock" :class="{ emergency: time?.emergency }" :aria-label="t('Pause')" v-bind="press('clock')">
          <span class="turn" :class="{ off: time?.turn == null }" role="timer">{{ time?.turn ?? '' }}</span>
          <Hourglass class="glass" :left="time?.turn ?? 0" :total="time?.total ?? 0" :emergency="!!time?.emergency" />
          <span class="global" role="timer">{{ time?.clock ?? '0:00' }}</span>
        </button>

        <component
          :is="replay ? 'button' : 'div'" class="wind" :role="replay ? undefined : 'meter'" :aria-label="t('Wind')"
          :aria-valuenow="wind" aria-valuemin="-100" aria-valuemax="100" v-bind="replay ? { type: 'button', onClick: () => rp('bar') } : {}"
        >
          <img class="leaves" :src="art('interface/whitetheme/wind.png')" alt="" draggable="false" />
          <span class="gauge"><i :style="{ left: `${50 + Math.min(0, wind) / 2}%`, width: `${Math.abs(wind) / 2}%`, background: windColor(wind) }" /></span>
        </component>

        <ol class="teams">
          <li
            v-for="tm in bar.teams" :key="tm.id" :class="{ active: tm.active }" :style="{ '--rank': tm.rank }"
            :title="`${tm.name}: ${tm.energy}`" :aria-label="`${tm.name}: ${tm.energy}`"
          >
            <img :src="flag(tm.id, tm.energy === 0)" alt="" draggable="false" />
            <span class="tbar"><i :style="{ height: `${Math.min(100, (100 * tm.energy) / Math.max(1, tm.max))}%`, background: energyColor((100 * tm.energy) / Math.max(1, tm.max)) }" /></span>
          </li>
        </ol>
      </section>
    </div>

    <!-- The small interface (hidden bar): wind and turn timer. -->
    <div ref="smallBox" class="dock small-dock">
      <section class="small panel" :class="{ down: bar.shown }" :aria-hidden="bar.shown" @click="show">
        <span class="gauge"><i :style="{ left: `${50 + Math.min(0, wind) / 2}%`, width: `${Math.abs(wind) / 2}%`, background: windColor(wind) }" /></span>
        <span class="turn" :class="{ emergency: time?.emergency, off: time?.turn == null }" role="timer">{{ time?.turn ?? '' }}</span>
      </section>
    </div>
  </div>
  </Transition>
</template>

<style scoped>
/* One engine pixel of the bar (615 × 79 at --u = 1px): as big as the
   original at its 1280×720-ish frames, never below 1px. */
.hud {
  --u: clamp(1px, min(100vw / 680, 100vh / 470), 2px);
  --ink: rgb(0 0 0);                     /* graphism.xml interface/text_color */
  --side: 4px;                           /* room left on each side */
  user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
  font-family: var(--font); font-weight: var(--bold); color: var(--ink); line-height: 1;
}
/* Phones in landscape: the bar leaves room for the thumbs' controls beside it. */
@media (pointer: coarse) and (orientation: landscape) and (max-height: 520px) {
  .hud { --u: 1px; --side: max(4px, min(190px, (100vw - 520px) / 2)); }
}
@media (orientation: portrait) {
  .hud { --u: clamp(0.9px, 100vw / 440, 1.6px); }
}

.dock {
  position: fixed; z-index: var(--z-touch); bottom: var(--safe-b); left: 50%; translate: -50% 0;
  width: min(calc(615 * var(--u)), 100% - var(--safe-l) - var(--safe-r) - 2 * var(--side));
  pointer-events: none;
}
.small-dock { width: calc(129 * var(--u)); }
/* At the top: under the pause button's row, the panels going up when hidden. */
.top .dock { bottom: auto; top: calc(var(--safe-t) + 16px + max(36px, var(--hit))); }
.top .panel.down { translate: 0 calc(-100% - var(--safe-t) - 24px - max(36px, var(--hit))); }
.top .small { border-bottom: calc(2 * var(--u)) solid rgb(255 255 255 / 0.93); border-radius: calc(15 * var(--u)); }
.move-enter-active .dock, .move-leave-active .dock { transition: translate 250ms ease-in-out; }
.move-enter-from .dock, .move-leave-to .dock { translate: -50% calc(100% + var(--safe-b) + 8px); }
.top.move-enter-from .dock, .top.move-leave-to .dock { translate: -50% calc(-100% - var(--safe-t) - 24px - max(36px, var(--hit))); }

/* The bar's art (not_skin/background_interface.png) and the weapons menu's
   box (whitetheme/box_big.png): translucent white, a lighter band on top, a
   white rim in a thin grey line, round corners. */
.panel {
  position: relative; pointer-events: auto;
  border: calc(2 * var(--u)) solid rgb(255 255 255 / 0.93); border-radius: calc(15 * var(--u));
  box-shadow: 0 0 0 max(1px, calc(1 * var(--u))) rgb(124 124 124 / 0.9);
  background: linear-gradient(rgb(255 255 255 / 0.64) calc(15 * var(--u)), rgb(255 255 255 / 0.51) calc(17 * var(--u)));
  transition: translate 250ms linear, visibility 0s;
}
.panel.down { translate: 0 calc(100% + var(--safe-b) + 4px); visibility: hidden; transition: translate 250ms linear, visibility 0s 250ms; }

.bar {
  height: calc(79 * var(--u)); margin-bottom: max(2px, calc(2 * var(--u)));
  display: grid; align-items: stretch;
  grid-template-columns: minmax(0, 1fr) auto calc(64 * var(--u)) calc(86 * var(--u)) min(calc(174 * var(--u)), calc((var(--n) * 30 + 8) * var(--u)));
  grid-template-areas: 'who weapon clock wind teams';
  font-size: calc(12 * var(--u));  /* Font::FONT_SMALL */
}
button { all: unset; box-sizing: border-box; cursor: pointer; position: relative; touch-action: manipulation; }
button:focus-visible { outline: var(--border) solid var(--c-title); outline-offset: -2px; border-radius: calc(6 * var(--u)); }
img { -webkit-user-drag: none; }

/* --- the character --- */
.who { grid-area: who; display: flex; gap: calc(4 * var(--u)); padding: calc(3 * var(--u)) 0 0 calc(3 * var(--u)); min-width: 0; }
.flag { width: calc(38 * var(--u)); height: calc(38 * var(--u)); object-fit: contain; flex: none; }
.info { display: flex; flex-direction: column; align-items: center; gap: calc(2 * var(--u)); min-width: 0; flex: 1; padding-top: calc(5 * var(--u)); }
.info > span { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.energy {
  position: relative; display: grid; place-items: center;
  width: min(100%, calc(150 * var(--u))); height: calc(15 * var(--u)); flex: none;
  border: 1px solid #000; background: rgb(100 100 100); /* ProgressBar's default border and background */
}
.energy i { position: absolute; inset: 0 auto 0 0; transition: width var(--dur), background-color var(--dur); }
.energy b { position: relative; color: #fff; text-shadow: 0.125ex 0.125ex 0 #000; } /* energy_text_color, shadowed */
.player { font-size: calc(11 * var(--u)); }

/* --- the weapon: stock above the icon, name at its left, at the bottom --- */
.weapon {
  grid-area: weapon; display: grid; grid-template: 'name stock' 1fr 'name icon' auto / minmax(0, auto) calc(48 * var(--u));
  column-gap: calc(2 * var(--u)); padding: calc(4 * var(--u)) calc(4 * var(--u)) calc(4 * var(--u)) 0; max-width: calc(160 * var(--u));
}
.stock { grid-area: stock; justify-self: center; white-space: nowrap; }
.icon { grid-area: icon; width: calc(48 * var(--u)); height: calc(48 * var(--u)); object-fit: contain; }
.wname { grid-area: name; align-self: end; justify-self: end; text-align: right; padding-bottom: calc(2 * var(--u)); overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; max-width: calc(108 * var(--u)); }

/* --- turn timer, hourglass, game clock --- */
.clock { grid-area: clock; display: grid; grid-template-rows: calc(18 * var(--u)) minmax(0, 1fr) calc(23 * var(--u)); justify-items: center; align-items: center; padding: calc(2 * var(--u)) 0 calc(3 * var(--u)); }
.turn { font-size: calc(16 * var(--u)); }  /* FONT_MEDIUM, black; red when time is short */
.emergency .turn, .turn.emergency { color: rgb(255 0 0); }
.turn.off { visibility: hidden; }
.glass { width: calc(26 * var(--u)); height: calc(29 * var(--u)); }
.global { font-size: calc(24 * var(--u)); color: rgb(128 128 128); } /* FONT_BIG, global_clock_text_color */

/* --- the wind: leaves over its gauge (whitetheme/wind.png, wind_indicator.png) --- */
.wind { grid-area: wind; position: relative; }
.leaves { position: absolute; left: calc(3 * var(--u)); top: calc(13 * var(--u)); width: calc(79 * var(--u)); height: calc(48 * var(--u)); pointer-events: none; }
.gauge {
  position: absolute; display: block; width: calc(82 * var(--u)); height: calc(15 * var(--u));
  border: max(1px, calc(1 * var(--u))) solid rgb(8 8 8 / 0.92); border-radius: calc(3 * var(--u));
  background: rgb(255 255 255 / 0.49) linear-gradient(rgb(76 76 76 / 0.76), rgb(76 76 76 / 0.76)) center / max(1px, calc(2 * var(--u))) 100% no-repeat;
  overflow: hidden;
}
.wind .gauge { left: calc(3 * var(--u)); top: calc(46 * var(--u)); }
.gauge i { position: absolute; top: 0; bottom: 0; transition: left var(--dur), width var(--dur); }

/* --- the teams' energy, ranked (TeamEnergy: 13px bars under a third-size flag) --- */
.teams {
  grid-area: teams; position: relative; margin: 0; padding: 0; list-style: none; overflow: hidden;
  --spacing: min(calc(33 * var(--u)), (100% - 4 * var(--u)) / var(--n));
  border-bottom-right-radius: calc(13 * var(--u));
}
.teams li {
  position: absolute; top: 0; bottom: 0; width: calc(26 * var(--u));
  left: calc(var(--rank) * var(--spacing) + var(--spacing) / 2 - 13 * var(--u));
  display: flex; flex-direction: column; align-items: center; transition: left 750ms;  /* MOVE_DURATION */
}
.teams img { width: calc(26 * var(--u)); height: calc(26 * var(--u)); object-fit: contain; flex: none; }
.tbar { position: relative; flex: 1; width: calc(13 * var(--u)); border: 1px solid #fff; border-bottom: 0; background: rgb(153 153 153); }
.tbar i { position: absolute; inset: auto 0 0 0; transition: height 750ms, background-color 750ms; }

/* --- two rows on narrow screens: who + weapon, then clock + wind + teams --- */
.stacked .bar {
  height: auto; grid-template-columns: auto calc(86 * var(--u)) minmax(0, 1fr);
  grid-template-rows: calc(56 * var(--u)) calc(44 * var(--u));
  grid-template-areas: 'who who weapon' 'clock wind teams';
}
.stacked .who { padding-top: calc(4 * var(--u)); }
.stacked .flag { width: calc(32 * var(--u)); height: calc(32 * var(--u)); }
.stacked .info { padding-top: 0; gap: calc(1 * var(--u)); }
.stacked .player { display: none; }
.stacked .weapon { grid-template: 'name stock' auto 'name icon' 1fr / minmax(0, auto) calc(40 * var(--u)); padding-bottom: 0; }
.stacked .icon { width: calc(40 * var(--u)); height: calc(40 * var(--u)); }
.stacked .clock {
  grid-template: none; grid-auto-flow: column; grid-auto-columns: auto; gap: calc(4 * var(--u)); padding: 0 calc(4 * var(--u)) 0 calc(8 * var(--u));
  border-top: 1px solid rgb(255 255 255 / 0.6);
}
.stacked .glass { width: calc(24 * var(--u)); height: calc(28 * var(--u)); }
.stacked .global { font-size: calc(20 * var(--u)); }
.stacked .wind { border-top: 1px solid rgb(255 255 255 / 0.6); }
.stacked .leaves { top: calc(-2 * var(--u)); height: calc(36 * var(--u)); width: calc(60 * var(--u)); left: calc(12 * var(--u)); }
.stacked .wind .gauge { top: calc(22 * var(--u)); }
.stacked .teams { border-top: 1px solid rgb(255 255 255 / 0.6); }
.stacked .teams img { width: calc(18 * var(--u)); height: calc(18 * var(--u)); }

/* --- the small interface: rounded on top, flush with the bottom edge --- */
.small {
  height: calc(32 * var(--u)); border-bottom: 0; border-radius: calc(15 * var(--u)) calc(15 * var(--u)) 0 0;
  transition: translate 100ms linear 1s, visibility 0s 1s;  /* rises a second after the bar went down */
}
.small.down { transition: translate 100ms linear, visibility 0s 100ms; }
.small .gauge { left: calc(7 * var(--u)); top: calc(9 * var(--u)); }
.small .turn { position: absolute; left: calc(96 * var(--u)); top: calc(7 * var(--u)); }

/* --- the replay toolbar (not_skin/background_replay.png, 615 × 79): play at
       10, stop at 72 (64 wide), the progress bar at 149 (128 × 11, from 35
       down), the clocks in the middle, the wind at 343, slower at 433 (49),
       faster at 482 (64), the speed (FONT_HUGE, bold, red) centred at 576 --- */
.replay {
  height: calc(79 * var(--u)); margin-bottom: max(2px, calc(2 * var(--u)));
  display: grid; align-items: stretch;
  grid-template-columns: calc(10 * var(--u)) calc(62 * var(--u)) calc(64 * var(--u)) calc(13 * var(--u)) calc(128 * var(--u))
    minmax(calc(64 * var(--u)), 1fr) calc(86 * var(--u)) calc(4 * var(--u)) calc(49 * var(--u)) calc(64 * var(--u)) calc(64 * var(--u));
  grid-template-areas: '. play stop . skip clock wind . slower faster speed';
  font-size: calc(12 * var(--u));
}
.rbtn { display: grid; place-items: center; padding: calc(11 * var(--u)) calc(4 * var(--u)) calc(12 * var(--u)); }
.rbtn:disabled { cursor: default; filter: saturate(0.35) opacity(0.6); }
.rbtn:not(:disabled):active .ri, .skip:active .progress { translate: 0 calc(1 * var(--u)); }
.play { grid-area: play; padding-right: calc(16 * var(--u)); }
.stop { grid-area: stop; padding: calc(14 * var(--u)) calc(6 * var(--u)) calc(13 * var(--u)); }
.slower { grid-area: slower; padding-inline: calc(4 * var(--u)) calc(1 * var(--u)); }
.faster { grid-area: faster; padding-inline: calc(1 * var(--u)) calc(4 * var(--u)); }
.skip { grid-area: skip; position: relative; }
.progress {
  position: absolute; left: 0; right: 0; top: calc(35 * var(--u)); height: calc(11 * var(--u)); box-sizing: border-box;
  border: max(1px, calc(1 * var(--u))) solid rgb(8 8 8 / 0.92); border-radius: calc(3 * var(--u));
  background: rgb(255 255 255 / 0.49); overflow: hidden;
}
.progress i { position: absolute; inset: 0 auto 0 0; background: rgb(255 0 0); } /* primary_red_color */
.replay .clock { grid-area: clock; grid-template-rows: calc(18 * var(--u)) minmax(0, 1fr) calc(21 * var(--u)); }
.replay .global { font-size: calc(21 * var(--u)); }
.replay .wind { grid-area: wind; }
.speed {
  grid-area: speed; align-self: center; justify-self: center;
  font-size: calc(32 * var(--u)); color: var(--c-orange); text-shadow: 0.08em 0.08em 0 #000; /* FONT_HUGE, bold, shadowed */
}
/* Two rows on narrow screens: the buttons and the progress, then the clocks and the speed */
.stacked .replay {
  height: auto; grid-template-rows: calc(52 * var(--u)) calc(44 * var(--u));
  grid-template-columns: calc(52 * var(--u)) calc(52 * var(--u)) minmax(0, 1fr) calc(44 * var(--u)) calc(56 * var(--u)) calc(60 * var(--u));
  grid-template-areas: 'play stop skip skip slower faster' 'clock clock wind wind speed speed';
}
.stacked .replay .rbtn { padding: calc(6 * var(--u)); }
.stacked .progress { top: calc(20 * var(--u)); left: calc(6 * var(--u)); right: calc(6 * var(--u)); }
.stacked .replay .clock { justify-content: start; }
.stacked .replay .wind { justify-self: center; width: calc(86 * var(--u)); }
.stacked .speed { font-size: calc(26 * var(--u)); }

@media (prefers-reduced-motion: reduce) {
  .panel, .panel.down, .small, .teams li, .tbar i, .move-enter-active .dock, .move-leave-active .dock { transition: none; }
}
</style>
