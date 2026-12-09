<script setup lang="ts">
// OptionMenu (menu/options_menu.cpp): Graphics, Sound, Language, Key
// bindings tabs; plus Network (relay server) for the web build.
// Settings apply immediately and persist, so only Cancel (= back) is shown.
import { computed, ref } from 'vue'
import WxMenu from '../components/WxMenu.vue'
import WxTabs from '../components/WxTabs.vue'
import WxSpin from '../components/WxSpin.vue'
import WxCheck from '../components/WxCheck.vue'
import { catalog, settings } from '../store'
import { actionLabel, keyLabel } from '../engine/keys'

const TABS = [
  { id: 'graphics', label: 'Graphics' }, { id: 'sound', label: 'Sound' }, { id: 'language', label: 'Language' },
  { id: 'keys', label: 'Key bindings' }, { id: 'network', label: 'Network' },
]
const tab = ref('graphics')
const QUALITIES = [{ value: 'low', label: 'Low memory' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }]
const languages = computed(() => [{ code: '', name: '(system language)' }, ...catalog.value!.languages])
</script>

<template>
  <WxMenu>
    <WxTabs v-model="tab" :tabs="TABS">
      <div v-if="tab === 'graphics'" class="wx-grid">
        <WxSpin v-model="settings.wind" label="Wind particles?" icon="menu/display_wind_particles.png" :min="0" :max="100" :step="20" />
        <WxCheck v-model="settings.energy" label="Player energy?" icon="menu/display_energy.png" />
        <WxCheck v-model="settings.names" label="Player's name?" icon="menu/display_name.png" />
        <WxSpin v-model="settings.quality" label="Quality" icon="menu/fps.png" :choices="QUALITIES" />
        <WxCheck v-model="settings.touch" label="Touch controls?" icon="menu/left-right_mouse.png" />
      </div>
      <div v-else-if="tab === 'sound'" class="wx-grid">
        <WxSpin v-model="settings.music" label="Music volume" icon="menu/music_enable.png" :min="0" :max="100" :step="5" />
        <WxSpin v-model="settings.effects" label="Effects volume" icon="menu/sound_effects_enable.png" :min="0" :max="100" :step="5" />
      </div>
      <ul v-else-if="tab === 'language'" class="wx-list" role="listbox" aria-label="Language">
        <li v-for="l in languages" :key="l.code">
          <button type="button" role="option" :aria-selected="settings.language === l.code" @click="settings.language = l.code">{{ l.name }}</button>
        </li>
      </ul>
      <table v-else-if="tab === 'keys'" class="keys">
        <tr v-for="b in catalog!.keyBindings" :key="b.action + b.key"><td>{{ actionLabel(b.action) }}</td><td class="bold">{{ keyLabel(b) }}</td></tr>
      </table>
      <label v-else class="relay">
        <span class="bold">Relay server address:</span>
        <input v-model.trim="settings.relay" class="wx-input" type="url" placeholder="wss://relay.example.org" />
        <span class="small">The server that hosts network games. A link with ?server=… sets it too.</span>
      </label>
    </WxTabs>
  </WxMenu>
</template>

<style scoped>
.keys { border-collapse: collapse; width: 100%; }
.keys td { padding: 2px var(--margin); }
.keys tr:nth-child(odd) { background: var(--c-list-item); color: var(--c-text-light); }
.relay { display: grid; gap: var(--margin); max-width: 40rem; }
</style>
