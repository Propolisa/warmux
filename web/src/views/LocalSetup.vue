<script setup lang="ts">
// GameMenu (menu/game_menu.cpp): "Teams - Map" tab (separate tabs on small
// screens) and the "Game" tab (game_mode_editor.cpp); OK starts the game.
import { computed, nextTick, ref, watch } from 'vue'
import WxMenu from '../components/WxMenu.vue'
import WxTabs from '../components/WxTabs.vue'
import WxSpin from '../components/WxSpin.vue'
import TeamBox from '../components/TeamBox.vue'
import { addTeam, art, catalog, go, MAX_TEAMS, network, setup } from '../store'
import { play } from '../sound'
import type { GameMode } from '../engine/bridge'

const c = computed(() => catalog.value!)
const wide = ref(matchMedia('(min-width: 641px) and (min-height: 480px)').matches)
const TABS = computed(() => wide.value
  ? [{ id: 'teams', label: 'Teams - Map' }, { id: 'game', label: 'Game' }]
  : [{ id: 'teams', label: 'Teams' }, { id: 'map', label: 'Map' }, { id: 'game', label: 'Game' }])
const tab = ref('teams')

const teamCount = computed({
  get: () => setup.teams.length,
  set: (n: number) => { while (setup.teams.length < n) addTeam(); setup.teams.length = n },
})

// Maps: previews in a row, random map last (map_selection_box.cpp).
const maps = computed(() => [
  ...c.value.maps.map((m) => ({ id: m.id, name: m.name, preview: m.preview, author: [m.author.name, m.author.nickname, m.author.country].filter(Boolean).join(', ') })),
  { id: 'random', name: 'Random map', preview: art('map/random_map.jpg'), author: 'Choose randomly between the different maps' },
])
const selectedMap = computed(() => maps.value.find((m) => m.id === setup.map) ?? maps.value.at(-1)!)

// Game mode editor: picking a mode loads its values, which stay editable.
const fromMode = (m: GameMode) => ({
  rules: m.rules, turnDuration: m.turnDuration, initialEnergy: m.initialEnergy, maxEnergy: m.maxEnergy,
  deathModeDelay: m.deathModeDelay, deathModeDamage: m.deathModeDamage, gravity: m.gravity,
  characterSwitching: m.characterSwitching === 'before_first_action' ? 'before_action' : m.characterSwitching,
})
watch(() => setup.mode, (id) => {
  const m = c.value.gameModes.find((g) => g.id === id)
  if (m) setup.rules = fromMode(m)
}, { immediate: !setup.rules })
const capitalize = (s: string) => s[0].toUpperCase() + s.slice(1)
const RULES = [{ value: 'classic', label: 'Classic' }, { value: 'blitz', label: 'Blitz' }]
const SWITCHING = [
  { value: 'always', label: 'Always' }, { value: 'within_team', label: 'Within team' },
  { value: 'before_action', label: 'Before action' }, { value: 'never', label: 'Never' },
]

const previews = ref<HTMLElement>()
watch([previews, tab], () => nextTick(() => previews.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ inline: 'center', block: 'nearest' })), { immediate: true })

function start() {
  if (setup.teams.length < 2) return play('error')
  network.value = undefined
  go('game')
}
</script>

<template>
  <WxMenu ok @ok="start">
    <WxTabs v-model="tab" :tabs="TABS">
      <div v-if="tab !== 'game'" class="teams-map">
        <div v-if="tab === 'teams'" class="teams wx-box">
          <WxSpin v-model="teamCount" class="count" label="Number of teams:" icon="menu/team_number.png" :min="2" :max="MAX_TEAMS" />
          <div class="team-grid">
            <TeamBox v-for="(_t, i) in setup.teams" :key="i" v-model="setup.teams[i]" />
          </div>
        </div>
        <div v-if="tab === 'map' || wide" class="maps wx-box">
          <ul ref="previews" class="previews" role="listbox" aria-label="Map">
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
        <div class="modes">
          <p class="title">Game mode</p>
          <ul class="wx-list small" role="listbox" aria-label="Game mode">
            <li v-for="m in c.gameModes" :key="m.id">
              <button type="button" role="option" :aria-selected="setup.mode === m.id" @click="setup.mode = m.id">{{ capitalize(m.id) }}</button>
            </li>
          </ul>
        </div>
        <div class="settings">
          <p class="title">Settings</p>
          <div class="wx-grid">
            <WxSpin v-model="setup.rules.rules" label="Rules" icon="menu/timing_switch.png" :choices="RULES" />
            <WxSpin v-model="setup.rules.turnDuration" label="Duration of a turn" icon="menu/timing_turn.png" :min="10" :max="240" :step="10" />
            <WxSpin v-model="setup.rules.characterSwitching" label="Character switching" icon="menu/timing_switch.png" :choices="SWITCHING" />
            <WxSpin v-model="setup.rules.initialEnergy" label="Initial energy" icon="menu/init_energy.png" :min="10" :max="500" :step="10" />
            <WxSpin v-model="setup.rules.maxEnergy" label="Max energy" icon="menu/max_energy.png" :min="10" :max="500" :step="10" />
            <WxSpin v-model="setup.rules.deathModeDelay" label="Duration before death mode" icon="menu/timing_death.png" :min="200" :max="3000" :step="50" />
            <WxSpin v-model="setup.rules.deathModeDamage" label="Damage per turn during death mode" icon="menu/death_energy.png" :min="1" :max="20" />
            <WxSpin v-model="setup.rules.gravity" label="Gravity" icon="menu/gravity.png" :min="10" :max="60" :step="5" />
          </div>
        </div>
      </div>
    </WxTabs>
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
.editor { display: flex; gap: var(--gap); flex-wrap: wrap; }
.modes { width: calc(120 * var(--px)); }
.settings { flex: 1; min-width: min(100%, 300px); }
.title { margin-bottom: var(--margin); }
@media (max-width: 640px) {
  .teams { flex-direction: column; align-items: stretch; }
  .count { align-self: center; border-right: 0; }
}
</style>
