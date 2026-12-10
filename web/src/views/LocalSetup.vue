<script setup lang="ts">
// GameMenu (menu/game_menu.cpp): "Teams - Map" tab (separate tabs on small
// screens) and the "Game" tab (game_mode_editor.cpp); OK starts the game.
import { computed, nextTick, ref, watch } from 'vue'
import WxMenu from '../components/WxMenu.vue'
import WxTabs from '../components/WxTabs.vue'
import WxSpin from '../components/WxSpin.vue'
import TeamBox from '../components/TeamBox.vue'
import WxQuestion from '../components/WxQuestion.vue'
import { addTeam, art, catalog, go, MAX_TEAMS, network, setup } from '../store'
import { play } from '../sound'
import { command, gameMode, live, prepareMap, useEngine } from '../engine/session'
import { language, t } from '../i18n'
import type { GameMode, ModeConfig, WeaponConfig, WeaponSetting } from '../engine/bridge'

const c = computed(() => catalog.value!)
const wide = ref(matchMedia('(min-width: 641px) and (min-height: 480px)').matches)
const TABS = computed(() => wide.value
  ? [{ id: 'teams', label: `${t('Teams')} - ${t('Map')}` }, { id: 'game', label: t('Game') }]
  : [{ id: 'teams', label: t('Teams') }, { id: 'map', label: t('Map') }, { id: 'game', label: t('Game') }])
const tab = ref('teams')

const teamCount = computed({
  get: () => setup.teams.length,
  set: (n: number) => { while (setup.teams.length < n) addTeam(); setup.teams.length = n },
})

// Maps: previews in a row, random map last (map_selection_box.cpp).
const maps = computed(() => [
  ...c.value.maps.map((m) => ({ id: m.id, name: m.name, preview: m.preview, author: [m.author.name, m.author.nickname, m.author.country].filter(Boolean).join(', ') })),
  { id: 'random', name: t('Random map'), preview: art('map/random_map.jpg'), author: t('Choose randomly between the different maps') },
])
const selectedMap = computed(() => maps.value.find((m) => m.id === setup.map) ?? maps.value.at(-1)!)

// Game mode editor: opening the menu or picking a mode loads the mode's
// file (LoadGameMode), whose values stay editable for this game; the engine
// (started in the background) adds saved modes and the weapon settings.
useEngine()
watch(() => setup.map, prepareMap, { immediate: true })
const modes = computed(() => [...new Set([...c.value.gameModes.map((m) => m.id), ...live.gameModes])].filter((id) => id !== 'skin_viewer'))
const fromMode = (m: GameMode) => ({
  rules: m.rules, turnDuration: m.turnDuration, initialEnergy: m.initialEnergy, maxEnergy: m.maxEnergy,
  deathModeDelay: m.deathModeDelay, deathModeDamage: m.deathModeDamage, gravity: m.gravity,
  characterSwitching: m.characterSwitching === 'before_first_action' ? 'before_action' : m.characterSwitching,
})
const mode = ref<ModeConfig | null>(null)
const filename = ref('')
watch([() => setup.mode, () => live.ready, language], async ([id]) => { // the engine translates weapon names
  filename.value = id
  const m = c.value.gameModes.find((g) => g.id === id)
  if (m) setup.rules = fromMode(m) // at once, from the static catalog
  const loaded = await gameMode(id)
  if (!loaded || id !== setup.mode) return
  const { weapons: _, ...rules } = (mode.value = loaded)
  setup.rules = { ...rules, weapons: {} }
}, { immediate: true })
const capitalize = (s: string) => s[0].toUpperCase() + s.slice(1)
function saveMode() {
  if (filename.value) command({ type: 'save-mode', name: filename.value, mode: setup.mode, rules: JSON.parse(JSON.stringify(setup.rules)) })
}

// Weapons (WeaponCfgBox): ammo and the "important" settings; the spin ranges
// follow the mode's value as in the original.
const findStep = (v: number) => (v *= 2) < 11 ? 1 : v < 25 ? 2 : v < 101 ? 5 : v < 251 ? 10 : v < 501 ? 25 : 50
const weaponValue = (w: WeaponConfig, key: string, dflt: number) => setup.rules?.weapons?.[w.id]?.[key] ?? dflt
function setWeaponValue(w: WeaponConfig, key: string, value: number) {
  const weapons = (setup.rules!.weapons ??= {})
  ;(weapons[w.id] ??= {})[key] = value
}
const settingRange = (s: WeaponSetting) => s.bool ? { min: 0, max: 1, step: 1 } : { min: s.min, max: s.value ? 2 * s.value : 10, step: findStep(s.value) }

