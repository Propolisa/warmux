<script setup lang="ts">
// OptionMenu (menu/options_menu.cpp): Graphics, Language, Key bindings,
// Teams editor, Misc and Sound tabs (the relay server is set in the Network
// Game menu), and the network game's Alerts (AlertSettings, notify.ts). Everything is sent to the engine's Config (wx_set_config).
// As in the original, OK applies the page (and saves the edited custom team),
// Cancel drops it; only the sound settings play live, and Cancel restores them.
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import WxMenu from '../components/WxMenu.vue'
import WxTabs from '../components/WxTabs.vue'
import WxSpin from '../components/WxSpin.vue'
import WxCheck from '../components/WxCheck.vue'
import { catalog, go, settings, view } from '../store'
import TeamsEditor from '../components/TeamsEditor.vue'
import KeyBindings from '../components/KeyBindings.vue'
import CopyLog from '../components/CopyLog.vue'
import AlertSettings from '../components/AlertSettings.vue'
import { ABACUS, TOASTER } from '../render/quality'
import abacusPicture from '../assets/abacus.svg'
import toasterOven from '../assets/toaster-oven.svg'
import { t } from '../i18n'

// Same tabs as the original; no Teams editor during a game (bug #12193 there).
const tabs = computed(() => [
  { id: 'graphics', label: t('Graphics') }, { id: 'language', label: t('Language') }, { id: 'keys', label: t('Key bindings') },
  ...(view.value === 'game' ? [] : [{ id: 'teams', label: t('Teams editor') }]),
  { id: 'misc', label: t('Misc') }, { id: 'sound', label: t('Sound') }, { id: 'alerts', label: t('Alerts') },
])
const tab = ref('graphics')
const props = defineProps<{ back?: () => void }>()
const draft = reactive({ ...settings })
const SOUND = ['music', 'effects', 'musicOn', 'effectsOn'] as const
const initialSound = SOUND.map((k) => settings[k])
watch(() => SOUND.map((k) => draft[k]), (v) => SOUND.forEach((k, i) => ((settings[k] as unknown) = v[i])))
const teamsEditor = ref<InstanceType<typeof TeamsEditor>>()
const close = () => (props.back ? props.back() : go('main'))
function ok() { teamsEditor.value?.save(); Object.assign(settings, draft); close() }
function cancel() { SOUND.forEach((k, i) => ((settings[k] as unknown) = initialSound[i])); close() }
// "Quality": Auto or a level (render/quality.ts), told in one line; the
// Toaster Oven and the Abacus are off the dial's scale (WxSpin).
const qualities = computed(() => [
  { value: ABACUS, off: true, icon: abacusPicture, label: t('Abacus'), hint: t('Only text: the engine draws nothing, and every fighter is a punctuation mark. The dial fell off.') },
  { value: TOASTER, off: true, icon: toasterOven, label: t('Toaster Oven'), hint: t('Big pixels, no wind particles, 30 frames a second: runs on a toaster oven. The dial does not go this low.') },
  { value: 'auto', label: t('Auto'), hint: t('The best level this device keeps smooth, measured while playing.') },
  { value: 'low', label: t('Low'), hint: t('Software, at the game\'s own resolution, scaled up: the lightest.') },
  { value: 'medium', label: t('Medium'), hint: t('Sharp on the whole screen, edges not smoothed.') },
  { value: 'high', label: t('High'), hint: t('Sharp on the whole screen, edges smoothed.') },
])
const qualityHint = computed(() => qualities.value.find((q) => q.value === draft.graphics)?.hint)
const FREQUENCIES = [11025, 22050, 44100].map((hz) => ({ value: String(hz), label: `${Math.round(hz / 1000)} kHz` }))
const frequency = computed({ get: () => String(draft.frequency), set: (v) => (draft.frequency = Number(v)) })
// "Fullscreen?" drives the browser's Fullscreen API (absent on iPhone).
const canFullscreen = document.fullscreenEnabled
const isFullscreen = ref(!!document.fullscreenElement)
const syncFullscreen = () => (isFullscreen.value = !!document.fullscreenElement)
document.addEventListener('fullscreenchange', syncFullscreen)
onBeforeUnmount(() => document.removeEventListener('fullscreenchange', syncFullscreen))
const fullscreen = computed({
  get: () => isFullscreen.value,
  set: (on) => void (on ? document.documentElement.requestFullscreen() : document.exitFullscreen()).catch(() => {}),
})
const languages = computed(() => [{ code: '', name: t('(system language)') }, ...catalog.value!.languages])
</script>

