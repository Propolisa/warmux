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
import WxCheckbox from '../components/WxCheckbox.vue'
import ServerPicker from '../components/ServerPicker.vue'
import { art, catalog, DEFAULT_RELAY as origin, go, invite, network, settings } from '../store'
import { roomKey, seatToken, sillyPassword } from '../invite'
import { play } from '../sound'
import { t } from '../i18n'

/** The relay's room list (server/protocol.js): `players` connected; a `running` match has `seats` (some may be away);
 *  its `activity` (none from an older relay), since `lastActive` (ms): an abandoned room may be taken over or deleted. */
interface Room { name: string; version: string; locked: boolean; players: number; running?: boolean; seats?: number
  activity?: 'active' | 'idle' | 'abandoned'; lastActive?: number }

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
const messages = ref<{ text: string; error?: boolean; list?: boolean }[]>([{ text: t('Have a good game!') }])

const say = (text: string, error = false, list = false) => messages.value.unshift({ text, error, list })
const relayHttp = (path: string) => new URL(path, relay.value.replace(/^ws/, 'http').replace(/\/?$/, '/'))
const listedAt = ref(Date.now())
const idleFor = (r: Room) => t('Idle for %s min', Math.max(0, Math.round((listedAt.value - (r.lastActive ?? listedAt.value)) / 60_000)))

async function refresh() {
  messages.value = messages.value.filter((m) => !m.list) // what the list says is the latest list's
  try {
    const res = await fetch(relayHttp('rooms'))
    if (!res.ok) throw new Error(String(res.status))
    rooms.value = await res.json()
    listedAt.value = Date.now()
    if (!rooms.value.length) say(t('Sorry, currently, no game is waiting for players'), false, true)
  } catch {
    rooms.value = []
    say(t('Error: Unable to contact the relay server %s to search for an internet game', relay.value), true, true)
  }
}
onMounted(refresh)
watch(relay, refresh) // picked, or the followed server moved (servers.ts)

// The engine gets the room's key, never its password (invite.ts).
async function ok() {
  const host = tab.value === 'host'
  const room = host ? gameName.value.trim() : selected.value
  if (!room) return say(host ? t('Please choose a game name') : t('Please select a game'), true)
  const secret = host ? (locked.value && hostPassword.value) : password.value
  const key = secret ? await roomKey(room, secret) : host ? undefined : linkedKey.value
  network.value = { relay: relay.value, role: host ? 'host' : 'join', room, password: key, nickname: settings.nickname.trim() || undefined,
    seat: seatToken(relay.value, room) }
  go('game')
}

// An abandoned room (server/protocol.js, "Activity"): anyone may host it
// afresh under its name, its players sent back to their menu, or delete it.
// The relay lets the first one do it; the others are told.
function takeOver(r: Room) {
  play('clic')
  network.value = { relay: relay.value, role: 'host', room: r.name, nickname: settings.nickname.trim() || undefined,
    seat: seatToken(relay.value, r.name), takeover: true }
  go('game')
}
async function remove(r: Room) {
  play('clic')
  const status = await fetch(relayHttp(`close/${encodeURIComponent(r.name)}`), { method: 'POST' }).then((res) => res.status, () => 0)
  if (status === 200) say(t('The room %s was deleted.', r.name))
  else say(status ? t('Someone else took this room over or deleted it first.') : t('Unable to contact the relay server %s.', relay.value), true)
  await refresh()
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
        <ServerPicker />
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
              <span class="small">{{ r.running ? t('%s / %s online, playing', r.players, r.seats ?? r.players) : r.players }}<template v-if="r.version !== catalog?.version"> · ⚠ {{ r.version }}</template></span>
              <span v-if="r.activity === 'idle'" class="badge small">{{ idleFor(r) }}</span>
              <span v-else-if="r.activity === 'abandoned'" class="badge abandoned small">{{ t('Abandoned') }}</span>
            </button>
            <span v-if="r.activity === 'abandoned' && !r.locked" class="actions">
              <button type="button" class="action small bold" @click="takeOver(r)">{{ t('Take over') }}</button>
              <button type="button" class="action danger small bold" @click="remove(r)">{{ t('Delete') }}</button>
            </span>
          </li>
        </ul>
      </div>
      <div v-else class="form option-page">
        <label class="field"><span>{{ t('Player\'s name?') }}</span><input v-model="settings.nickname" class="wx-input" maxlength="32" autocomplete="nickname" /></label>
        <ServerPicker />
        <label class="field"><span>{{ t('Game name:') }}</span><input v-model="gameName" class="wx-input" maxlength="32" /></label>
        <div class="field">
          <WxCheckbox v-model="locked" :label="t('Password:')" />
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
.field .wx-input:disabled { opacity: 0.5; }
/* Phones upright: each label over its field, which then shows a whole generated password. */
@media (max-width: 640px) { .field { grid-template-columns: 1fr; gap: var(--margin); } }
.head { display: flex; align-items: center; justify-content: space-between; font-size: var(--f-medium); }
.rooms { min-height: calc(100 * var(--px)); padding: 2px; border: 1px solid var(--c-box-border); border-radius: var(--radius-s); font-size: var(--f-medium); }
.rooms button { display: flex; align-items: center; gap: var(--gap); }
.rooms img { width: 16px; }
.rooms li:has(.actions) { display: flex; align-items: center; flex-wrap: wrap; }
.rooms li:has(.actions) > button { flex: 1; }
.badge { padding: 0 0.4em; border: 1px solid currentColor; border-radius: var(--radius-s); opacity: 0.8; }
.badge.abandoned { border-color: var(--c-danger); color: var(--c-danger); opacity: 1; }
.actions { display: flex; gap: var(--gap); padding: 0 var(--gap); }
.action {
  min-height: var(--hit); padding: 0 var(--gap); border: 1px solid currentColor; border-radius: var(--radius-s); background: none; color: inherit; font: inherit;
}
.action:hover, .action:focus-visible { border-color: var(--c-accent); color: var(--c-accent); background: var(--c-hover-bg); outline: none; }
.action.danger:hover, .action.danger:focus-visible { border-color: var(--c-danger); color: var(--c-danger); }
/* MsgBox: white bold lines under the tabs. */
.msgs {
  list-style: none; margin: var(--gap) 0 0; flex: 0 0 32%; overflow: hidden;
  color: var(--c-text-light); font-weight: var(--bold); text-shadow: var(--text-shadow);
  font-size: clamp(var(--f-medium), calc(16 * 100vh / 420), calc(24 * var(--px)));
}
.msgs .error { color: var(--c-danger); }
</style>
