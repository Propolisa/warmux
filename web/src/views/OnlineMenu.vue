<script setup lang="ts">
// NetworkConnectionMenu (menu/network_connection_menu.cpp) over the relay
// (server/): "Connect to game" lists the relay's rooms, "Host a game" opens
// one. The engine's own network lobby takes over once the game starts.
import { computed, onMounted, ref } from 'vue'
import WxMenu from '../components/WxMenu.vue'
import WxTabs from '../components/WxTabs.vue'
import WxSprite from '../components/WxSprite.vue'
import { art, catalog, go, network, settings } from '../store'
import { play } from '../sound'

interface Room { name: string; version: string; locked: boolean; players: number }

const TABS = [{ id: 'connect', label: 'Connect to game' }, { id: 'host', label: 'Host a game' }, { id: 'relay', label: 'Relay server' }]
const tab = ref('connect')
const origin = location.origin
const relay = computed(() => settings.relay || origin)
const rooms = ref<Room[]>([])
const selected = ref('')
const password = ref('')
const gameName = ref('Warmux party')
const messages = ref<{ text: string; error?: boolean }[]>([{ text: 'Have a good game!' }])

const say = (text: string, error = false) => messages.value.unshift({ text, error })

async function refresh() {
  try {
    const url = new URL('rooms', relay.value.replace(/^ws/, 'http').replace(/\/?$/, '/'))
    const res = await fetch(url)
    if (!res.ok) throw new Error(String(res.status))
    rooms.value = await res.json()
    if (!rooms.value.length) say('Sorry, currently, no game is waiting for players')
  } catch {
    rooms.value = []
    say(`Error: Unable to contact the relay server ${relay.value} to search for an internet game`, true)
  }
}
onMounted(refresh)

function ok() {
  const room = tab.value === 'host' ? gameName.value.trim() : selected.value
  if (!room) return say(tab.value === 'host' ? 'Please choose a game name' : 'Please select a game', true)
  network.value = { relay: relay.value, role: tab.value === 'host' ? 'host' : 'join', room, password: password.value || undefined }
  go('game')
}
</script>

<template>
  <WxMenu bg="menu/background_network.jpg" ok @ok="ok">
    <WxTabs v-model="tab" :tabs="TABS">
      <div v-if="tab === 'connect'" class="form">
        <div class="head">
          <p class="bold">Public battles</p>
          <WxSprite src="menu/refresh.png" label="Refresh" :w="32" :h="32" @click="play('clic'); refresh()" />
        </div>
        <ul class="wx-list rooms" role="listbox" aria-label="Public battles">
          <li v-for="r in rooms" :key="r.name">
            <button type="button" role="option" :aria-selected="selected === r.name" @click="selected = r.name" @dblclick="selected = r.name; ok()">
              <img v-if="r.locked" :src="art('menu/padlock.png')" alt="Password" />
              <span class="bold">{{ r.name }}</span>
              <span class="small">{{ r.players }} · {{ r.version }}{{ r.version !== catalog?.version ? ' ⚠' : '' }}</span>
            </button>
          </li>
        </ul>
        <label class="field"><span>Password:</span><input v-model="password" class="wx-input" type="password" /></label>
      </div>
      <div v-else-if="tab === 'host'" class="form">
        <label class="field"><span>Game name:</span><input v-model="gameName" class="wx-input" maxlength="32" /></label>
        <label class="field"><span>Password:</span><input v-model="password" class="wx-input" type="password" /></label>
      </div>
      <div v-else class="form">
        <label class="field"><span>Server address:</span><input v-model.trim="settings.relay" class="wx-input" type="url" :placeholder="origin" /></label>
        <p class="small">Every player connects to this relay. A link with ?server=… sets it too.</p>
      </div>
    </WxTabs>
    <ul class="msgs wx-box" aria-live="polite">
      <li v-for="(m, i) in messages.slice(0, 4)" :key="i" :class="{ error: m.error }">{{ m.text }}</li>
    </ul>
  </WxMenu>
</template>

<style scoped>
.form { display: grid; gap: var(--gap); align-content: start; }
.head { display: flex; align-items: center; justify-content: space-between; }
.rooms { min-height: calc(120 * var(--px)); border: 1px solid var(--c-box-border); }
.rooms button { display: flex; align-items: center; gap: var(--gap); }
.rooms img { width: 16px; }
.field { display: grid; grid-template-columns: minmax(7em, 1fr) 2fr; align-items: center; gap: var(--gap); }
.msgs { list-style: none; margin: var(--margin) 0 0; flex: none; font-size: var(--f-small); max-height: calc(5.5 * var(--f-small) * 1.25 + 10px); overflow: hidden; }
.msgs .error { color: var(--c-title); }
</style>
