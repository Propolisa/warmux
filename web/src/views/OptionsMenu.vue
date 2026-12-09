<script setup lang="ts">
// OptionMenu (menu/options_menu.cpp): Graphics, Language, Key bindings,
// Teams editor, Misc and Sound tabs (the relay server is set in the Network
// Game menu). Everything is sent to the engine's Config (wx_set_config).
// Settings apply immediately and persist, so only Cancel (= back) is shown.
import { computed, onBeforeUnmount, ref } from 'vue'
import WxMenu from '../components/WxMenu.vue'
import WxTabs from '../components/WxTabs.vue'
import WxSpin from '../components/WxSpin.vue'
import WxCheck from '../components/WxCheck.vue'
import { catalog, settings, view } from '../store'
import TeamsEditor from '../components/TeamsEditor.vue'
import KeyBindings from '../components/KeyBindings.vue'

// Same tabs as the original; no Teams editor during a game (bug #12193 there).
const TABS = computed(() => [
  { id: 'graphics', label: 'Graphics' }, { id: 'language', label: 'Language' }, { id: 'keys', label: 'Key bindings' },
  ...(view.value === 'game' ? [] : [{ id: 'teams', label: 'Teams editor' }]),
  { id: 'misc', label: 'Misc' }, { id: 'sound', label: 'Sound' },
])
const tab = ref('graphics')
const QUALITIES = [{ value: 'low', label: 'Low memory' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }]
// "Resolution" picks the engine's internal one; the width follows the
// screen's aspect ratio as in FitVideoToCanvas (web/bridge.cpp).
const aspect = Math.min(Math.max(innerWidth / innerHeight, 4 / 3), 21 / 9)
const RESOLUTIONS = [{ value: '0', label: 'Auto' }, ...[360, 480, 600, 720, 1080].map((h) => ({ value: String(h), label: `${Math.round(h * aspect / 2) * 2}x${h}` }))]
const resolution = computed({ get: () => String(settings.resolution), set: (v) => (settings.resolution = Number(v)) })
const FREQUENCIES = [{ value: '11025', label: '11 kHz' }, { value: '22050', label: '22 kHz' }, { value: '44100', label: '44 kHz' }]
const frequency = computed({ get: () => String(settings.frequency), set: (v) => (settings.frequency = Number(v)) })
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
const languages = computed(() => [{ code: '', name: '(system language)' }, ...catalog.value!.languages])
</script>

<template>
  <WxMenu wide class="options">
    <WxTabs v-model="tab" :tabs="TABS">
      <div v-if="tab === 'graphics'" class="wx-grid option-page">
        <WxSpin v-model="settings.wind" label="Wind particles?" icon="menu/display_wind_particles.png" :min="0" :max="100" :step="20" />
        <WxCheck v-model="settings.multisky" label="Multi-layer sky?" icon="menu/multisky.png" />
        <WxCheck v-model="settings.energy" label="Player energy?" icon="menu/display_energy.png" />
        <WxCheck v-model="settings.names" label="Player's name?" icon="menu/display_name.png" />
        <WxCheck v-if="canFullscreen" v-model="fullscreen" label="Fullscreen?" icon="menu/fullscreen.png" />
        <WxSpin v-model="settings.maxFps" label="Maximum FPS" icon="menu/fps.png" :min="20" :max="60" :step="5" />
        <WxSpin v-model="settings.quality" label="Quality" icon="menu/fps.png" :choices="QUALITIES" />
        <WxSpin v-model="resolution" label="Resolution" icon="menu/resolution.png" :choices="RESOLUTIONS" />
      </div>
      <div v-else-if="tab === 'misc'" class="wx-grid option-page misc">
        <WxCheck v-model="settings.lefthanded" label="Left-handed mouse?" icon="menu/left-right_mouse.png" />
        <WxCheck v-model="settings.scrollOnBorder" label="Scroll on border" icon="menu/scroll_on_border.png" />
        <WxSpin v-model="settings.scrollBorderSize" label="Scroll border size" icon="menu/scroll_on_border.png" :min="5" :max="80" :step="5" />
      </div>
      <div v-else-if="tab === 'sound'" class="wx-grid option-page sound">
        <WxCheck v-model="settings.musicOn" label="Music?" icon="menu/music_enable.png" />
        <WxSpin v-model="settings.music" label="Music volume" icon="menu/music_enable.png" :min="0" :max="100" :step="5" />
        <WxCheck v-model="settings.effectsOn" label="Sound effects?" icon="menu/sound_effects_enable.png" />
        <WxSpin v-model="settings.effects" label="Effects volume" icon="menu/sound_effects_enable.png" :min="0" :max="100" :step="5" />
        <WxSpin v-model="frequency" label="Sound frequency" icon="menu/sound_frequency.png" :choices="FREQUENCIES" />
        <WxCheck v-model="settings.warnNewPlayer" label="New player warning?" icon="menu/bip.png" />
      </div>
      <TeamsEditor v-else-if="tab === 'teams'" />
       <ul v-else-if="tab === 'language'" class="wx-list option-page lang" role="listbox" aria-label="Language">
        <li v-for="l in languages" :key="l.code">
          <button type="button" role="option" :aria-selected="settings.language === l.code" @click="settings.language = l.code">{{ l.name }}</button>
        </li>
      </ul>
      <KeyBindings v-else />
    </WxTabs>
  </WxMenu>
</template>

<style scoped>
.options { --f-tab: var(--f-option-tab); }
.lang { font-size: var(--f-option); height: auto; }
/* GridBox(2, 2) and GridBox(2, 3) of the original */
@media (min-width: 641px) and (min-height: 513px) {
  .option-page.misc { grid-template-columns: repeat(2, 1fr); }
  .option-page.sound { grid-template-columns: repeat(3, 1fr); }
}
</style>
