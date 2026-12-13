<script setup lang="ts">
// The engine's weapons menu (interface/weapon_menu.cpp) in HTML: a box of
// weapons, one row per category, and a box of tools, one column per category,
// sliding in from the left. Each weapon is a button (click, tap, Enter, or a
// gamepad's spatial navigation): its icon, its ammo (∞ for unlimited), an
// hourglass and the turns left before it comes, greyed when it can't be taken.
// The engine keeps the logic: it opens and closes the menu (right click,
// keys, the bar's weapon) and takes the pick (pick-weapon). A press anywhere
// else closes it, and goes no further (no shot, aim or walk), unless it is on
// a character, whom the engine lets the player pick with the menu open.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import Hourglass from './Hourglass.vue'
import { hud, menuGrid } from './hud'
import type { MenuWeapon } from '../engine/bridge'
import { command } from '../engine/session'
import { flowOf } from '../touch/launch'
import { onCharacter, swallow } from '../input/field'
import { art, catalog } from '../store'
import { t } from '../i18n'

const open = computed(() => (hud.menu.open ? hud.menu : null))
const grid = computed(() => menuGrid(open.value?.weapons ?? []))
const icon = (id: string) => catalog.value?.weaponIcons[id]
const usable = (w: MenuWeapon) => !!open.value?.usable && w.ammo !== 0
const label = (w: MenuWeapon) =>
  `${w.name}, ${w.ammo === -1 ? t('(unlimited)') : w.ammo === 0 && w.wait != null ? `${w.ammo} (${w.wait})` : w.ammo}`

function pick(w: MenuWeapon) {
  if (!usable(w)) return
  command({ type: 'pick-weapon', id: w.id })
  ;(document.getElementById('canvas') as HTMLCanvasElement | null)?.focus() // the keys go back to the game
}
function close() {
  command({ type: 'close-weapons-menu' })
  ;(document.getElementById('canvas') as HTMLCanvasElement | null)?.focus()
}

// Outside: the battlefield's press is the menu's, not the engine's, but for a
// character to pick (the target weapons would take it as their target); the
// page's own controls still work, but for those that toggle the menu
// (data-weapons-toggle) and a right click (it toggles it too).
const root = ref<HTMLElement>()
function outside(e: PointerEvent) {
  const el = e.target as Element
  if (!open.value || root.value?.contains(el) || el.closest?.('[data-weapons-toggle]')) return
  const field = el.id === 'canvas'
  if (!field && e.button === 2) return
  if (field && !flowOf(hud.bar?.weapon).target && onCharacter(e.clientX, e.clientY)) return
  close()
  if (field) swallow(e)
}
onMounted(() => addEventListener('pointerdown', outside, { capture: true }))
onBeforeUnmount(() => removeEventListener('pointerdown', outside, { capture: true }))
</script>

