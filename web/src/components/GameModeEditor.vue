<script setup lang="ts">
// GameModeEditor (menu/game_mode_editor.cpp), the "Game" tab: a row of
// dials on top (the mode first, as one of them; a grid on narrow screens),
// the file name and save beside their title, the weapons below. It edits the
// game setup (store): opening it or picking a mode loads the mode's file
// (LoadGameMode), whose values stay editable for this game; the engine
// (started in the background) adds saved modes and the weapon settings.
// `shown`: another's mode and values (a network game's host), read-only.
// `room`: a network game's options beside them (whether and how long to wait
// for away players, and whether the AI then plays for them, network/away.h),
// as editable as the rest.
import { computed, ref, watch } from 'vue'
import WxSpin from './WxSpin.vue'
import WxCheckbox from './WxCheckbox.vue'
import WxQuestion from './WxQuestion.vue'
import { art, catalog, setup } from '../store'
import { play } from '../sound'
import { command, gameMode, live } from '../engine/session'
import { language, t } from '../i18n'
import type { GameRules, ModeConfig, RoomOptions, WeaponConfig, WeaponSetting } from '../engine/bridge'

const props = defineProps<{ shown?: { mode: string; config: ModeConfig } }>()
const room = defineModel<RoomOptions>('room')
// Unlimited by default; once given up on, after 1-10 minutes (3 at first).
const giveUp = computed({ get: () => !!room.value?.timeout, set: (on: boolean) => (room.value!.timeout = on ? 3 : 0) })
const minutes = computed({ get: () => String(room.value?.timeout || 3), set: (m: number | string) => (room.value!.timeout = Number(m)) })
const MINUTES = computed(() => Array.from({ length: 10 }, (_, i) => ({ value: String(i + 1), label: t('%s min', i + 1) })))

const c = computed(() => catalog.value!)
const modeId = computed(() => props.shown?.mode ?? setup.mode)
const modeChoices = computed(() => [...new Set([...c.value.gameModes.map((m) => m.id), ...live.gameModes, modeId.value])]
  .filter((id) => id !== 'skin_viewer').map((id) => ({ value: id, label: t(id[0].toUpperCase() + id.slice(1)) })))
const fromMode = (m: GameRules) => ({
  rules: m.rules, turnDuration: m.turnDuration, initialEnergy: m.initialEnergy, maxEnergy: m.maxEnergy,
  deathModeDelay: m.deathModeDelay, deathModeDamage: m.deathModeDamage, gravity: m.gravity,
  characterSwitching: m.characterSwitching === 'before_first_action' ? 'before_action' : m.characterSwitching,
})
const loaded = ref<ModeConfig | null>(null)
const filename = ref('')
watch([() => setup.mode, () => live.ready, language], async ([id]) => { // the engine translates weapon names
  if (props.shown) return
  filename.value = id
  const m = c.value.gameModes.find((g) => g.id === id)
  if (m) setup.rules = fromMode(m) // at once, from the static catalog
  const config = await gameMode(id)
  if (!config || id !== setup.mode) return
  const { weapons: _, ...rules } = (loaded.value = config)
  setup.rules = { ...rules, weapons: {} }
}, { immediate: true })
const rules = computed(() => props.shown ? fromMode(props.shown.config) : setup.rules)
const weapons = computed(() => (props.shown?.config ?? loaded.value)?.weapons)
function saveMode() {
  if (filename.value) command({ type: 'save-mode', name: filename.value, mode: setup.mode, rules: JSON.parse(JSON.stringify(setup.rules)) })
}

// Weapons (WeaponCfgBox): ammo and the "important" settings; the spin ranges
// follow the mode's value as in the original.
const findStep = (v: number) => (v *= 2) < 11 ? 1 : v < 25 ? 2 : v < 101 ? 5 : v < 251 ? 10 : v < 501 ? 25 : 50
const weaponValue = (w: WeaponConfig, key: string, dflt: number) => (props.shown ? undefined : setup.rules?.weapons?.[w.id]?.[key]) ?? dflt
function setWeaponValue(w: WeaponConfig, key: string, value: number) {
  const weapons = (setup.rules!.weapons ??= {})
  ;(weapons[w.id] ??= {})[key] = value
}
// Settings are named as in the config ("max_rope_length"); shown as words, so they wrap between them
const settingLabel = (name: string) => t(name[0].toUpperCase() + name.slice(1).replaceAll('_', ' '))
const settingRange = (s: WeaponSetting) => s.bool ? { min: 0, max: 1, step: 1 } : { min: s.min, max: s.value ? 2 * s.value : 10, step: findStep(s.value) }

