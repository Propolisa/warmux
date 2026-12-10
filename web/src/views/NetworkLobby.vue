<script setup lang="ts">
import { revealSelected } from '../scroll'
// NetworkMenu (menu/network_menu.cpp), drawn by the page from the engine's
// `lobby` snapshots (web/lobby.cpp): every player's teams (one's own are
// editable: team, alliance, characters, player name), the map (the master
// picks it), the players and their ready state, the chat, and OK: a client
// validates, the master starts. Rules stay in the engine (it answers with
// chat lines and questions); Cancel leaves the game.
import { computed, nextTick, ref, watch } from 'vue'
import WxMenu from '../components/WxMenu.vue'
import WxTabs from '../components/WxTabs.vue'
import WxSpin from '../components/WxSpin.vue'
import InviteLink from '../components/InviteLink.vue'
import type { Lobby, LobbyTeam } from '../engine/bridge'
import { command, hostNotice } from '../engine/session'
import { art, catalog } from '../store'
import { play } from '../sound'
import { t } from '../i18n'

const props = defineProps<{ lobby: Lobby }>()
const emit = defineEmits<{ leave: [] }>()
const l = computed(() => props.lobby)

const GROUP_COLORS = ['#000', '#f00', '#0f0', '#00f', 'rgb(68 120 51)', '#ff69b4', '#ff0', 'rgb(255 192 0)'] // TeamGroup::Colors
const PLAYER = { none: 'human', default: 'ai', dumb: 'ai_dumb', strong: 'ai_strong' } as Record<string, string>
const wide = matchMedia('(min-width: 641px) and (min-height: 480px)').matches
const tabs = computed(() => wide ? [{ id: 'teams', label: `${t('Teams')} - ${t('Map')}` }] : [{ id: 'teams', label: t('Teams') }, { id: 'map', label: t('Map') }])
const tab = ref('teams')

const info = (id: string) => catalog.value!.teams.find((c) => c.id === id)
const mine = computed(() => l.value.teams.filter((x) => x.local))
const send = (cmd: Parameters<typeof command>[0]) => command(cmd)

// The engine's spin button: one team more or less (it picks an unused team).
const teamCount = computed({
  get: () => mine.value.length,
  set: (n: number) => send({ type: 'lobby-teams', count: n }),
})
// The team logo: the next team nobody plays (NetworkTeamsSelectionBox::NextTeam).
function changeTeam(team: LobbyTeam, d: number) {
  const used = new Set(l.value.teams.map((x) => x.id))
  const ids = l.value.choices
  const i = ids.indexOf(team.id)
  for (let k = 1; k < ids.length; k++) {
    const id = ids[(((i + d * k) % ids.length) + ids.length) % ids.length]
    if (!used.has(id)) { play('clic'); return send({ type: 'lobby-team', team: team.id, id }) }
  }
}
const setTeam = (team: LobbyTeam, change: { group?: number; characters?: number; player?: string }) => send({ type: 'lobby-team', team: team.id, ...change })
const maxCharacters = (team: LobbyTeam) => Math.min(10, info(team.id)?.characters.length ?? 10)

// Maps the master may pick, previews from the catalog (map_selection_box.cpp).
const maps = computed(() => l.value.maps.map((id) => catalog.value!.maps.find((m) => m.id === id) ?? { id, name: id, preview: null }))
const map = computed(() => catalog.value!.maps.find((m) => m.id === l.value.map))
const previews = ref<HTMLElement>()
watch([previews, () => l.value.map, tab], () => nextTick(() => revealSelected(previews.value, 'center')), { immediate: true })

const others = computed(() => l.value.players.filter((p) => !p.me))
const readyCount = computed(() => others.value.filter((p) => p.ready).length)
const mode = computed(() => (l.value.master ? (l.value.server ? t('Server mode') : t('Master mode')) : t('Client mode')))

// The chat box (TalkBox): newest line visible, Enter or the button sends.
const line = ref('')
const log = ref<HTMLElement>()
watch(() => l.value.chat.length, () => nextTick(() => log.value?.scrollTo({ top: log.value.scrollHeight })), { immediate: true })
function say() {
  if (!line.value.trim()) return
  send({ type: 'lobby-chat', text: line.value })
  line.value = ''
}

function ok() { send({ type: 'lobby-ready' }) }
</script>

