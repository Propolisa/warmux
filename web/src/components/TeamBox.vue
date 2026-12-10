<script setup lang="ts">
// TeamBox (menu/team_box.cpp): player type, team logo (click / wheel to
// change team, never one already playing), "<Team> Team" / Head commander,
// alliance color, player name (« » pick a custom team of the Teams editor:
// its head commander, shown in yellow, names the characters), and the
// number of characters.
import { computed } from 'vue'
import WxSpin from './WxSpin.vue'
import WxSprite from './WxSprite.vue'
import type { TeamSetup } from '../engine/bridge'
import { art, catalog, PLAYER_KINDS, setup } from '../store'
import { live } from '../engine/session'
import { t } from '../i18n'

const team = defineModel<TeamSetup>({ required: true })
const GROUP_COLORS = ['#000', '#f00', '#0f0', '#00f', 'rgb(68 120 51)', '#ff69b4', '#ff0', 'rgb(255 192 0)'] // TeamGroup::Colors

const playerLabel = computed(() => ({ human: t('Human'), ai: t('AI'), ai_dumb: t('Dumb AI'), ai_strong: t('Strong AI') })[team.value.player])

const info = computed(() => catalog.value!.teams.find((t) => t.id === team.value.id)!)
const cycle = <T,>(list: readonly T[], current: T, d: number) => list[(list.indexOf(current) + d + list.length) % list.length]

const customNames = computed(() => live.customTeams.map((t) => t.name))
const isCustom = computed(() => customNames.value.includes(team.value.name))
function changeCustomTeam(d: number) {
  const names = customNames.value
  team.value.name = isCustom.value ? cycle(names, team.value.name, d) : names[d > 0 ? 0 : names.length - 1]
}

function changeTeam(d: number) {
  const used = new Set(setup.teams.map((t) => t.id))
  const ids = catalog.value!.teams.map((t) => t.id)
  let id = team.value.id
  do id = cycle(ids, id, d)
  while (used.has(id) && id !== team.value.id)
  team.value.id = id
  team.value.characters = Math.min(team.value.characters, info.value.characters.length)
}
</script>

<template>
  <div class="team">
    <div class="who">
      <div class="line">
        <button type="button" class="pic" :aria-label="playerLabel" :title="playerLabel"
                @click="team.player = cycle(PLAYER_KINDS, team.player, 1)">
          <img :src="art(`menu/player_local_${team.player}.png`)" alt="" />
        </button>
        <button type="button" class="pic" :aria-label="t('Team: %s (change)', info.name)"
                @click="changeTeam(1)" @contextmenu.prevent="changeTeam(-1)" @wheel.prevent="changeTeam($event.deltaY > 0 ? 1 : -1)">
          <img :src="info.flag ?? ''" alt="" />
        </button>
        <div class="names">
          <p class="title team-name">{{ t('%s Team', info.name) }}</p>
          <p class="bold small">{{ t('Head commander') }}</p>
        </div>
        <button type="button" class="group" :style="{ background: GROUP_COLORS[team.group] }" :aria-label="t('Alliance (change)')"
                @click="team.group = (team.group + 1) % 8" />
      </div>
      <div class="line">
        <WxSprite v-if="customNames.length" src="menu/left.png" :label="t('Previous custom team')" :w="20" :h="20" @click="changeCustomTeam(-1)" />
        <input v-model="team.name" class="wx-input small" :class="{ custom: isCustom }" :aria-label="t('Player name')" />
        <WxSprite v-if="customNames.length" src="menu/right.png" :label="t('Next custom team')" :w="20" :h="20" @click="changeCustomTeam(1)" />
      </div>
    </div>
    <WxSpin v-model="team.characters" class="count" :label="t('Number of characters')" icon="menu/i_play.png" :min="1" :max="Math.min(10, info.characters.length)" />
  </div>
</template>

<style scoped>
.team { display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: var(--margin); padding: calc(4 * var(--px)); min-width: 0; }
.who { flex: 1 1 calc(240 * var(--px)); min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--margin); }
.line { display: flex; align-items: center; gap: 2px; }
.pic { flex: none; padding: 0; border: 0; background: none; min-width: var(--hit); min-height: var(--hit); display: grid; place-items: center; }
.pic img { width: calc(40 * var(--px)); height: calc(40 * var(--px)); object-fit: contain; }
.names { flex: 1; min-width: 0; }
.team-name { font-size: var(--f-medium); }
.names p { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.group {
  flex: none; width: max(var(--hit), calc(36 * var(--px))); aspect-ratio: 1; border-radius: 50%; cursor: pointer;
  border: var(--border) solid var(--c-box-border);
  box-shadow: inset 0 calc(-4 * var(--px)) calc(6 * var(--px)) rgb(0 0 0 / 0.35), inset 0 calc(3 * var(--px)) calc(4 * var(--px)) rgb(255 255 255 / 0.55);
  transition: transform var(--dur);
}
.group:hover { transform: scale(1.08); }
.count { flex: none; width: calc(120 * var(--px)); height: auto; }
.custom { color: rgb(255 255 0 / 0.44); } /* c_yellow */
.count :deep(.label) { font-size: var(--f-small); }
</style>
