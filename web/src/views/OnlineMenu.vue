<script setup lang="ts">
// NetworkConnectionMenu (menu/network_connection_menu.cpp) over the relay
// (server/): "Connect to game" takes the relay address (the original's
// "Server address:") and lists its rooms; "Host a game" opens one.
// The lobby (NetworkLobby.vue, the engine's NetworkMenu) follows. An invite
// link (invite.ts) joins its room at once, or once the player has a name.
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import WxMenu from '../components/WxMenu.vue'
import WxTabs from '../components/WxTabs.vue'
import WxSprite from '../components/WxSprite.vue'
import { art, catalog, DEFAULT_RELAY as origin, go, invite, network, settings } from '../store'
import { roomKey, sillyPassword } from '../invite'
import { play } from '../sound'
import { t } from '../i18n'

interface Room { name: string; version: string; locked: boolean; players: number }

const tabs = computed(() => [{ id: 'connect', label: t('Connect to game') }, { id: 'host', label: t('Host a game') }])
const tab = ref('connect')
const relay = computed(() => settings.relay || origin)
const rooms = ref<Room[]>([])
const selected = ref('')
const password = ref('')
// An invite link's key: its room's, unless a password is typed instead.
const linked = ref<{ room: string; key: string }>()
const linkedKey = computed(() => (!password.value && linked.value?.room === selected.value ? linked.value.key : undefined))
// A hosted game's password is a choice; checking it suggests a silly, unguessable one.
const locked = ref(false)
const hostPassword = ref('')
watch(locked, (on) => { if (on && !hostPassword.value) hostPassword.value = sillyPassword() })
const nickname = ref<HTMLInputElement>()
const gameName = ref(t('Warmux party'))
const messages = ref<{ text: string; error?: boolean }[]>([{ text: t('Have a good game!') }])

const say = (text: string, error = false) => messages.value.unshift({ text, error })

async function refresh() {
  try {
    const url = new URL('rooms', relay.value.replace(/^ws/, 'http').replace(/\/?$/, '/'))
    const res = await fetch(url)
    if (!res.ok) throw new Error(String(res.status))
    rooms.value = await res.json()
    if (!rooms.value.length) say(t('Sorry, currently, no game is waiting for players'))
  } catch {
    rooms.value = []
    say(t('Error: Unable to contact the relay server %s to search for an internet game', relay.value), true)
  }
}
onMounted(refresh)

// The engine gets the room's key, never its password (invite.ts).
async function ok() {
  const host = tab.value === 'host'
  const room = host ? gameName.value.trim() : selected.value
  if (!room) return say(host ? t('Please choose a game name') : t('Please select a game'), true)
  const secret = host ? (locked.value && hostPassword.value) : password.value
  const key = secret ? await roomKey(room, secret) : host ? undefined : linkedKey.value
  network.value = { relay: relay.value, role: host ? 'host' : 'join', room, password: key, nickname: settings.nickname.trim() || undefined }
  go('game')
}

// An invite: straight into its room with the saved name, else ask for one first.
watch(invite, (i) => {
  if (!i) return
  invite.value = undefined
  tab.value = 'connect'
  selected.value = i.room
  password.value = i.password ?? '' // an older link's
  linked.value = i.key ? { room: i.room, key: i.key } : undefined
  if (settings.nickname.trim()) return ok()
  say(t('Enter your name, then OK to join %s', i.room))
  nextTick(() => nickname.value?.focus())
}, { immediate: true })
</script>

