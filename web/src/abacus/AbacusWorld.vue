<script setup lang="ts">
// The world of the Abacus quality: the ground as text, a character for
// whatever stands in it (world.ts), names and health over the fighters.
// Written straight to the DOM each frame, as the other overlays.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { game } from '../engine/session'
import { character, F, LABEL, lastFrame, view } from '../hud/frame'
import { energyColor, hud } from '../hud/hud'
import { teamOrder } from '../store'
import { COLORS, DEAD, FIGHTER, THINGS, groundText, teamLook } from './glyphs'
import { Glider, MARGIN, fitCells, onText, type TextFrame } from './world'

const world = ref<HTMLElement>(), ground = ref<HTMLElement>(), water = ref<HTMLElement>()
const HEALTH = 5 // beads over a fighter
// Aiming needs more than cells can tell: the angle, up positive
const angle = computed(() => game.turn?.mine && game.turn.aim ? Math.round(-game.turn.aim[2]) : null)

type Unit = { el: HTMLElement; glyph: HTMLElement; tag: HTMLElement | null; kind: number; glider: Glider; seen: number; look: string }
const units = new Map<number, Unit>()
let camera: Glider, sea: Glider, soil: Glider
let cell = [0, 0], tick = 0, waves = ''

function make(kind: number): Unit {
  const el = document.createElement('div'), glyph = document.createElement('b')
  el.className = `unit${kind === FIGHTER ? ' fighter' : ''}`
  el.append(glyph)
  let tag: HTMLElement | null = null
  if (kind === FIGHTER) { tag = document.createElement('span'); tag.className = 'tag'; el.append(tag) }
  world.value!.append(el)
  return { el, glyph, tag, kind, glider: new Glider(el.style), seen: 0, look: '' }
}

function dress(u: Unit, detail: number) {
  if (u.kind !== FIGHTER) {
    if (u.look) return
    const [glyph, color] = THINGS[u.kind] ?? THINGS[THINGS.length - 1]
    u.look = u.glyph.textContent = glyph
    if (color) u.glyph.style.color = color
    return
  }
  const index = detail % 1000, active = detail >= 1000 && detail < 2000, dead = detail >= 2000
  const label = hud.labels[index]
  if (!label) return
  const c = lastFrame && index < lastFrame[F.characters] ? character(lastFrame, index) : null
  const share = c ? Math.max(0, Math.min(1, c.energy / (hud.bar?.maxEnergy || 100))) : 1
  const beads = Math.ceil(share * HEALTH), flags = dead ? 0 : c?.flags ?? 0
  const look = [label.team, active, dead, beads, flags & (LABEL.name | LABEL.bar | LABEL.lost), flags & LABEL.lost ? c!.lost : 0].join()
  if (look === u.look) return
  u.look = look
  const [glyph, color] = teamLook(teamOrder(label.team))
  u.glyph.textContent = dead ? DEAD : glyph
  u.el.style.setProperty('--team', color)
  u.el.classList.toggle('active', active)
  const line = (text: string, tint: string, name = '') => { const s = document.createElement('i'); s.className = name; s.textContent = text; s.style.color = tint; return s }
  u.tag!.replaceChildren(
    ...(flags & LABEL.lost ? [line(String(c!.lost), COLORS.danger)] : []),
    ...(flags & LABEL.name ? [line(label.name, color)] : []),
    ...(flags & LABEL.bar ? [line('●'.repeat(beads) + '○'.repeat(HEALTH - beads), energyColor(share * 100), 'health')] : []))
}

