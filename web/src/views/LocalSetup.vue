<script setup lang="ts">
// GameMenu (menu/game_menu.cpp): "Teams - Map" tab (separate tabs on small
// screens) and the "Game" tab (GameModeEditor); OK starts the game.
import { computed, ref, watch } from 'vue'
import WxMenu from '../components/WxMenu.vue'
import WxTabs from '../components/WxTabs.vue'
import WxSpin from '../components/WxSpin.vue'
import TeamBox from '../components/TeamBox.vue'
import MapPicker from '../components/MapPicker.vue'
import GameModeEditor from '../components/GameModeEditor.vue'
import WxQuestion from '../components/WxQuestion.vue'
import { addTeam, catalog, go, MAX_TEAMS, network, setup } from '../store'
import { play } from '../sound'
import { prepareMap, useEngine } from '../engine/session'
import { t } from '../i18n'

const wide = ref(matchMedia('(min-width: 641px) and (min-height: 480px)').matches)
const TABS = computed(() => wide.value
  ? [{ id: 'teams', label: `${t('Teams')} - ${t('Map')}` }, { id: 'game', label: t('Game') }]
  : [{ id: 'teams', label: t('Teams') }, { id: 'map', label: t('Map') }, { id: 'game', label: t('Game') }])
const tab = ref('teams')

const teamCount = computed({
  get: () => setup.teams.length,
  set: (n: number) => { while (setup.teams.length < n) addTeam(); setup.teams.length = n },
})

// Every map, the random one last (map_selection_box.cpp).
const maps = computed(() => [...catalog.value!.maps.map((m) => m.id), 'random'])
useEngine() // in the background: saved game modes, weapon settings
watch(() => setup.map, prepareMap, { immediate: true })

const question = ref('')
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
        <MapPicker v-if="tab === 'map' || wide" v-model="setup.map" :maps="maps" />
      </div>
      <GameModeEditor v-else />
    </WxTabs>
    <WxQuestion v-if="question" :message="question" warning @close="question = ''" />
  </WxMenu>
</template>

<style scoped>
.teams-map { display: flex; flex-direction: column; gap: var(--gap); height: 100%; }
.teams { display: flex; gap: var(--gap); align-items: flex-start; flex: 1; border-width: calc(3 * var(--px)); }
.count { flex: none; width: calc(120 * var(--px)); align-self: stretch; border-right: 1px solid var(--c-text-light); }
.count :deep(.label) { font-size: var(--f-small); }
.team-grid { flex: 1; display: grid; gap: calc(10 * var(--px)); align-content: start; }
@media (max-width: 640px) {
  .teams { flex-direction: column; align-items: stretch; }
  /* The team count in one row, the dial beside its label: the teams stay in view. */
  .teams .count { align-self: center; border-right: 0; flex-direction: row; width: auto; height: auto; min-height: 0; gap: var(--gap); }
}
</style>