<template>
  <WxMenu wide ok @ok="ok">
    <WxTabs v-model="tab" :tabs="tabs">
      <div v-if="tab === 'connect'" class="form option-page">
        <label class="field"><span>{{ t('Player\'s name?') }}</span><input ref="nickname" v-model="settings.nickname" class="wx-input" maxlength="32" autocomplete="nickname" /></label>
        <label class="field"><span>{{ t('Server address:') }}</span><input v-model.trim="settings.relay" class="wx-input" type="url" :placeholder="origin" @change="refresh" /></label>
        <label class="field"><span>{{ t('Password:') }}</span><input v-model="password" class="wx-input" type="password" :placeholder="linkedKey && '••••••••'" /></label>
        <div class="head">
          <p class="bold">{{ t('Public battles') }}</p>
          <WxSprite src="menu/refresh.png" :label="t('Refresh')" :w="32" :h="32" @click="play('clic'); refresh()" />
        </div>
        <ul class="wx-list rooms" role="listbox" :aria-label="t('Public battles')">
          <li v-for="r in rooms" :key="r.name">
            <button type="button" role="option" :aria-selected="selected === r.name" @click="selected = r.name" @dblclick="selected = r.name; ok()">
              <img v-if="r.locked" :src="art('menu/padlock.png')" :alt="t('Password')" />
              <span class="bold">{{ r.name }}</span>
              <span class="small">{{ r.players }} · {{ r.version }}{{ r.version !== catalog?.version ? ' ⚠' : '' }}</span>
            </button>
          </li>
        </ul>
      </div>
      <div v-else class="form option-page">
        <label class="field"><span>{{ t('Player\'s name?') }}</span><input v-model="settings.nickname" class="wx-input" maxlength="32" autocomplete="nickname" /></label>
        <label class="field"><span>{{ t('Game name:') }}</span><input v-model="gameName" class="wx-input" maxlength="32" /></label>
        <div class="field">
          <label class="lock"><input v-model="locked" type="checkbox" class="check" :style="{ '--check': `url(${art('menu/check.png')})` }" />{{ t('Password:') }}</label>
          <input v-model="hostPassword" class="wx-input" :disabled="!locked" :aria-label="t('Password')" autocomplete="off" spellcheck="false" />
        </div>
      </div>
    </WxTabs>
     <ul class="msgs wx-box" aria-live="polite">
      <li v-for="(m, i) in messages.slice(0, 6)" :key="i" :class="{ error: m.error }">{{ m.text }}</li>
    </ul>
  </WxMenu>
</template>

<style scoped>
.form { display: grid; gap: var(--margin); align-content: start; height: auto; font-size: var(--f-option-tab); } /* network_menu: adaptive medium → big */
.field { display: grid; grid-template-columns: minmax(7em, 1fr) 2fr; align-items: center; gap: var(--gap); font-weight: var(--bold); }
.field .wx-input { font-size: inherit; color: var(--c-text-light); text-shadow: var(--text-shadow); background: transparent; }
/* CheckBox (gui/check_box.cpp): the menu/check sprite, a green tick over a red cross. */
.lock { display: flex; align-items: center; gap: var(--margin); }
.check {
  appearance: none; flex: none; margin: 0; width: max(var(--hit), calc(16 * var(--px))); height: max(var(--hit), calc(16 * var(--px)));
  background: var(--check) 50% 100% / auto 200% no-repeat; image-rendering: pixelated;
}
.check:checked { background-position-y: 0; }
.field .wx-input:disabled { opacity: 0.5; }
/* Phones upright: each label over its field, which then shows a whole generated password. */
@media (max-width: 640px) { .field { grid-template-columns: 1fr; gap: var(--margin); } }
.head { display: flex; align-items: center; justify-content: space-between; font-size: var(--f-medium); }
.rooms { min-height: calc(100 * var(--px)); border: 1px solid var(--c-box-border); font-size: var(--f-medium); }
.rooms button { display: flex; align-items: center; gap: var(--gap); }
.rooms img { width: 16px; }
/* MsgBox: white bold lines under the tabs. */
.msgs {
  list-style: none; margin: var(--gap) 0 0; flex: 0 0 32%; overflow: hidden;
  color: var(--c-text-light); font-weight: var(--bold); text-shadow: var(--text-shadow);
  font-size: clamp(var(--f-medium), calc(16 * 100vh / 420), calc(24 * var(--px)));
}
.msgs .error { color: var(--c-title); }
</style>
