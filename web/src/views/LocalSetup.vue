<script setup lang="ts">
// engine/src/menu/game_menu.cpp: tabs Teams / Map / Game, then Start.
// Also used to host an online game (store.network set by the Online screen).
import { computed, ref } from 'vue'
import UiScreen from '../components/UiScreen.vue'
import UiButton from '../components/UiButton.vue'
import UiStepper from '../components/UiStepper.vue'
import UiTabs from '../components/UiTabs.vue'
import { addTeam, catalog, go, MAX_TEAMS, network, PLAYER_KINDS, setup } from '../store'
import type { TeamSetup } from '../engine/bridge'

const c = computed(() => catalog.value!)
const tab = ref('teams')
const TABS = [{ id: 'teams', label: 'Teams' }, { id: 'map', label: 'Map' }, { id: 'game', label: 'Game' }]

const PLAYER_LABELS = { human: 'Human', ai: 'AI', ai_dumb: 'AI (easy)', ai_strong: 'AI (hard)' }
const team = (id: string) => c.value.teams.find((t) => t.id === id)!
const mode = computed(() => c.value.gameModes.find((m) => m.id === setup.mode) ?? c.value.gameModes[0])
const maxTeams = computed(() => Math.min(MAX_TEAMS, mode.value.maxTeams, c.value.teams.length))

const teamCount = computed({
  get: () => setup.teams.length,
  set: (n) => {
    while (setup.teams.length < n) addTeam()
    setup.teams.length = n
  },
})
const cyclePlayer = (t: TeamSetup) => (t.player = PLAYER_KINDS[(PLAYER_KINDS.indexOf(t.player) + 1) % PLAYER_KINDS.length])
/** Picking a team another slot already uses swaps the two. */
function pickTeam(t: TeamSetup, id: string) {
  const other = setup.teams.find((o) => o.id === id)
  if (other) other.id = t.id
  t.id = id
}

const maps = computed(() => [
  { id: 'random', name: 'Random map', preview: 'assets/map/random.jpg', author: 'Choose randomly between the different maps' },
  ...c.value.maps.map((m) => ({ ...m, author: [m.author.name, m.author.country].filter(Boolean).join(' · ') })),
])
const selectedMap = computed(() => maps.value.find((m) => m.id === setup.map) ?? maps.value[0])

const MODE_FACTS = computed(() => [
  ['Rules', mode.value.rules === 'blitz' ? 'Blitz' : 'Classic'],
  ['Duration of a turn', `${mode.value.turnDuration} s`],
  ['Initial energy', mode.value.initialEnergy],
  ['Max energy', mode.value.maxEnergy],
  ['Duration before death mode', `${Math.round(mode.value.deathModeDelay / 60)} min`],
  ['Damage per turn during death mode', mode.value.deathModeDamage],
  ['Gravity', mode.value.gravity],
])
const canStart = computed(() => setup.teams.length >= 2 || !!network.value)
</script>

