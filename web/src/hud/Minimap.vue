<script setup lang="ts">
// The minimap (Interface::DrawMapPreview): the ground's preview in its rounded
// box (box_big.png), the water, the bonus boxes, a mini flag per character
// (a circle around the active one) and the camera's rectangle. Sized in
// frame pixels (--fp: CSS px per frame pixel), like the world it maps. The
// terrain comes as an image when the ground redraws it; the markers move each
// frame (no reactivity). A click or tap centres the camera there.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { maskText } from '../abacus/glyphs'
import { fitCells } from '../abacus/world'
import { abacus, art, catalog } from '../store'
import { command } from '../engine/session'
import { hud } from './hud'
import { box, character, F, LABEL, onFrame, onMinimap, view } from './frame'
import { t } from '../i18n'

const terrain = ref<HTMLCanvasElement>()
const markers = ref<HTMLElement>()
const size = ref<[number, number]>([0, 0])
// The Abacus quality's: the terrain as text, a character for CELL frame pixels.
const CELL = [5, 10] as const
const text = ref(''), pre = ref<HTMLElement>()
const fitText = () => { if (pre.value && fp) fitCells(pre.value, CELL[0] * fp, CELL[1] * fp) }
watch(pre, fitText)
const flags = computed(() => hud.labels.map((l) => catalog.value?.teams.find((t) => t.id === l.team)?.flag ?? ''))

let offImage = () => {}, offFrame = () => {}
// Where it is, for the notices at the top to keep clear of it (GameView.vue): --minimap-w, from the
// screen's right edge to its left one, and --minimap-b, its bottom (0 while hidden).
const root = document.documentElement.style
const publish = () => {
  const r = self.value?.getBoundingClientRect()
  const shown = !!r?.width
  root.setProperty('--minimap-w', `${shown ? Math.ceil(innerWidth - r!.left) : 0}px`)
  root.setProperty('--minimap-b', `${shown ? Math.ceil(r!.bottom) : 0}px`)
}
const placed = new ResizeObserver(publish)
onMounted(() => {
  placed.observe(self.value!)
  addEventListener('resize', publish)
  offImage = onMinimap(({ width, height, rgba }) => {
    size.value = [width, height]
    text.value = maskText(rgba, width, height, Math.floor(width / CELL[0]), Math.floor(height / CELL[1]))
    const c = terrain.value!
    c.width = width; c.height = height
    c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0)
  })
  offFrame = onFrame(update)
})
onBeforeUnmount(() => {
  offImage(); offFrame(); placed.disconnect(); removeEventListener('resize', publish)
  root.removeProperty('--minimap-w'); root.removeProperty('--minimap-b')
})

// Marker elements, reused frame to frame: flags (one per character, in order), boxes, then the camera.
const water = ref<HTMLElement>(), camera = ref<HTMLElement>(), ring = ref<HTMLElement>(), self = ref<HTMLElement>()
let boxes: HTMLElement[] = [], fp = 0
function update(d: Float32Array) {
  const root = markers.value
  if (!root || !size.value[0]) return
  // Frame pixels, or fewer when the touch controls on the right reach up to it.
  const room = (hud.controlsTop - 8) / ((8 + size.value[1]) * view.unit)
  const scale = view.unit * Math.max(0.4, Math.min(1, room))
  if (scale !== fp) { self.value!.style.setProperty('--fp', `${(fp = scale)}px`); fitText() }
  const put = (el: HTMLElement, x: number, y: number) => { el.style.transform = `translate(calc(${x} * var(--fp)), calc(${y} * var(--fp)))` }
  const flagEls = root.querySelectorAll<HTMLElement>('.flag')
  ring.value!.hidden = true
  for (let i = 0; i < d[F.characters]; i++) {
    const c = character(d, i), el = flagEls[i]
    if (!el) continue
    el.hidden = !(c.flags & LABEL.minimap)
    if (el.hidden) continue
    put(el, c.mx, c.my)
    if (c.flags & LABEL.active) { ring.value!.hidden = false; put(ring.value!, c.mx, c.my) }
  }
  const n = d[F.boxes]
  while (boxes.length < n) { const el = document.createElement('i'); el.className = 'box'; root.appendChild(el); boxes.push(el) }
  boxes.forEach((el, i) => {
    el.hidden = i >= n
    if (el.hidden) return
    const b = box(d, i)
    put(el, b.mx, b.my)
    el.dataset.kind = b.kind ? 'bonus' : 'medkit'
    el.style.backgroundPositionX = `${(b.frame % 4) * 100 / 3}%`
  })
  water.value!.hidden = d[F.water] < 0
  water.value!.style.top = `calc(${Math.max(0, d[F.water])} * var(--fp))`
  const cam = camera.value!
  put(cam, d[F.camX], d[F.camY])
  cam.style.width = `calc(${d[F.camW]} * var(--fp))`
  cam.style.height = `calc(${d[F.camH]} * var(--fp))`
}
watch(() => hud.labels.length, () => { boxes = []; markers.value?.querySelectorAll('.box').forEach((el) => el.remove()) })

