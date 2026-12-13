<script setup lang="ts">
// What the engine drew over the world besides its bottom bar (web/overlay.cpp):
// the labels over the characters (Character::DrawName, DrawEnergyBar,
// DrawLostEnergy), the minimap, game messages (GameMessages), the network
// chat (Chat), the map's author (Map::DrawAuthorName), the weapon help
// (WeaponHelp), the strength bar (WeaponStrengthBar), the fps counter and the
// network wait.
// Labels follow the world: sized in frame pixels (--fp, CSS px per frame
// pixel) and moved each frame without reactivity. They stay readable at the
// top of the screen: held under its top edge and under the controls and
// panels there (the minimap, the pause and top buttons, the notices:
// [data-label-avoid]) while their character is below them, faded out while
// it is behind them; the game messages, the chat and the author are held
// under them too.
// The rest is screen UI, sized like the HUD (--u).
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { art, catalog } from '../store'
import { energyColor, hud } from './hud'
import { character, F, LABEL, onFrame, view } from './frame'
import { labelShift } from './labels'
import Minimap from './Minimap.vue'
import { game } from '../engine/session'
import { t } from '../i18n'

const root = ref<HTMLElement>()
const labels = ref<HTMLElement>()
const strength = ref<HTMLElement>()
const safeProbe = ref<HTMLElement>()
const messages = ref<HTMLElement>()
const chat = ref<HTMLElement>()
const author = ref<HTMLElement>()
const ov = computed(() => hud.overlay)
const helpIcon = computed(() => {
  const id = ov.value?.help?.id
  const icon = id ? catalog.value?.weaponIcons[id] : undefined
  return icon ? art(icon) : ''
})

let fp = 0, off = () => {}
onMounted(() => { off = onFrame(update) })
onBeforeUnmount(() => off())

// What labels keep clear of, in page px: the safe area's top, and the
// controls' rectangles (refreshed four times a second, not every frame).
let safeTop = 0, avoid: DOMRect[] = [], avoidAt = 0
function obstacles(now: number) {
  if (now - avoidAt < 250) return
  avoidAt = now
  safeTop = safeProbe.value?.getBoundingClientRect().top ?? 0
  avoid = [...document.querySelectorAll('[data-label-avoid]')].map((el) => el.getBoundingClientRect())
    .filter((r) => r.width && r.height).sort((a, b) => a.bottom - b.bottom)
}
// The names' widths (CSS px), measured once per name and size.
const widths = new Map<number, { key: string; w: number }>()
function nameWidth(i: number, el: HTMLElement, name: string) {
  const key = `${name}|${fp}`
  let m = widths.get(i)
  if (m?.key !== key) widths.set(i, (m = { key, w: (el.children[0] as HTMLElement).offsetWidth }))
  return m.w
}
// A list of lines (the messages, the chat, the author), moved down under whatever control
// or panel its text meets.
function keepClear(list: HTMLElement) {
  const was = Number(list.dataset.dy ?? 0)
  const r = [...list.children].map((li) => li.getBoundingClientRect())
  const dy = labelShift(Infinity, Math.min(...r.map((b) => b.top)) - was, Math.max(...r.map((b) => b.bottom)) - was,
    Math.min(...r.map((b) => b.left)), Math.max(...r.map((b) => b.right)), safeTop, avoid)!
  if (dy !== was) { list.dataset.dy = String(dy); list.style.transform = `translateY(${dy}px)` }
}
// WeaponStrengthBar::ComputeValueColor: (242,239,22) to (160,0,0) as it fills.
const strengthColor = (f: number) => `rgb(${242 - 82 * f} ${239 - 239 * f} ${22 - 22 * f})`

