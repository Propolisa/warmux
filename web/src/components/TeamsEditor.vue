<script setup lang="ts">
// "Teams editor" tab of OptionMenu (options_menu.cpp): custom teams, i.e. a
// head commander and 10 character names, saved by the engine in its personal
// config dir (custom_team/) like natively. Picking a custom team's name as a
// player name in the game menu gives its characters these names.
import { computed, reactive, ref } from 'vue'
import WxQuestion from './WxQuestion.vue'
import { command, live, useEngine } from '../engine/session'
import type { CustomTeam } from '../engine/bridge'
import { t } from '../i18n'
import { art } from '../store'

const SIZE = 10 // CustomTeam::MAX_CHARACTERS
useEngine()
const selected = ref<string | null>(null)
const form = reactive({ name: '', characters: Array<string>(SIZE).fill('') })
const message = ref('')
const valid = computed(() => !!form.name && form.characters.every(Boolean)) // TeamInfoValid()

function load(team?: CustomTeam) {
  form.name = team?.name ?? ''
  form.characters = Array.from({ length: SIZE }, (_, i) => team?.characters[i] ?? '')
}
const saveCmd = (previous?: string) => command({ type: 'save-team', previous, name: form.name, characters: [...form.characters] })
function save() { // SaveTeam(): edits of the selected team
  if (!selected.value || !valid.value) return
  saveCmd(selected.value)
  selected.value = form.name
}
function select(team: CustomTeam) { save(); selected.value = team.name; load(team) }
function add() {
  if (!valid.value) return (message.value = t('You must fill Head Commander and all player names'))
  saveCmd()
  selected.value = form.name
  message.value = t('Team saved')
}
function remove() {
  if (!selected.value) return
  command({ type: 'delete-team', name: selected.value })
  selected.value = null
  load()
  message.value = t('Team deleted')
}
// The Options menu's OK saves what was typed (OptionMenu::SaveOptions).
defineExpose({ save: () => (selected.value ? save() : valid.value && saveCmd()) })
</script>

<template>
  <div class="editor">
    <ul class="wx-list teams" role="listbox" :aria-label="t('Custom teams')">
      <li v-for="team in live.customTeams" :key="team.name">
        <button type="button" role="option" :aria-selected="team.name === selected" @click="select(team)">{{ team.name }}</button>
      </li>
    </ul>
    <div class="wx-box info">
      <label class="commander"><span>{{ t('Head commander') }}:</span><input v-model="form.name" class="wx-input" /></label>
      <div class="names">
        <label v-for="(_c, i) in form.characters" :key="i"><span>{{ i + 1 }}:</span><input v-model="form.characters[i]" class="wx-input" /></label>
      </div>
      <div class="actions">
        <button type="button" :aria-label="t('Add team')" :title="t('Add team')" @click="add"><img :src="art('menu/add_custom_team.png')" alt="" /></button>
        <button type="button" :aria-label="t('Delete team')" :title="t('Delete team')" @click="remove"><img :src="art('menu/del_custom_team.png')" alt="" /></button>
      </div>
    </div>
    <WxQuestion v-if="message" :message="message" @close="message = ''" />
  </div>
</template>

<style scoped>
.editor { display: flex; gap: var(--gap); height: 100%; font-size: var(--f-option); font-weight: var(--bold); }
.teams { flex: none; width: calc(130 * var(--px)); border: 1px solid #fff; overflow-y: auto; font-size: var(--f-medium); }
.info { flex: 1; min-width: 0; align-self: flex-start; display: grid; gap: var(--gap); }
label { display: flex; align-items: center; gap: var(--margin); }
.commander { margin-bottom: calc(40 * var(--px)); }
.commander span { flex: none; width: calc(240 * var(--px)); }
.names { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--margin) 0; }
.names span { flex: none; width: calc(60 * var(--px)); }
.wx-input { flex: 1; min-width: 0; }
.actions { display: flex; }
.actions button { border: 0; padding: 0; background: none; min-width: var(--hit); min-height: var(--hit); }
.actions img { width: calc(32 * var(--px)); }
@media (max-width: 640px) { .names { grid-template-columns: minmax(0, 1fr); } .commander span { width: auto; } }
</style>
