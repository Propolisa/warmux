<script setup lang="ts">
// HelpMenu (menu/help_menu.cpp). Figure tabs keep the original pictures with
// the original captions as real text at the engine's coordinates (x center,
// y center, width, in the picture's pixels; 800 wide). The keyboard figure is
// rebuilt as keycaps.
// The touch and controller tabs list the web's touch and controller controls
// (their walkthroughs' steps).
import { ref } from 'vue'
import WxMenu from '../components/WxMenu.vue'
import WxTabs from '../components/WxTabs.vue'
import KeyBindings from '../components/KeyBindings.vue'
import { art, settings } from '../store'
import { t } from '../i18n'
import { WALKTHROUGH, padWalkthrough, replayWalkthrough } from '../touch/coach'
type Caption = [text: string, x: number, y: number, w: number]
const FIGURES: Record<string, { img: string; size: number; height?: number; captions: Caption[] }> = {
  game: { img: 'menu/help_team_selection.jpg', size: 24, captions: [
    ['Select number of playing teams', 216, 28, 432],
    ['Change number of players per team', 619, 35, 362],
    ["Click/wheelmouse to change the team.\nYou can't select the same team several times.", 167, 176, 325],
    ['Click to let a player handle the team instead of the AI, and vice versa', 574, 187, 445],
    ['Map author information: name, email, nickname, country', 511, 263, 557],
    ['Click on either side of the central (selected) map or use wheelmouse to change the selected map.', 388, 324, 753],
  ] },
  mode: { img: 'menu/help_game_mode.jpg', size: 24, height: 430, captions: [
    ['Experiment new game rules', 192, 70, 381],
    ['Increase this if you are a slow player', 193, 24, 381],
    ['When a character can be switched', 607, 24, 381],
    ['More energy, more shots needed', 607, 70, 379],
    ['If you like medkits,\nincrease this', 191, 361, 379],
    ['Increase this if you like long games', 191, 407, 381],
    ['Increase this for faster death mode end', 606, 407, 381],
    ["The bigger the faster you'll fall!", 607, 361, 381],
  ] },
  ingame: { img: 'menu/help_ingame.jpg', size: 32, captions: [
    ['Minimap, more details in another tab', 313, 56, 595],
    ['Interface and touch controls, more details in other tabs', 399, 334, 737],
  ] },
  interface: { img: 'menu/help_interface.png', size: 32, captions: [
    ['Wind strength and direction.', 389, 48, 775],
    ['Character name.\nCharacter energy.\nTeam name.', 228, 152, 445],
    ['Teams in decreasing order of total energy', 625, 150, 331],
    ['Current weapon and ammo left, long click to display its help.\nClick to open selection menu.', 238, 392, 474],
    ['Time left in this turn and time elapsed since game start.\nClick to pause', 639, 392, 315],
  ] },
  replay: { img: 'menu/help_replay.png', size: 32, height: 461, captions: [
    ['Switch between classical and replay interface', 415, 37, 707],
    ['Right button to resume/pause replay.\nSquare right button to immediately exit it.', 230, 138, 445],
    ['Change replay speed.\nRight part displays current speed.', 624, 138, 327],
    ['Replay progress bar, not used for precise seeking.\nShort click for a +30s jump, long for +60s jump.', 238, 375, 475],
    ['Current turn time info.\nClick to launch the pause menu.', 640, 375, 315],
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
  { id: 'game', label: 'Game menu' }, { id: 'mode', label: 'Game mode' },
  { id: 'ingame', label: 'Ingame display' }, { id: 'interface', label: 'Interface' },
  { id: 'touch', label: 'Touch controls' }, { id: 'pad', label: 'Controller' }, { id: 'replay', label: 'Replay controls' }, { id: 'minimap', label: 'Minimap' },
  { id: 'keyboard', label: 'Keyboard' }, { id: 'controls', label: 'Current controls' },
]
const tab = ref('game')
const GESTURES = { tap: 'Tap', hold: 'Hold', drag: 'Drag', 'long-press': 'Touch and hold', 'double-tap': 'Double-tap' }
const replayed = ref(false)
</script>

<template>
  <WxMenu wide>
    <WxTabs v-model="tab" :tabs="TABS">
      <figure v-if="FIGURES[tab]" class="figure">
        <img :src="art(FIGURES[tab].img)" alt="" />
        <figcaption
          v-for="[text, x, y, w] in FIGURES[tab].captions" :key="text"
          :style="{ left: `${(x / 800) * 100}%`, top: `${(y / (FIGURES[tab].height ?? 480)) * 100}%`, width: `${(w / 800) * 100}%`, fontSize: `${FIGURES[tab].size / 8}cqw` }"
        >{{ t(text) }}</figcaption>
      </figure>

      <dl v-else-if="tab === 'keyboard'" class="shortkeys">
        <template v-for="[keys, text] in SHORTKEYS" :key="text + keys">
          <dt><kbd v-for="k in keys" :key="k">{{ k }}</kbd></dt>
          <dd>{{ t(text) }}</dd>
        </template>
      </dl>

      <div v-else-if="tab === 'touch' || tab === 'pad'" class="touch">
        <dl v-if="tab === 'touch'" class="shortkeys">
          <template v-for="m in WALKTHROUGH" :key="m.caption">
            <dt><kbd>{{ t(GESTURES[m.gesture]) }}</kbd></dt>
            <dd>{{ t(m.caption) }}</dd>
          </template>
        </dl>
        <dl v-else class="shortkeys">
          <template v-for="m in padWalkthrough(settings.twoSticks)" :key="m.caption">
            <dt><kbd v-for="g in m.glyphs" :key="g" class="pad-glyph" :data-glyph="g">{{ g }}</kbd></dt>
            <dd>{{ t(m.caption) }}</dd>
          </template>
          <dt />
          <dd>{{ t('Menus: D-pad or left stick to move, A to choose, B to go back, LB and RB to change tabs') }}</dd>
        </dl>
        <button type="button" class="wx-input replay" :disabled="replayed" @click="replayWalkthrough(); replayed = true">
          {{ t(replayed ? 'The walkthrough will show in game' : 'Show the walkthrough in game') }}
        </button>
      </div>

      <KeyBindings v-else />
    </WxTabs>
  </WxMenu>
</template>

<style scoped>
.figure { position: relative; margin: 0 auto; max-width: calc(800 * var(--px)); container-type: inline-size; }
.figure img { width: 100%; height: auto; }
.figure figcaption {
  position: absolute; translate: -50% -50%; text-align: center; white-space: pre-line;
  color: var(--c-text); line-height: 1.15;
}
.shortkeys {
  display: grid; grid-template-columns: auto 1fr; gap: var(--margin) var(--gap); align-items: center; margin: 0;
}
.shortkeys dt { display: flex; gap: 4px; justify-content: flex-end; flex-wrap: wrap; }
.shortkeys dd { margin: 0; font-weight: var(--bold); }
.touch { display: grid; gap: var(--gap); justify-items: center; }
.replay { width: auto; padding: 0 var(--gap); }
</style>