function update(d: Float32Array) {
  if (view.scale !== fp) root.value?.style.setProperty('--fp', `${(fp = view.scale)}px`)
  // Labels: one element per character (hud.labels' order), at the head's centre and top.
  const els = labels.value?.children
  const max = hud.bar?.maxEnergy || 100
  obstacles(performance.now())
  for (const list of [messages.value, chat.value, author.value]) if (list?.children.length) keepClear(list)
  if (els) for (let i = 0; i < els.length && i < d[F.characters]; i++) {
    const c = character(d, i), el = els[i] as HTMLElement
    const show = c.flags & (LABEL.name | LABEL.bar | LABEL.lost)
    el.hidden = !show
    if (!show) continue
    const name = c.flags & LABEL.name, bar = c.flags & LABEL.bar, loss = c.flags & LABEL.lost
    el.className = `label${name ? ' has-name' : ''}${bar ? ' has-bar' : ''}${loss ? ' has-lost' : ''}`
    // The label's box (see the CSS below: name, bar and loss above the head).
    const x = view.left + c.x * view.scale, y = view.top + c.y * view.scale, s = view.scale
    const top = y + Math.min(name ? (bar ? -25 : -16) : 0, bar ? -9 : 0, loss ? (name ? -41 : -25) : 0) * s
    const half = Math.max(name ? nameWidth(i, el, hud.labels[i]?.name ?? '') / 2 : 0, 20 * s, loss ? 12 * s : 0)
    const dy = labelShift(y, top, y - 3 * s, x - half, x + half, safeTop, avoid)
    el.style.opacity = dy === null ? '0' : ''
    el.style.transform = `translate(${x}px, ${y + (dy ?? 0)}px)`
    const fill = el.children[1].firstElementChild as HTMLElement
    const percent = Math.max(0, Math.min(100, c.energy / max * 100))
    const width = `${percent}%`
    if (fill.style.width !== width) { fill.style.width = width; fill.style.background = energyColor(percent) }
    const lost = el.children[2] as HTMLElement, text = String(c.lost)
    if (lost.textContent !== text) lost.textContent = text
  }
  // The strength bar while a weapon charges.
  const bar = strength.value
  if (bar) {
    const s = d[F.strength], last = d[F.lastStrength]
    bar.hidden = s < 0
    if (s >= 0) {
      bar.style.setProperty('--s', String(s))
      bar.style.setProperty('--c', strengthColor(s))
      bar.style.setProperty('--last', String(last))
      ;(bar.lastElementChild as HTMLElement).style.visibility = last >= 0 ? 'visible' : 'hidden'
    }
  }
}
</script>

<template>
  <div ref="root" class="world" aria-hidden="false">
    <div ref="labels" class="labels" aria-hidden="true">
      <div v-for="(l, i) in hud.labels" :key="i" class="label" :style="{ '--team': l.color }" hidden>
        <b class="name">{{ l.name }}</b>
        <span class="energy"><i /></span>
        <b class="lost" />
      </div>
    </div>

    <i ref="safeProbe" class="safe-probe" />
    <Minimap />

    <template v-if="ov">
      <ol ref="messages" class="messages" aria-live="polite">
        <li v-for="m in ov.messages" :key="`${m.time}-${m.text}`" :style="{ color: m.color }">{{ m.text }}</li>
      </ol>
      <ol ref="chat" class="chat" aria-live="polite">
        <li v-for="(l, i) in ov.chat" :key="`${i}-${l.text}`" :style="{ color: l.color }">{{ l.text }}</li>
      </ol>
      <ol v-if="ov.author" ref="author" class="author"><li>{{ ov.author[0] }}</li><li>{{ ov.author[1] }}</li></ol>
      <p v-if="ov.fps" class="fps">{{ ov.fps }}</p>
      <p v-if="ov.waiting && !game.away && !game.alone" class="waiting" role="status">{{ ov.waiting }}</p>
      <Transition name="help">
        <div v-if="ov.help" class="help" :style="{ '--bg': `url(${art('interface/not_skin/background_help.png')})` }" role="note">
          <img v-if="helpIcon" :src="helpIcon" alt="" draggable="false" />
          <p>{{ ov.help.text }}</p>
        </div>
      </Transition>
    </template>

    <div ref="strength" class="strength" hidden role="meter" :aria-label="t('Strength')"
      :style="{ '--mark': `url(${art('interface/whitetheme/lastfire.png')})` }">
      <i class="fill" /><i class="mark" />
    </div>
  </div>
</template>

<style scoped>
/* Screen UI at the HUD's scale (GameHud.vue's --u). */
.world {
  --u: clamp(1px, min(100vw / 680, 100vh / 470), 2px);
  --fp: 1px;
  font-family: var(--font); font-weight: var(--bold); line-height: 1;
  user-select: none; -webkit-user-select: none; pointer-events: none;
}
@media (pointer: coarse) and (orientation: landscape) and (max-height: 520px) { .world { --u: 1px; } }
@media (orientation: portrait) { .world { --u: clamp(0.9px, 100vw / 440, 1.6px); } }
.world > * { position: fixed; z-index: 5; } /* over the world, under the controls (--z-touch) */
.world :deep(.minimap) { pointer-events: auto; }
/* Text's shadow: black, one pixel down and right (Text::Init: an eighth of an
   "x"'s width, at least 1, so 1 at these sizes), in frame pixels for labels.
   Not in em on .labels: it would resolve there, at the page's font size. */