<template>
  <WxMenu wide class="options" ok :back="cancel" @ok="ok">
    <WxTabs v-model="tab" :tabs="tabs">
      <div v-if="tab === 'graphics'" class="wx-grid option-page">
        <WxSpin v-model="draft.wind" :label="t('Wind particles?')" icon="menu/display_wind_particles.png" :min="0" :max="100" :step="20" />
        <WxCheck v-model="draft.multisky" :label="t('Multi-layer sky?')" icon="menu/multisky.png" />
        <WxCheck v-model="draft.energy" :label="t('Player energy?')" icon="menu/display_energy.png" />
        <WxCheck v-model="draft.names" :label="t('Player\'s name?')" icon="menu/display_name.png" />
        <WxCheck v-if="canFullscreen" v-model="fullscreen" :label="t('Fullscreen?')" icon="menu/fullscreen.png" />
        <WxSpin v-model="draft.maxFps" :label="t('Maximum FPS')" icon="menu/fps.png" :min="20" :max="60" :step="5" />
        <WxCheck v-model="draft.remastered" :label="t('Remastered?')" icon="menu/multisky.png" />
        <WxSpin v-model="draft.graphics" :label="t('Quality')" icon="menu/fps.png" :choices="qualities" />
        <p class="hint">{{ qualityHint }}</p>
      </div>
      <div v-else-if="tab === 'misc'" class="wx-grid option-page misc">
        <WxCheck v-model="draft.lefthanded" :label="t('Left-handed mouse?')" icon="menu/left-right_mouse.png" />
        <WxCheck v-model="draft.wasd" :label="t('Move with WASD? (Q: weapons, T: talk)')" icon="menu/left-right_mouse.png" />
        <WxCheck v-model="draft.scrollOnBorder" :label="t('Scroll on border')" icon="menu/scroll_on_border.png" />
        <WxSpin v-model="draft.scrollBorderSize" :label="t('Scroll border size')" icon="menu/scroll_on_border.png" :min="5" :max="80" :step="5" />
        <WxCheck v-model="draft.twoSticks" :label="t('Two joysticks (move, aim)?')" icon="menu/player_local_human.png" />
        <WxCheck v-model="draft.awake" :label="t('Keep the screen awake?')" icon="menu/resolution.png" />
        <CopyLog class="copy-log" />
      </div>
      <div v-else-if="tab === 'sound'" class="wx-grid option-page sound">
        <WxCheck v-model="draft.musicOn" :label="t('Music?')" icon="menu/music_enable.png" />
        <WxSpin v-model="draft.music" :label="t('Music volume')" icon="menu/music_enable.png" :min="0" :max="100" :step="5" />
        <WxCheck v-model="draft.effectsOn" :label="t('Sound effects?')" icon="menu/sound_effects_enable.png" />
        <WxSpin v-model="draft.effects" :label="t('Effects volume')" icon="menu/sound_effects_enable.png" :min="0" :max="100" :step="5" />
        <WxSpin v-model="frequency" :label="t('Sound frequency')" icon="menu/sound_frequency.png" :choices="FREQUENCIES" />
        <WxCheck v-model="draft.warnNewPlayer" :label="t('New player warning?')" icon="menu/bip.png" />
      </div>
      
       <ul v-else-if="tab === 'language'" class="wx-list option-page lang" role="listbox" :aria-label="t('Language')">
        <li v-for="l in languages" :key="l.code">
          <button type="button" role="option" :aria-selected="draft.language === l.code" @click="draft.language = l.code">{{ l.name }}</button>
        </li>
      </ul>
      <KeyBindings v-else-if="tab === 'keys'" />
      <AlertSettings v-else-if="tab === 'alerts'" />
      <!-- kept while on other tabs, as the original keeps its fields until OK -->
      <TeamsEditor v-if="view !== 'game'" v-show="tab === 'teams'" ref="teamsEditor" />
    </WxTabs>
  </WxMenu>
</template>

<style scoped>
.options { --f-tab: var(--f-option-tab); }
.copy-log, .hint { grid-column: 1 / -1; }
.hint { margin: 0; font-size: var(--f-option); opacity: 0.8; text-align: center; }
.lang { font-size: var(--f-option); height: auto; }
/* GridBox(2, 2) and GridBox(2, 3) of the original */
@media (min-width: 641px) and (min-height: 513px) {
  .option-page.misc { grid-template-columns: repeat(2, 1fr); }
  .option-page.sound { grid-template-columns: repeat(3, 1fr); }
}
</style>