// The original warns once about blitz (WarnBlitz).
const warning = ref('')
let warnedBlitz = false
watch(() => setup.rules?.rules, (r) => { if (r === 'blitz' && !warnedBlitz && !props.shown) { warnedBlitz = true; warning.value = t('The blitz mode does not reset the time between each team turn. A team looses when it has no players left or its time has ran out.') } })
const ruleChoices = computed(() => [{ value: 'classic', label: t('Classic') }, { value: 'blitz', label: t('Blitz') }])
const switching = computed(() => [
  { value: 'always', label: t('Always') }, { value: 'within_team', label: t('Within team') },
  { value: 'before_action', label: t('Before action') }, { value: 'never', label: t('Never') },
])
</script>

<template>
  <fieldset v-if="rules" class="editor" :disabled="!!shown">
    <div class="head">
      <p class="title">{{ t('Settings') }}</p>
      <form v-if="!shown" class="save" @submit.prevent="play('clic'); saveMode()">
        <input v-model.trim="filename" class="wx-input small" :aria-label="t('Game mode file name')" />
        <button type="submit" :disabled="!live.ready"><img :src="art('menu/save.png')" :alt="t('Save')" :title="t('Save')" /></button>
      </form>
    </div>
    <div class="row">
      <WxSpin :model-value="modeId" :label="t('Game mode')" icon="menu/game_mode.png" :choices="modeChoices" @update:model-value="setup.mode = $event as string" />
      <WxSpin v-model="rules.rules" :label="t('Rules')" icon="menu/timing_switch.png" :choices="ruleChoices" />
      <WxSpin v-model="rules.turnDuration" :label="t('Duration of a turn')" icon="menu/timing_turn.png" :min="10" :max="240" :step="10" />
      <WxSpin v-model="rules.characterSwitching" :label="t('Character switching')" icon="menu/timing_switch.png" :choices="switching" />
      <WxSpin v-model="rules.initialEnergy" :label="t('Initial energy')" icon="menu/init_energy.png" :min="10" :max="500" :step="10" />
      <WxSpin v-model="rules.maxEnergy" :label="t('Max energy')" icon="menu/max_energy.png" :min="10" :max="500" :step="10" />
      <WxSpin v-model="rules.deathModeDelay" :label="t('Duration before death mode')" icon="menu/timing_death.png" :min="200" :max="3000" :step="50" />
      <WxSpin v-model="rules.deathModeDamage" :label="t('Damage per turn during death mode')" icon="menu/death_energy.png" :min="1" :max="20" />
      <WxSpin v-model="rules.gravity" :label="t('Gravity')" icon="menu/gravity.png" :min="10" :max="60" :step="5" />
      <div v-if="room" class="room">
        <WxCheckbox v-model="room.wait" :label="t('Wait for paused players')" />
        <fieldset :disabled="!room.wait">
          <WxCheckbox v-model="giveUp" :label="t('Give up waiting after')" />
          <fieldset :disabled="!giveUp" class="dial">
            <WxSpin v-model="minutes" :label="t('Give up waiting after')" icon="menu/timing_end_turn.png" :choices="MINUTES" />
          </fieldset>
        </fieldset>
        <WxCheckbox v-model="room.ai" :label="t('The AI plays for away players')" />
      </div>
    </div>
    <ul v-if="weapons" class="weapons" :aria-label="t('Weapons')">
      <li v-for="w in weapons" :key="w.id" class="weapon">
        <div class="who"><img :src="art(c.weaponIcons[w.id] ?? '')" alt="" /><span class="bold small">{{ w.name }}</span></div>
        <WxSpin :model-value="weaponValue(w, 'ammo', w.ammo)" :label="t('Ammos')" icon="menu/sound_effects_enable.png"
                :min="-1" :max="Math.max(w.ammo, 10)" @update:model-value="setWeaponValue(w, 'ammo', $event as number)" />
        <WxSpin v-for="s in w.settings" :key="s.name" :model-value="weaponValue(w, s.name, s.value)" :label="settingLabel(s.name)" icon="menu/i_help.png"
                v-bind="settingRange(s)" @update:model-value="setWeaponValue(w, s.name, $event as number)" />
      </li>
    </ul>
    <WxQuestion v-if="warning" :message="warning" warning @close="warning = ''" />
  </fieldset>