.label { text-shadow: var(--fp) var(--fp) 0 #000; }
.messages, .chat, .author, .fps, .waiting { text-shadow: var(--u) var(--u) 0 #000; }

/* --- labels (character.cpp: SPACE 3, HEIGHT_FONT_NAME 13, the energy bar 40 × 6) --- */
.labels { inset: 0; overflow: hidden; }
.label { position: absolute; left: 0; top: 0; will-change: transform; color: var(--team); font-size: calc(12 * var(--fp)); transition: opacity 150ms; }
.safe-probe { top: var(--safe-t); left: 0; width: 0; height: 0; visibility: hidden; }
.label > * { position: absolute; left: 0; translate: -50% 0; white-space: nowrap; display: none; }
.label .name { line-height: calc(13 * var(--fp)); top: calc(-16 * var(--fp)); }
.label.has-bar .name { top: calc(-25 * var(--fp)); }
.label .energy {
  top: calc(-9 * var(--fp)); width: calc(40 * var(--fp)); height: calc(6 * var(--fp));
  box-sizing: border-box; border: max(1px, var(--fp)) solid #000; background: rgb(128 128 128);
}
.label .energy i { display: block; height: 100%; }
.label .lost { line-height: calc(13 * var(--fp)); top: calc(-25 * var(--fp)); }
.label.has-name .lost { top: calc(-41 * var(--fp)); }
.label.has-name .name, .label.has-bar .energy, .label.has-lost .lost { display: block; }

/* --- game messages: FONT_MEDIUM bold, in the team's color, centred from 50 down, 3 apart --- */
.messages {
  top: calc(var(--safe-t) + 50 * var(--u)); left: 50%; translate: -50% 0;
  width: calc(100% - var(--safe-l) - var(--safe-r) - 8 * var(--u));
  margin: 0; padding: 0; list-style: none; text-align: center;
  display: grid; justify-items: center; gap: calc(3 * var(--u)); font-size: calc(16 * var(--u));
}
/* --- the chat: FONT_SMALL bold, in its color, from (25, 130), 15 apart --- */
.chat {
  top: calc(var(--safe-t) + 130 * var(--u)); left: calc(var(--safe-l) + 25 * var(--u)); max-width: 60%;
  margin: 0; padding: 0; list-style: none; font-size: calc(12 * var(--u)); line-height: calc(15 * var(--u));
}
/* --- the map's author: FONT_SMALL bold, white, at (100, 50) for 5 s --- */
.author { top: calc(var(--safe-t) + 50 * var(--u)); left: calc(var(--safe-l) + 100 * var(--u)); margin: 0; padding: 0; list-style: none; color: #fff; font-size: calc(12 * var(--u)); line-height: 1.15; }
/* --- fps: the frame's top right corner, over the minimap --- */
.fps { top: var(--safe-t); right: calc(var(--safe-r) + 4px); margin: 0; color: #fff; font-size: calc(12 * var(--u)); z-index: 6; }
.waiting { top: 50%; left: 50%; translate: -50% -50%; margin: 0; color: #fff; font-size: calc(12 * var(--u)); }

/* --- weapon help: background_help.png 228 × 79, slides down to 10 from the top in 400 ms;
       the icon (48) at 10 from the left, the text (FONT_SMALL, black) centred in the rest --- */
.help {
  top: calc(var(--safe-t) + 10 * var(--u)); left: 50%; translate: -50% 0;
  width: calc(228 * var(--u)); height: calc(79 * var(--u));
  background: var(--bg) center / 100% 100% no-repeat;
  display: grid; grid-template-columns: calc(48 * var(--u)) 1fr; align-items: center;
  padding: 0 calc(5 * var(--u)) 0 calc(10 * var(--u)); box-sizing: border-box; column-gap: calc(5 * var(--u));
}
.help img { width: calc(48 * var(--u)); height: calc(48 * var(--u)); object-fit: contain; }
.help p { margin: 0; color: #000; font-size: calc(12 * var(--u)); font-weight: normal; line-height: 1.1; text-align: center; }
.help-enter-active, .help-leave-active { transition: top 400ms linear; }
.help-enter-from, .help-leave-to { top: calc(-79 * var(--u)); }

/* --- the strength bar (300 × 15) over the HUD: the value from (1, 1), the last
       shot's mark, under the square box (box_little.png: a grey line, a white
       rim, a half-white inside) --- */
.strength {
  bottom: calc(max(var(--hud-clear, 0px), var(--safe-b)) + 4 * var(--u)); left: 50%; translate: -50% 0;
  width: calc(300 * var(--u)); height: calc(15 * var(--u)); box-sizing: border-box;
}
.strength .fill {
  position: absolute; left: calc(1 * var(--u)); top: calc(1 * var(--u)); bottom: calc(1 * var(--u));
  width: calc(var(--s, 0) * 298 * var(--u)); background: var(--c);
}
.strength::after {
  content: ''; position: absolute; inset: 0; border-radius: calc(1 * var(--u));
  border: max(1px, var(--u)) solid rgb(150 150 150 / 0.93);
  box-shadow: inset 0 0 0 max(1px, var(--u)) rgb(255 255 255 / 0.93);
  background: rgb(255 255 255 / 0.55);
}
.strength .mark {
  position: absolute; z-index: 1; top: 50%; left: calc((1 + var(--last, -1) * 298) * var(--u));
  width: calc(5 * var(--u)); height: calc(9 * var(--u)); translate: -50% -50%;
  background: var(--mark) center / 100% 100% no-repeat; image-rendering: pixelated;
}
@media (prefers-reduced-motion: reduce) { .help-enter-active, .help-leave-active { transition: none; } }
</style>