<template>
  <WxMenu class="lobby" bg="menu/background_network.jpg" ok :back="() => emit('leave')" @ok="ok">
    <p v-if="hostNotice" class="host-notice notice title" role="status">{{ hostNotice }}</p>
    <WxTabs v-model="tab" :tabs="tabs">
      <div class="teams-map">
        <div v-if="tab === 'teams'" class="teams wx-box">
          <WxSpin v-model="teamCount" class="count" :label="t('Number of teams:')" icon="menu/team_number.png" :min="0" :max="l.maxTeams" />
          <div class="team-grid" :aria-label="t('Teams')">
            <div v-for="team in l.teams" :key="team.id" class="team" :class="{ remote: !team.local }" :data-team="team.id">
              <div class="who">
                <div class="line">
                  <img class="pic" :src="art(`menu/player_${team.local ? 'local' : 'remote'}_${PLAYER[team.ai] ?? 'human'}.png`)" alt="" />
                  <button type="button" class="pic" :disabled="!team.local || l.waiting" :aria-label="t('Team: %s (change)', info(team.id)?.name ?? team.name)"
                          @click="changeTeam(team, 1)" @contextmenu.prevent="changeTeam(team, -1)">
                    <img :src="info(team.id)?.flag ?? ''" alt="" />
                  </button>
                  <div class="names">
                    <p class="title team-name">{{ team.local ? t('%s Team', team.name) : t('%s Team - Remote', team.name) }}</p>
                    <p class="bold small">{{ t('Head commander') }}</p>
                  </div>
                  <button type="button" class="group" :style="{ background: GROUP_COLORS[team.group] }" :aria-label="t('Alliance (change)')"
                          :disabled="!team.local || l.waiting" @click="play('clic'); setTeam(team, { group: (team.group + 1) % 8 })" />
                </div>
                <input v-if="team.local" class="wx-input small" :value="team.player" :disabled="l.waiting" :aria-label="t('Player name')" maxlength="40"
                       @change="setTeam(team, { player: ($event.target as HTMLInputElement).value.trim() })" />
                <p v-else class="small bold player">{{ team.player }}</p>
              </div>
              <WxSpin v-if="team.local" class="chars" :model-value="team.characters" :label="t('Number of characters')" icon="menu/i_play.png"
                      :min="1" :max="maxCharacters(team)" @update:model-value="setTeam(team, { characters: $event as number })" />
              <p v-else class="chars small bold">{{ team.characters }} × <img :src="art('menu/i_play.png')" :alt="t('characters')" /></p>
            </div>
          </div>
        </div>
        <div v-if="tab === 'map' || wide" class="maps wx-box">
          <ul ref="previews" class="previews" role="listbox" :aria-label="t('Map')" :aria-disabled="!l.master">
            <li v-for="m in maps" :key="m.id">
              <button type="button" role="option" :aria-selected="m.id === l.map" :disabled="!l.master" :title="m.name"
                      @click="play('clic'); send({ type: 'lobby-map', id: m.id })">
                <img :src="m.preview ?? ''" :alt="m.name" loading="lazy" />
              </button>
            </li>
          </ul>
          <p class="bold small center">{{ map?.name ?? l.map }}</p>
        </div>
      </div>
    </WxTabs>

    <div class="bottom">
      <div class="status wx-box">
        <div class="head">
          <div>
            <p class="mode title">{{ mode }}</p>
            <p class="small bold">{{ t('Game mode') }}: {{ l.mode }}</p>
          </div>
          <InviteLink />
        </div>
        <ul class="players" :aria-label="t('Players')">
          <li v-for="p in l.players" :key="p.id" :class="{ me: p.me }">
            <span class="dot" :class="{ ready: p.ready || p.master }" />
            <span class="bold">{{ p.name }}</span>
            <span class="small">{{ p.master ? t('(host)') : p.ready ? t('ready') : t('not ready') }}</span>
            <img v-for="id in p.teams" :key="id" class="flag" :src="info(id)?.flag ?? ''" :alt="info(id)?.name ?? id" :title="info(id)?.name ?? id" />
          </li>
        </ul>
        <p v-if="l.master" class="small bold ready-count" role="status">{{ t('%s / %s ready', readyCount, others.length) }}</p>
        <p v-else-if="l.waiting" class="small bold ready-count" role="status">{{ t('Waiting for the server. All you can do is cancel or chat!') }}</p>
      </div>
      <div class="chat wx-box">
        <ul ref="log" class="log" :aria-label="t('Chat')" aria-live="polite">
          <li v-if="hostNotice" class="host-notice">{{ hostNotice }}</li>
          <li v-for="(c, i) in l.chat" :key="i" :style="{ color: c.color }">{{ c.text }}</li>
        </ul>
        <form class="say" @submit.prevent="say">
          <!-- Enter by keydown: SDL prevents the default of keys outside text (no implicit submit) -->
          <input v-model="line" class="wx-input small" maxlength="200" :aria-label="t('Chat')" :placeholder="t('Chat')" @keydown.esc.stop @keydown.enter.prevent="say" />
          <button type="submit" class="send" :style="{ backgroundImage: `url(${art('menu/send_txt.png')})` }" :aria-label="t('Send')" />
        </form>
      </div>
    </div>
    <p class="hint small bold">{{ l.master ? t('OK starts the game once everyone is ready') : l.waiting ? t('Waiting for the host to start the game') : t('Pick your team(s), then OK: ready') }}</p>
  </WxMenu>
</template>