</template>

<style scoped>
.editor { display: flex; flex-direction: column; gap: var(--gap); height: 100%; min-width: 0; margin: 0; padding: 0; border: 0; }
/* The title, and the file name with its save button beside it. */
.head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--margin) var(--gap); }
.save { flex: 0 1 calc(240 * var(--px)); display: flex; align-items: center; gap: var(--margin); }
.save button { flex: none; width: max(var(--hit), calc(32 * var(--px))); aspect-ratio: 1; padding: 0; border: 0; background: none; }
.save img { width: 100%; }
.weapons { flex: 1 0 calc(200 * var(--px)); height: 0; overflow-y: scroll; list-style: none; margin: 0; padding: var(--margin); border: 1px solid #fff;
  display: grid; align-content: start; gap: var(--margin);
  scrollbar-color: rgb(128 128 128) rgb(64 64 64); /* ScrollBox: gray thumb on a dark track */ }
.weapon { display: flex; flex-wrap: wrap; align-items: flex-start; }
.weapon > * { --torus: calc(100 * var(--px)); --f-option: var(--f-small); min-height: calc(100 * var(--px)); min-width: calc(100 * var(--px)); }
.weapon > .spin { height: auto; } /* not the row's: the dials may wrap */
.weapon :deep(.value) { font-size: var(--f-medium); }
.who { display: grid; justify-items: center; align-content: center; width: calc(80 * var(--px)); text-align: center; color: var(--c-text-dark, #555); }
.who img { width: calc(48 * var(--px)); } /* the icon's size in the original's pixels (the art may be HD) */
.head, .row { flex: none; }
.row { display: flex; gap: var(--gap); overflow-x: auto; border: 1px solid #fff; padding: var(--margin); }
/* As wide as the longest word of the label, so labels wrap between words; dials level whatever their labels' lines */
.row > * { flex: none; width: min-content; min-width: calc(130 * var(--px)); }
.row > .spin { justify-content: flex-start; }
/* The room's options: two checkboxes, the dial of the second under it (its label is the checkbox's). */
.row > .room { width: calc(230 * var(--px)); display: grid; align-content: center; gap: var(--margin); font-size: var(--f-small); }
.room fieldset { margin: 0; padding: 0; border: 0; min-width: 0; display: grid; gap: var(--margin); }
.room fieldset[disabled] { opacity: 0.5; }
.room fieldset[disabled] fieldset[disabled] { opacity: 1; }
.dial { justify-items: center; }
.dial .spin { min-height: 0; }
.dial :deep(.label) { display: none; }
/* Labels of the original's size (FONT_MEDIUM × zoom, as the option pages) */
.title { font-size: var(--f-option); line-height: 1; }
/* Narrow screens: the dials wrap, two or three a row, and everything scrolls as one. */
@media (max-width: 640px) {
  .row { display: grid; grid-template-columns: repeat(auto-fill, minmax(var(--torus), 1fr)); overflow: visible; }
  .row > * { width: auto; min-width: 0; }
  .row > .room { width: auto; grid-column: span 2; }
  .editor { height: auto; }
  .weapons { flex: none; height: auto; overflow: visible; }
  .weapon { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); --torus: min(calc(90 * var(--px)), 21vw); } /* the weapon and three dials a row */
  .weapon > *, .weapon > .spin { --torus: inherit; min-width: 0; width: auto; }
}
</style>