// Questions of the original (game_mode_editor.cpp WarnBlitz, game_menu.cpp signal_ok).
const question = ref('')
let warnedBlitz = false
watch(() => setup.rules?.rules, (r) => { if (r === 'blitz' && !warnedBlitz) { warnedBlitz = true; question.value = t('The blitz mode does not reset the time between each team turn. A team looses when it has no players left or its time has ran out.') } })
const rules = computed(() => [{ value: 'classic', label: t('Classic') }, { value: 'blitz', label: t('Blitz') }])
const switching = computed(() => [
  { value: 'always', label: t('Always') }, { value: 'within_team', label: t('Within team') },
  { value: 'before_action', label: t('Before action') }, { value: 'never', label: t('Never') },
])

const previews = ref<HTMLElement>()
watch([previews, tab], () => nextTick(() => previews.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ inline: 'center', block: 'nearest' })), { immediate: true })

function start() {
  if (setup.teams.length < 2) return play('error')
  if (new Set(setup.teams.map((t) => t.group)).size < 2) return (question.value = t('Please select a group different from your opponent!'))
  network.value = undefined
  go('game')
}
</script>

<template>
  <WxMenu ok @ok="start">
    <WxTabs v-model="tab" :tabs="TABS">
      <div v-if="tab !== 'game'" class="teams-map">
        <div v-if="tab === 'teams'" class="teams wx-box">
          <WxSpin v-model="teamCount" class="count" :label="t('Number of teams:')" icon="menu/team_number.png" :min="2" :max="MAX_TEAMS" />
          <div class="team-grid">
            <TeamBox v-for="(_t, i) in setup.teams" :key="i" v-model="setup.teams[i]" />
          </div>
        </div>
        <div v-if="tab === 'map' || wide" class="maps wx-box">
          <ul ref="previews" class="previews" role="listbox" :aria-label="t('Map')">
            <li v-for="m in maps" :key="m.id">
              <button type="button" role="option" :aria-selected="m.id === selectedMap.id" :title="m.name" @click="setup.map = m.id">
                <img :src="m.preview ?? ''" :alt="m.name" loading="lazy" />
              </button>
            </li>
          </ul>
          <p class="bold small center">{{ selectedMap.name }}</p>
          <p class="bold small center">{{ selectedMap.author }}</p>
        </div>
      </div>

      <div v-else-if="setup.rules" class="editor">
        <div class="top">
          <div class="modes">
            <p class="title">{{ t('Game mode') }}</p>
            <ul class="wx-list small" role="listbox" :aria-label="t('Game mode')">
              <li v-for="id in modes" :key="id">
                <button type="button" role="option" :aria-selected="setup.mode === id" @click="setup.mode = id">{{ t(capitalize(id)) }}</button>
              </li>
            </ul>
            <input v-model.trim="filename" class="wx-input small" :aria-label="t('Game mode file name')" />
            <button type="button" class="save" :disabled="!live.ready" @click="play('clic'); saveMode()"><img :src="art('menu/save.png')" :alt="t('Save')" :title="t('Save')" /></button>
          </div>
          <div class="settings">
            <p class="title">{{ t('Settings') }}</p>
            <div class="row">
              <WxSpin v-model="setup.rules.rules" :label="t('Rules')" icon="menu/timing_switch.png" :choices="rules" />
              <WxSpin v-model="setup.rules.turnDuration" :label="t('Duration of a turn')" icon="menu/timing_turn.png" :min="10" :max="240" :step="10" />
              <WxSpin v-model="setup.rules.characterSwitching" :label="t('Character switching')" icon="menu/timing_switch.png" :choices="switching" />
              <WxSpin v-model="setup.rules.initialEnergy" :label="t('Initial energy')" icon="menu/init_energy.png" :min="10" :max="500" :step="10" />
              <WxSpin v-model="setup.rules.maxEnergy" :label="t('Max energy')" icon="menu/max_energy.png" :min="10" :max="500" :step="10" />
              <WxSpin v-model="setup.rules.deathModeDelay" :label="t('Duration before death mode')" icon="menu/timing_death.png" :min="200" :max="3000" :step="50" />
              <WxSpin v-model="setup.rules.deathModeDamage" :label="t('Damage per turn during death mode')" icon="menu/death_energy.png" :min="1" :max="20" />
              <WxSpin v-model="setup.rules.gravity" :label="t('Gravity')" icon="menu/gravity.png" :min="10" :max="60" :step="5" />
            </div>
          </div>
        </div>
        <ul v-if="mode" class="weapons" :aria-label="t('Weapons')">
          <li v-for="w in mode.weapons" :key="w.id" class="weapon">
            <div class="who"><img :src="art(c.weaponIcons[w.id] ?? '')" alt="" /><span class="bold small">{{ w.name }}</span></div>
            <WxSpin :model-value="weaponValue(w, 'ammo', w.ammo)" :label="t('Ammos')" icon="menu/sound_effects_enable.png"
                    :min="-1" :max="Math.max(w.ammo, 10)" @update:model-value="setWeaponValue(w, 'ammo', $event as number)" />
            <WxSpin v-for="s in w.settings" :key="s.name" :model-value="weaponValue(w, s.name, s.value)" :label="t(s.name)" icon="menu/i_help.png"
                    v-bind="settingRange(s)" @update:model-value="setWeaponValue(w, s.name, $event as number)" />
          </li>
        </ul>
      </div>
    </WxTabs>
    <WxQuestion v-if="question" :message="question" warning @close="question = ''" />
  </WxMenu>