function go(e: PointerEvent) {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
  const [w, h] = size.value
  command({ type: 'minimap', x: Math.round((e.clientX - r.left) / r.width * w), y: Math.round((e.clientY - r.top) / r.height * h) })
}
</script>

<template>
  <div
    v-show="hud.overlay?.minimap && size[0]" ref="self" class="minimap" role="button" data-label-avoid :aria-label="t('Minimap')"
    :style="{ '--w': size[0], '--h': size[1], '--box': `url(${art('interface/whitetheme/box_big.png')})`,
      '--medkit': `url(${art('object/medkit.png')})`, '--bonus': `url(${art('object/bonus_box.png')})` }"
    @pointerdown.prevent="go"
  >
    <canvas v-show="!abacus" ref="terrain" class="terrain" />
    <pre v-if="abacus" ref="pre" class="terrain">{{ text }}</pre>
    <i ref="water" class="water" :style="{ background: hud.overlay?.water ?? 'transparent' }" hidden />
    <div ref="markers" class="markers">
      <img v-for="(src, i) in flags" :key="i" class="flag" :src="src" alt="" draggable="false" hidden />
      <i ref="ring" class="ring" hidden />
      <i ref="camera" class="camera" />
    </div>
  </div>
</template>

<style scoped>
/* Interface::DrawMapPreview: 2 × MARGIN from the frame's top right corner. */
.minimap {
  position: fixed; z-index: 5; /* over the world, under the touch controls (--z-touch) */
  top: max(var(--safe-t), calc(8 * var(--fp))); right: max(var(--safe-r), calc(8 * var(--fp)));
  width: calc(var(--w) * var(--fp)); height: calc(var(--h) * var(--fp));
  overflow: hidden; cursor: pointer; touch-action: none;
  /* the rounded box (GenerateStyledBorder, STYLE_ROUNDED): box_big.png's nine slices */
  border-image: var(--box) 24 20 18 20 fill / calc(24 * var(--fp)) calc(20 * var(--fp)) calc(18 * var(--fp)) calc(20 * var(--fp));
}
.terrain, .water, .markers { position: absolute; inset: 0; width: 100%; height: 100%; }
pre { margin: 0; font-family: monospace; font-weight: normal; }
.water { height: auto; bottom: 0; opacity: calc(200 / 255); }
.markers > * { position: absolute; left: 0; top: 0; }
/* Team mini flags: the flag at half size (38 → 19), centred. */
.flag { width: calc(19 * var(--fp)); height: calc(19 * var(--fp)); margin: calc(-9.5 * var(--fp)) 0 0 calc(-9.5 * var(--fp)); }
/* m_playing_character_preview_color around the active character: radius 19 / 2 + 1 */
.ring {
  width: calc(21 * var(--fp)); height: calc(21 * var(--fp)); margin: calc(-10.5 * var(--fp)) 0 0 calc(-10.5 * var(--fp));
  border: max(1px, var(--fp)) solid rgb(120 120 120 / calc(100 / 255)); border-radius: 50%; box-sizing: border-box;
}
/* camera_preview_color */
.camera { border: max(1px, var(--fp)) solid rgb(120 120 120 / calc(100 / 255)); box-sizing: border-box; }
/* ObjBox::CreateIcon: the box's animation at 0.4 (65 × 102 → 26 × 41), its point at 3/4 down. */
:deep(.box) {
  width: calc(26 * var(--fp)); height: calc(41 * var(--fp)); margin: calc(-30.6 * var(--fp)) 0 0 calc(-13 * var(--fp));
  background: var(--medkit) 0 0 / 400% 100% no-repeat;
}
:deep(.box[data-kind='bonus']) { background-image: var(--bonus); }
</style>
