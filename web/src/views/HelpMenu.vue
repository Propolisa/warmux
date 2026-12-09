<script setup lang="ts">
// HelpMenu (menu/help_menu.cpp). Figure tabs keep the original pictures with
// the original captions as real text at the engine's coordinates (x center,
// y center, width, in the picture's 800×480 pixels). The keyboard figure is
// rebuilt as keycaps; "Touch controls" documents this build's overlay.
import { ref } from 'vue'
import WxMenu from '../components/WxMenu.vue'
import WxTabs from '../components/WxTabs.vue'
import KeyBindings from '../components/KeyBindings.vue'
import { art } from '../store'
import { TOUCH_CONTROLS } from '../controls'

type Caption = [text: string, x: number, y: number, w: number]
const FIGURES: Record<string, { img: string; size: number; captions: Caption[] }> = {
  ingame: { img: 'menu/help_ingame.jpg', size: 32, captions: [
    ['Minimap, more details in another tab', 313, 56, 595],
    ['Interface and touch controls, more details in other tabs', 399, 334, 737],
  ] },
  interface: { img: 'menu/help_interface.png', size: 32, captions: [
    ['Wind strength and direction.\nClick here to switch to touch controls.', 389, 48, 775],
    ['Character name.\nCharacter energy.\nTeam name.', 228, 152, 445],
    ['Teams in decreasing order of total energy', 625, 150, 331],
    ['Current weapon and ammo left, long click to display its help.\nClick to open selection menu.', 238, 392, 474],
    ['Time left in this turn and time elapsed since game start.\nClick to pause', 639, 392, 315],
  ] },
  minimap: { img: 'menu/help_minimap.png', size: 40, captions: [
    ['Area currently displayed', 205, 270, 405],
    ['Position of the characters.\nA circle surrounds the active character.', 610, 335, 375],
    ['Position of bonus boxes or medkits', 207, 400, 405],
  ] },
}

// help_shortkeys.png, as text: keys → original caption.
const SHORTKEYS: [string[], string][] = [
  [['Esc'], 'Quit game'],
  [['Ctrl', 'Esc'], 'Quickly quit game with Ctrl'],
  [['F1', '…', 'F8'], 'Change weapon category'],
  [['F9'], 'Show/hide the interface'],
  [['M'], 'Toggle minimap'],
  [['F10'], 'Toggle fullscreen'],
  [['F11'], 'Configuration menu'],
  [['S'], 'Talk in network battles'],
  [['Tab'], 'Change active character'],
  [['Shift'], 'Smaller aim angle and walk step'],
  [['Space'], 'Weapon: Fire / Bonus box: drop'],
  [['Enter'], 'Jump'],
  [['Shift', 'Enter'], 'High jump'],
  [['Ctrl', 'Enter'], 'Jump backwards'],
  [['←', '→'], 'Move character'],
  [['↑', '↓'], 'Change aim angle'],
  [['PgUp', 'PgDn'], 'Change weapon countdown'],
  [['Ctrl', '←↑↓→'], 'Move camera with mouse or arrows'],
  [['C'], 'Center camera on character'],
  [['Right click'], 'Show weapons menu'],
  [['Left click'], 'On map: select a target'],
  [['Left click'], 'On a character: select it'],
  [['Middle drag'], 'Drag&drop: Move camera'],
  [['Middle click'], 'Center camera on character'],
]

const TABS = [
  { id: 'ingame', label: 'Ingame display' }, { id: 'interface', label: 'Interface' },
  { id: 'touch', label: 'Touch controls' }, { id: 'minimap', label: 'Minimap' },
  { id: 'keyboard', label: 'Keyboard' }, { id: 'controls', label: 'Current controls' },
]
const tab = ref('ingame')
</script>

<template>
  <WxMenu>
    <WxTabs v-model="tab" :tabs="TABS">
      <figure v-if="FIGURES[tab]" class="figure">
        <img :src="art(FIGURES[tab].img)" alt="" />
        <figcaption
          v-for="[text, x, y, w] in FIGURES[tab].captions" :key="text"
          :style="{ left: `${(x / 800) * 100}%`, top: `${(y / 480) * 100}%`, width: `${(w / 800) * 100}%`, fontSize: `${FIGURES[tab].size / 8}cqw` }"
        >{{ text }}</figcaption>
      </figure>

      <ul v-else-if="tab === 'touch'" class="legend">
        <li v-for="c in TOUCH_CONTROLS" :key="c.action">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="c.icon" /></svg>
          <span>{{ c.label }}</span>
        </li>
        <li><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14" /></svg><span>Pause</span></li>
      </ul>

      <dl v-else-if="tab === 'keyboard'" class="shortkeys">
        <template v-for="[keys, text] in SHORTKEYS" :key="text + keys">
          <dt><kbd v-for="k in keys" :key="k">{{ k }}</kbd></dt>
          <dd>{{ text }}</dd>
        </template>
      </dl>

      <KeyBindings v-else />
    </WxTabs>
  </WxMenu>
</template>

<style scoped>
.figure { position: relative; margin: 0 auto; max-width: calc(800 * var(--px)); container-type: inline-size; }
.figure img { width: 100%; height: auto; }
.figure figcaption {
  position: absolute; translate: -50% -50%; text-align: center; white-space: pre-line;
  color: var(--c-text); font-weight: var(--bold); line-height: 1.15;
}
.legend {
  list-style: none; margin: 0; padding: 0; display: grid; gap: var(--gap);
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 14rem), 1fr));
}
.legend li { display: flex; align-items: center; gap: var(--gap); font-weight: var(--bold); }
.legend svg {
  flex: none; width: calc(48 * var(--px)); height: calc(48 * var(--px)); padding: calc(10 * var(--px));
  border-radius: 50%; background: var(--c-touch); border: var(--border) solid var(--c-box-border);
  fill: none; stroke: var(--c-text); stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round;
}
.shortkeys {
  display: grid; grid-template-columns: auto 1fr; gap: var(--margin) var(--gap); align-items: center; margin: 0;
}
.shortkeys dt { display: flex; gap: 4px; justify-content: flex-end; flex-wrap: wrap; }
.shortkeys dd { margin: 0; font-weight: var(--bold); }
</style>