function update(f: TextFrame) {
  const el = world.value
  if (!el || !lastFrame) return
  const now = performance.now(), w = f.w * view.scale, h = f.h * view.scale
  const cut = w !== cell[0] || h !== cell[1] // the zoom, the screen: the cells' size
  if (cut) {
    cell = [w, h]
    fitCells(el, w, h)
    el.style.setProperty('--cw', `${w}px`)
    el.style.setProperty('--ch', `${h}px`)
  }
  camera.to(-(f.left + MARGIN), -(f.top + MARGIN), w, h, now, cut)
  if (f.cells) {
    const text = groundText(f.cells, f.cols)
    if (ground.value!.textContent !== text) ground.value!.textContent = text
    soil.to(f.left, f.top, w, h, now, true) // (where it is in the world: only the layer glides)
  }
  water.value!.hidden = f.water < 0
  if (f.water >= 0) {
    // Over the world's width, and down past the view
    const cols = Math.ceil(lastFrame[F.worldW] / (f.w / lastFrame[F.zoom])) + 2 * f.cols
    const rows = Math.max(0, Math.min(f.rows + 4, f.top + f.rows - f.water + 4)), size = `${cols},${rows}`
    if (size !== waves) {
      waves = size
      water.value!.textContent = Array.from({ length: rows }, (_, r) => (r ? (r % 2 ? '  ~ ' : '~   ') : '~-~~').repeat(Math.ceil(cols / 4))).join('\n')
    }
    sea.to(-f.cols, f.water, w, h, now, cut)
  }
  tick++
  for (let i = 0; i < f.things.length; i += 5) {
    const [id, kind, column, row, detail] = f.things.subarray(i, i + 5)
    let u = units.get(id)
    if (u && u.kind !== kind) { u.el.remove(); u = undefined }
    if (!u) units.set(id, (u = make(kind)))
    u.seen = tick
    dress(u, detail)
    u.glider.to(column, row, w, h, now, cut)
  }
  for (const [id, u] of units) if (u.seen !== tick) { u.el.remove(); units.delete(id) }
}

let off = () => {}
onMounted(() => {
  camera = new Glider(world.value!.style)
  soil = new Glider(ground.value!.style)
  sea = new Glider(water.value!.style)
  off = onText(update)
})
onBeforeUnmount(() => off())
</script>

<template>
  <div class="abacus-world" aria-hidden="true">
    <div ref="world" class="layer">
      <pre ref="ground" class="ground" />
      <pre ref="water" class="water" hidden />
    </div>
    <p v-if="angle !== null" class="angle">∠{{ angle }}°</p>
  </div>
</template>

<style scoped>
.abacus-world { position: fixed; inset: 0; z-index: 1; overflow: hidden; pointer-events: none; background: #000; color: #fff; font-family: monospace; contain: strict; }
.layer { position: absolute; left: 0; top: 0; will-change: transform; white-space: pre; font-variant-ligatures: none; }
pre { position: absolute; left: 0; top: 0; margin: 0; font: inherit; line-height: inherit; }
.ground { color: #a8a8a8; }
.water { color: v-bind('COLORS.water'); background: #000; z-index: 1; }
.layer :deep(.unit) { position: absolute; left: 0; top: 0; width: var(--cw); height: var(--ch); will-change: transform; }
.layer :deep(.unit > b) { display: grid; place-items: center; width: var(--cw); height: var(--ch); letter-spacing: 0; }
.layer :deep(.fighter) { z-index: 3; }
.layer :deep(.fighter > b) { color: var(--team); }
/* The one who plays: inverse video */
.layer :deep(.fighter.active) { z-index: 4; }
.layer :deep(.fighter.active > b) { background: var(--team); color: #000; }
.layer :deep(.tag) { position: absolute; bottom: 100%; left: 50%; translate: -50% 0; display: grid; justify-items: center; font-size: 12px; line-height: 13px; letter-spacing: 0; }
.layer :deep(.tag i) { font-style: normal; background: #000; }
.layer :deep(.health) { filter: brightness(1.7); } /* (the bars' colours, made for white: theme.css) */
.angle { position: absolute; top: calc(var(--safe-t) + 16px); left: calc(var(--safe-l) + 64px); margin: 0; padding: 0 0.5em; background: #000; font-size: 16px; }
</style>