<style scoped>
.lobby :deep(.content) { gap: var(--margin); }
.teams-map { display: flex; flex-direction: column; gap: var(--gap); min-height: 100%; }
.teams { display: flex; gap: var(--gap); align-items: flex-start; flex: 1; border-width: calc(3 * var(--px)); }
.count { flex: none; width: calc(120 * var(--px)); align-self: stretch; border-right: 1px solid var(--c-text-light); }
.count :deep(.label) { font-size: var(--f-small); }
.team-grid { flex: 1; min-width: 0; display: grid; gap: calc(10 * var(--px)); align-content: start; grid-template-columns: repeat(auto-fill, minmax(min(100%, calc(440 * var(--px))), 1fr)); }
.team { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: var(--margin); padding: calc(4 * var(--px)); min-width: 0; }
.team.remote { opacity: 0.85; }
.who { flex: 1; min-width: 0; display: grid; gap: var(--margin); }
.line { display: flex; align-items: center; gap: 2px; }
.pic { flex: none; padding: 0; border: 0; background: none; min-width: var(--hit); min-height: var(--hit); display: grid; place-items: center; }
img.pic, .pic img { width: calc(40 * var(--px)); height: calc(40 * var(--px)); object-fit: contain; }
.names { flex: 1; min-width: 0; }
.names p { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.team-name { font-size: var(--f-medium); }
.remote .team-name { color: var(--c-text); }
.player { color: rgb(160 160 160); text-shadow: var(--text-shadow); } /* light_gray_color: a remote player's name */
.group {
  flex: none; width: max(var(--hit), calc(36 * var(--px))); aspect-ratio: 1; border-radius: 50%;
  border: var(--border) solid var(--c-box-border);
  box-shadow: inset 0 calc(-4 * var(--px)) calc(6 * var(--px)) rgb(0 0 0 / 0.35), inset 0 calc(3 * var(--px)) calc(4 * var(--px)) rgb(255 255 255 / 0.55);
}
.group:disabled, .pic:disabled { cursor: default; opacity: 1; }
/* Its label on one line, however long in the language (the team's name gives way). */
.chars { min-width: calc(120 * var(--px)); height: auto; text-align: center; margin: 0; }
.chars :deep(.label) { font-size: var(--f-small); white-space: nowrap; }
.chars img { width: calc(20 * var(--px)); vertical-align: middle; }
.maps { flex: none; border-width: calc(3 * var(--px)); }
.previews { list-style: none; margin: 0; padding: 0; display: flex; gap: var(--margin); overflow-x: auto; }
.previews button { padding: var(--margin); border: 0; background: none; }
.previews button:not(:disabled):hover { background: var(--c-list-hover); }
.previews button[aria-selected='true'] { background: var(--c-list-selected); }
.previews button:disabled:not([aria-selected='true']) { opacity: 0.6; }
.previews img { height: calc(90 * var(--px)); max-width: none; aspect-ratio: 4 / 3; object-fit: contain; }
.center { text-align: center; }
/* The options box (mode, players, ready) beside the chat (TalkBox), a quarter of the height. */
.bottom { flex: none; display: flex; gap: var(--margin); height: clamp(calc(110 * var(--px)), 25vh, calc(200 * var(--px))); }
.status { flex: 0 0 clamp(150px, 28%, calc(260 * var(--px))); overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
/* The modes beside the invite, the players in columns where they fit: all in view on a phone. */
.head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0 var(--margin); }
.mode { font-size: var(--f-medium); }
.players { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px var(--gap); grid-template-columns: repeat(auto-fill, minmax(min(100%, calc(120 * var(--px))), 1fr)); }
.players li { display: flex; align-items: center; gap: var(--margin); min-width: 0; }
.players li .bold { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.players .me .bold { color: var(--c-title); }
.players .flag { width: calc(18 * var(--px)); height: calc(18 * var(--px)); object-fit: contain; }
.log .host-notice { color: var(--c-title); }
.dot { width: 10px; height: 10px; border-radius: 50%; background: rgb(200 60 60); flex: none; }
.dot.ready { background: rgb(60 200 60); }
.chat { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: var(--margin); }
.log {
  flex: 1; min-height: 0; overflow-y: auto; list-style: none; margin: 0; padding: 0;
  font-weight: var(--bold); font-size: var(--f-small); text-shadow: var(--text-shadow);
}
.say { display: flex; gap: var(--margin); }
.say input { flex: 1; min-width: 0; }
.send { flex: none; width: max(var(--hit), calc(26 * var(--px))); height: max(var(--hit), calc(26 * var(--px))); border: 0; background: center / contain no-repeat; }
.hint { text-align: center; color: var(--c-text-light); text-shadow: var(--text-shadow); margin: 0; }
/* Landscape phones: a taller, wider options box (two columns of players). */
@media (max-height: 480px) {
  .bottom { height: 30vh; }
  .status { flex-basis: 40%; }
}
@media (max-width: 640px) {
  .teams { flex-direction: column; align-items: stretch; }
  .count { align-self: center; border-right: 0; }
  .team-grid { grid-template-columns: 1fr; }
}
</style>