</template>

<style scoped>
.teams-map { display: flex; flex-direction: column; gap: var(--gap); min-height: 100%; }
.teams { display: flex; gap: var(--gap); align-items: flex-start; flex: 1; border-width: calc(3 * var(--px)); }
.count { flex: none; width: calc(120 * var(--px)); align-self: stretch; border-right: 1px solid var(--c-text-light); }
.count :deep(.label) { font-size: var(--f-small); }
.team-grid { flex: 1; display: grid; gap: calc(10 * var(--px)); align-content: start; }
.maps { flex: none; border-width: calc(3 * var(--px)); }
.previews { list-style: none; margin: 0; padding: 0; display: flex; gap: var(--margin); overflow-x: auto; scroll-snap-type: x proximity; }
.previews button { padding: var(--margin); border: 0; background: none; scroll-snap-align: center; }
.previews button:hover { background: var(--c-list-hover); }
.previews button[aria-selected='true'] { background: var(--c-list-selected); }
.previews img { height: calc(120 * var(--px)); max-width: none; aspect-ratio: 4 / 3; object-fit: contain; }
.center { text-align: center; }
/* Mode list and a scrolling row of settings on top, weapons below (GameModeEditor). */
.editor { display: flex; flex-direction: column; gap: var(--gap); height: 100%; }
.top { display: flex; flex-wrap: wrap; gap: var(--gap); }
.modes { width: calc(160 * var(--px)); display: flex; flex-direction: column; gap: var(--margin); }
.save { align-self: center; padding: 0; border: var(--border) solid var(--c-box-border); background: none; }
.save img { width: calc(64 * var(--px)); }
.weapons { flex: 1 0 calc(200 * var(--px)); height: 0; overflow-y: scroll; list-style: none; margin: 0; padding: var(--margin); border: 1px solid #fff;
  display: grid; align-content: start; gap: var(--margin);
  scrollbar-color: rgb(128 128 128) rgb(64 64 64); /* ScrollBox: gray thumb on a dark track */ }
.weapon { display: flex; flex-wrap: wrap; align-items: flex-start; }
.weapon > * { --torus: calc(100 * var(--px)); --f-option: var(--f-small); min-height: calc(100 * var(--px)); min-width: calc(100 * var(--px)); }
.weapon :deep(.value) { font-size: var(--f-medium); }
.who { display: grid; justify-items: center; align-content: center; width: calc(80 * var(--px)); text-align: center; color: var(--c-text-dark, #555); }
.settings { flex: 1; min-width: min(100%, 300px); }
.row { display: flex; gap: var(--gap); overflow-x: auto; border: 1px solid #fff; padding: var(--margin); }
/* As wide as the longest word of the label, so labels wrap between words */
.row > * { flex: none; width: min-content; min-width: calc(130 * var(--px)); }
/* Labels of the original's size (FONT_MEDIUM × zoom, as the option pages) */
.editor .title { font-size: var(--f-option); line-height: 1; }
.title { margin-bottom: var(--margin); }
@media (max-width: 640px) {
  .teams { flex-direction: column; align-items: stretch; }
  .count { align-self: center; border-right: 0; }
}
</style>
