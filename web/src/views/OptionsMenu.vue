<script setup lang="ts">
// OptionMenu (menu/options_menu.cpp): Graphics, Sound, Language, Key
// bindings tabs (the relay server is set in the Network Game menu).
// Settings apply immediately and persist, so only Cancel (= back) is shown.
import { computed, onBeforeUnmount, ref } from 'vue'
import WxMenu from '../components/WxMenu.vue'
import WxTabs from '../components/WxTabs.vue'
import WxSpin from '../components/WxSpin.vue'
import WxCheck from '../components/WxCheck.vue'
import { catalog, settings } from '../store'
import KeyBindings from '../components/KeyBindings.vue'

const TABS = [
  { id: 'graphics', label: 'Graphics' }, { id: 'language', label: 'Language' },
  { id: 'keys', label: 'Key bindings' }, { id: 'sound', label: 'Sound' },
]
const tab = ref('graphics')
const QUALITIES = [{ value: 'low', label: 'Low memory' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }]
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
        <WxCheck v-model="settings.energy" label="Player energy?" icon="menu/display_energy.png" />
        <WxCheck v-model="settings.names" label="Player's name?" icon="menu/display_name.png" />
        <WxCheck v-if="canFullscreen" v-model="fullscreen" label="Fullscreen?" icon="menu/fullscreen.png" />
        <WxSpin v-model="settings.quality" label="Quality" icon="menu/fps.png" :choices="QUALITIES" />
      </div>
      <div v-else-if="tab === 'sound'" class="wx-grid option-page">
        <WxSpin v-model="settings.music" label="Music volume" icon="menu/music_enable.png" :min="0" :max="100" :step="5" />
        <WxSpin v-model="settings.effects" label="Effects volume" icon="menu/sound_effects_enable.png" :min="0" :max="100" :step="5" />
      </div>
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
</style>