<template>
  <Transition name="slide">
    <div v-if="open" ref="root" class="weapons-menu" role="dialog" :aria-label="t('Weapons')" @keydown.esc.stop.prevent="close" @contextmenu.prevent="close">
      <div class="track">
        <div class="box weapons" role="group">
          <div v-for="(row, r) in grid.rows" :key="r" class="row">
            <button
              v-for="w in row" :key="w.id" type="button" class="item" :class="{ waiting: w.ammo === 0 && w.wait != null, spent: w.ammo === 0 && w.wait == null }"
              :disabled="!usable(w)" :aria-label="label(w)" :title="w.name" :aria-current="w.id === open.current || undefined" @click="pick(w)"
            >
              <img v-if="icon(w.id)" :src="art(icon(w.id)!)" alt="" draggable="false" />
              <Hourglass v-if="w.ammo === 0 && w.wait != null" class="wait-glass" :left="1" :total="2" :emergency="false" />
              <span v-if="w.ammo === 0 && w.wait != null" class="wait">{{ w.wait }}</span>
              <span v-else-if="w.ammo !== 0" class="ammo">{{ w.ammo === -1 ? '∞' : w.ammo }}</span>
            </button>
          </div>
        </div>
        <div class="box tools" role="group">
          <div v-for="(col, c) in grid.tools" :key="c" class="col">
            <button
              v-for="w in col" :key="w.id" type="button" class="item" :class="{ waiting: w.ammo === 0 && w.wait != null, spent: w.ammo === 0 && w.wait == null }"
              :disabled="!usable(w)" :aria-label="label(w)" :title="w.name" :aria-current="w.id === open.current || undefined" @click="pick(w)"
            >
              <img v-if="icon(w.id)" :src="art(icon(w.id)!)" alt="" draggable="false" />
              <Hourglass v-if="w.ammo === 0 && w.wait != null" class="wait-glass" :left="1" :total="2" :emergency="false" />
              <span v-if="w.ammo === 0 && w.wait != null" class="wait">{{ w.wait }}</span>
              <span v-else-if="w.ammo !== 0" class="ammo">{{ w.ammo === -1 ? '∞' : w.ammo }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
/* graphism.xml: weapons box 290 × 235, tools box 100 × 235, 10 apart; icons
   every 45 px (MAX_ICON_SIZE), the first centered at (30, 25); --mu is one
   engine pixel here, as large as fits between the top controls and the HUD. */
.weapons-menu {
  --top: calc(var(--safe-t) + 8px + max(36px, var(--hit)) + 8px); /* under the pause button row */
  --bottom: calc(var(--hud-clear, 0px) + 8px);
  --left: calc(var(--safe-l) + 8px); /* at the screen's edge, as the engine's */
  --mu: max(0.7px, min(1.8px, (100vw - var(--safe-l) - var(--safe-r) - 16px) / 404, (100vh - var(--top) - var(--bottom)) / 239));
  position: fixed; z-index: var(--z-touch); left: var(--left);
  bottom: max(var(--bottom), (100% - var(--top) - var(--bottom) - 239 * var(--mu)) / 2 + var(--bottom));
  padding: calc(2 * var(--mu));
  user-select: none; -webkit-user-select: none;
  font-family: var(--font); font-weight: var(--bold); line-height: 1;
}
.track { display: flex; gap: calc(10 * var(--mu)); }
.box {
  position: relative; height: calc(235 * var(--mu));
  border: calc(2 * var(--mu)) solid rgb(255 255 255 / 0.93); border-radius: calc(15 * var(--mu));
  box-shadow: 0 0 0 max(1px, calc(1 * var(--mu))) rgb(152 152 152 / 0.9);
  background: linear-gradient(rgb(255 255 255 / 0.64) calc(15 * var(--mu)), rgb(255 255 255 / 0.51) calc(16 * var(--mu)));
  padding: calc(0.5 * var(--mu)) 0 0 calc(5.5 * var(--mu));
}
.weapons { width: calc(290 * var(--mu)); }
.tools { width: calc(100 * var(--mu)); display: flex; }
.row { display: flex; height: calc(45 * var(--mu)); }
.col { display: flex; flex-direction: column; width: calc(45 * var(--mu)); }

.item {
  all: unset; box-sizing: border-box; position: relative; display: grid; place-items: center;
  width: calc(45 * var(--mu)); height: calc(45 * var(--mu)); cursor: pointer; touch-action: manipulation;
}
.item img {
  width: calc(48 * var(--mu)); height: calc(48 * var(--mu)); object-fit: contain; pointer-events: none;
  scale: 0.7; transition: scale 150ms;  /* DEFAULT_ICON_SCALE, ICON_ZOOM_TIME */
}
.item:not(:disabled):hover img, .item:focus-visible img { scale: 1.1; } /* MAX_ICON_SCALE */
.item:focus-visible { outline: var(--border) solid var(--c-title); outline-offset: -2px; border-radius: calc(8 * var(--mu)); }
.item:disabled { cursor: default; }
.item.spent img { opacity: 0.3; }
/* The ammo at the icon's bottom left: FONT_MEDIUM bold, dark_gray_color. */
.ammo { position: absolute; left: calc(6 * var(--mu)); bottom: calc(1 * var(--mu)); font-size: calc(16 * var(--mu)); color: rgb(64 64 64); pointer-events: none; }
.wait-glass { position: absolute; left: calc(5 * var(--mu)); bottom: calc(1 * var(--mu)); width: calc(20 * var(--mu)); height: calc(22 * var(--mu)); animation: turn 2.9s steps(29) infinite; }
.wait { position: absolute; left: calc(24 * var(--mu)); bottom: calc(1 * var(--mu)); font-size: calc(12 * var(--mu)); color: rgb(170 170 170); } /* dark_red_color is grey */
@keyframes turn { 0%, 80% { rotate: 0deg; } 100% { rotate: 180deg; } }

/* ICONS_DRAW_TIME: the boxes slide in from the screen's left edge in 400 ms. */
.slide-enter-active, .slide-leave-active { transition: translate 400ms ease-out; }
.slide-enter-from, .slide-leave-to { translate: calc(-100% - var(--left)) 0; }
@media (prefers-reduced-motion: reduce) {
  .slide-enter-active, .slide-leave-active, .wait-glass { transition: none; animation: none; }
}
</style>