<template>
  <UiScreen :title="network ? `Host “${network.room}”` : 'Play'">
    <template #actions><UiTabs v-model="tab" :options="TABS" label="Game setup" class="tabs" /></template>

    <div v-if="tab === 'teams'" class="rows">
      <div class="row">
        <span>Number of teams</span>
        <UiStepper v-model="teamCount" :min="network ? 1 : 2" :max="maxTeams" label="teams" />
      </div>
      <ul class="teams">
        <li v-for="t in setup.teams" :key="t.id" class="team">
          <button type="button" class="player" :aria-label="`Player: ${PLAYER_LABELS[t.player]} (tap to change)`" @click="cyclePlayer(t)">
            <img :src="`assets/ui/player_${t.player}.png`" alt="" />
            <span class="dim">{{ PLAYER_LABELS[t.player] }}</span>
          </button>
          <img class="flag" :src="team(t.id).flag ?? ''" alt="" />
          <label class="name">
            <span class="visually-hidden">Team</span>
            <select :value="t.id" @change="pickTeam(t, ($event.target as HTMLSelectElement).value)">
              <option v-for="o in c.teams" :key="o.id" :value="o.id">{{ o.name }}</option>
            </select>
            <span class="dim">{{ team(t.id).characters.slice(0, t.characters).join(', ') }}</span>
          </label>
          <UiStepper v-model="t.characters" :min="1" :max="Math.min(10, team(t.id).characters.length)" label="characters" />
        </li>
      </ul>
    </div>

    <div v-else-if="tab === 'map'" class="map-tab">
      <div class="map-info">
        <h3>{{ selectedMap.name }}</h3>
        <p class="dim">{{ selectedMap.author }}</p>
      </div>
      <ul class="maps" role="listbox" aria-label="Map">
        <li v-for="m in maps" :key="m.id">
          <button type="button" role="option" :aria-selected="setup.map === m.id" @click="setup.map = m.id">
            <img :src="m.preview ?? ''" alt="" loading="lazy" />
            <span>{{ m.name }}</span>
          </button>
        </li>
      </ul>
    </div>

    <div v-else class="rows">
      <UiTabs v-model="setup.mode" :options="c.gameModes.map((m) => ({ id: m.id, label: m.id[0].toUpperCase() + m.id.slice(1) }))" label="Game mode" />
      <dl class="facts">
        <template v-for="[k, v] in MODE_FACTS" :key="k"><dt>{{ k }}</dt><dd>{{ v }}</dd></template>
      </dl>
    </div>

    <template #footer>
      <span class="summary dim">{{ setup.teams.length }} teams · {{ selectedMap.name }} · {{ mode.id }}</span>
      <UiButton variant="primary" icon="assets/ui/i_play.png" :disabled="!canStart" @click="go('game')">Start</UiButton>
    </template>
  </UiScreen>
</template>

<style scoped>
.tabs { flex: 0 1 20rem; }
.teams { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--s-2); }
.team {
  display: grid; grid-template-columns: auto auto 1fr auto; align-items: center; gap: var(--s-2) var(--s-3);
  padding: var(--s-2); border-radius: var(--r-2); background: var(--c-surface-3);
}
@media (max-width: 30rem) {
  .team { grid-template-columns: auto auto 1fr; }
  .team > :last-child { grid-column: 1 / -1; justify-self: end; }
}
.player {
  display: grid; justify-items: center; min-width: var(--hit); min-height: var(--hit);
  padding: var(--s-1); border: 0; border-radius: var(--r-1); background: none; cursor: pointer;
}
.player:hover { background: var(--c-surface-3); }
.player img { height: 30px; }
.flag { width: 40px; height: 40px; object-fit: contain; }
.name { display: grid; min-width: 0; }
.name select { font-weight: 700; }
.name .dim { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.map-tab { display: grid; gap: var(--s-3); }
.maps {
  list-style: none; margin: 0; padding: 0; display: grid; gap: var(--s-2);
  grid-template-columns: repeat(auto-fill, minmax(clamp(120px, 28vw, 170px), 1fr));
}
.maps button {
  width: 100%; padding: 0; border: 3px solid transparent; border-radius: var(--r-2); overflow: hidden;
  background: var(--c-surface-3); cursor: pointer; font-size: var(--t-small); font-weight: 700;
  transition: border-color var(--dur-1), transform var(--dur-1) var(--ease);
}
.maps button:active { transform: scale(0.97); }
.maps button[aria-selected='true'] { border-color: var(--c-accent); }
.maps img { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; }
.maps span { display: block; padding: var(--s-1); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

.facts { display: grid; grid-template-columns: 1fr auto; gap: var(--s-2) var(--s-4); margin: 0; }
.facts dd { margin: 0; font-weight: 700; text-align: right; }
.summary { flex: 1; align-self: center; text-transform: capitalize; }
</style>
