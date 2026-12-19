<script setup lang="ts">
// The server (relay) in use and the list to pick another (servers.ts): Automatic,
// the public servers, those seen before (links, QR codes, typed addresses), or an
// address typed here. A field like the others; the list opens over the page under it.
// Each server shows what it tells about itself (GET /info) and its ping.
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { DEFAULT_RELAY, settings } from '../store'
import {
  contactLink, flag, forget, infos, known, listServers, pings, published, refreshServers, survey, useAddress, useAuto, useServer,
  type ListedServer,
} from '../servers'
import { play } from '../sound'
import { t } from '../i18n'

const open = ref(false)
const custom = ref('')
const root = ref<HTMLElement>()
const field = ref<HTMLButtonElement>()
const panel = ref<HTMLElement>()
const lists = computed(() => listServers(DEFAULT_RELAY, published.value, known))
const all = computed(() => [...lists.value.publicServers, ...lists.value.seen])
const inUse = computed(() => settings.relay || DEFAULT_RELAY)
/** Players without WebRTC can only play where the server relays the game itself: tell them which. */
const noWebRtc = typeof RTCPeerConnection === 'undefined'

const same = (a: string, b: string) => a.replace(/\/$/, '').toLowerCase() === b.replace(/\/$/, '').toLowerCase()
const host = (address: string) => { try { return new URL(address.replace(/^ws/, 'http')).host } catch { return address } }
const infoOf = (s: ListedServer) => infos.get(s.address) ?? s.known?.info
const nameOf = (s: ListedServer) => infoOf(s)?.name || (s.isDefault ? t('Warmux public relay') : host(s.address))
const metaOf = (s: ListedServer) => {
  const info = infoOf(s)
  return [info?.location, info?.maintainer && t('by %s', info.maintainer)].filter(Boolean).join(' · ')
}
const linkOf = (s: ListedServer) => { const c = infoOf(s)?.contact; return c ? contactLink(c) : undefined }
const isCurrent = (s: ListedServer) => !settings.relayAuto && (s.key && settings.relayKey ? s.key === settings.relayKey : same(s.address, inUse.value))
const pingText = (address: string) => {
  const ms = pings.get(address)
  return ms === undefined ? '…' : ms === null ? t('offline') : t('%s ms', ms)
}
const pingClass = (address: string) => {
  const ms = pings.get(address)
  return ms === undefined ? '' : ms === null ? 'bad' : ms < 150 ? 'good' : 'fair'
}
const current = computed(() => all.value.find((s) => same(s.address, inUse.value)) ?? { address: inUse.value })
const groups = computed(() => [
  { title: t('Public servers'), servers: lists.value.publicServers },
  { title: t('Seen before'), servers: lists.value.seen },
].filter((g) => g.servers.length))

function close(refocus = false) {
  open.value = false
  if (refocus) void nextTick(() => field.value?.focus())
}
function toggle() {
  play('clic')
  open.value = !open.value
  if (!open.value) return
  void refreshServers(); void survey(all.value)
  void nextTick(fit)
}
/** The list takes the room left under the field in the tab's page (which clips what overflows
 *  it), scrolling inside; where that's too little, the page scrolls to make room. */
const room = ref<string>()
function fit() {
  const box = field.value?.closest('[role=tabpanel]')?.getBoundingClientRect()
  const below = field.value?.getBoundingClientRect().bottom
  if (!box || below === undefined) return
  const px = box.bottom - below - 12
  room.value = px >= 180 ? `${px}px` : '180px'
  if (px < 180) void nextTick(() => panel.value?.scrollIntoView?.({ block: 'nearest' }))
}
// Servers that appear while the list is open (a check found them) are surveyed too.
watch(() => all.value.map((s) => s.address).join(' '), () => { if (open.value) void survey(all.value.filter((s) => !pings.has(s.address))) })
// A press anywhere else closes it.
const outside = (e: PointerEvent) => { if (open.value && root.value && !root.value.contains(e.target as Node)) close() }
addEventListener('pointerdown', outside, true)
onBeforeUnmount(() => removeEventListener('pointerdown', outside, true))
// Escape closes the list only, not the menu (WxMenu listens on the window).
function onEscape(e: KeyboardEvent) {
  if (!open.value) return
  e.stopPropagation()
  close(true)
}

function pick(s: ListedServer) {
  play('clic')
  useServer(settings, s, DEFAULT_RELAY, infoOf(s))
  close(true)
}
function auto() {
  play('clic')
  useAuto(settings)
  close(true)
}
async function useCustom() {
  let address = custom.value.trim()
  if (!address) return
  if (!/^[a-z]+:\/\//i.test(address)) address = `wss://${address}`
  play('clic')
  await useAddress(settings, address.replace(/^http/i, 'ws'), DEFAULT_RELAY)
  custom.value = ''
  close(true)
}
</script>

<template>
  <div ref="root" class="picker" @keydown.esc="onEscape">
    <span class="label">{{ t('Server:') }}</span>
    <div class="anchor">
      <button ref="field" type="button" class="field" :class="{ open }" aria-haspopup="listbox" :aria-expanded="open" :title="inUse" @click="toggle">
        <span class="name">{{ flag(infoOf(current)?.country) }} {{ nameOf(current) }}</span>
        <span v-if="settings.relayAuto" class="tag">{{ t('Automatic') }}</span>
        <span v-if="pings.has(current.address)" class="ping" :class="pingClass(current.address)">{{ pingText(current.address) }}</span>
        <span class="caret" aria-hidden="true"></span>
      </button>
      <div v-if="open" ref="panel" class="panel" :style="room && { maxHeight: `min(${room}, 60vh)` }">
        <ul class="list" role="listbox" :aria-label="t('Servers')">
          <li class="row" :class="{ on: settings.relayAuto }">
            <button type="button" role="option" class="main" :aria-selected="settings.relayAuto" @click="auto">
              <span class="name">{{ t('Automatic') }}</span>
              <span class="meta">{{ t('the newest public server that answers') }}</span>
            </button>
          </li>
          <template v-for="group in groups" :key="group.title">
            <li class="section" role="presentation">{{ group.title }}</li>
            <li v-for="s in group.servers" :key="s.address" class="row" :class="{ on: isCurrent(s), down: pings.get(s.address) === null }">
              <button type="button" role="option" class="main" :aria-selected="isCurrent(s)" :title="s.address" @click="pick(s)">
                <span class="name">{{ flag(infoOf(s)?.country) }} {{ nameOf(s) }}</span>
                <span v-if="metaOf(s)" class="meta">{{ metaOf(s) }}</span>
                <span v-if="noWebRtc && infoOf(s)?.relayData" class="meta" :title="t('Players without WebRTC can play here too')">{{ t('no WebRTC needed') }}</span>
              </button>
              <span class="ping" :class="pingClass(s.address)">{{ pingText(s.address) }}</span>
              <a v-if="linkOf(s)" class="icon" :href="linkOf(s)" target="_blank" rel="noopener noreferrer"
                :title="infoOf(s)!.contact" :aria-label="infoOf(s)!.contact">{{ linkOf(s)!.startsWith('mailto:') ? '✉' : '↗' }}</a>
              <button v-if="s.known && !isCurrent(s)" type="button" class="icon forget" :aria-label="t('Forget %s', nameOf(s))" :title="t('Forget')"
                @click="play('clic'); forget(s.known)">✕</button>
            </li>
          </template>
        </ul>
        <form class="custom" @submit.prevent="useCustom">
          <input v-model="custom" class="wx-input" type="text" inputmode="url" :placeholder="t('Other server: wss://…')" :aria-label="t('Server address:')"
            autocomplete="off" spellcheck="false" />
          <button type="submit" class="use" :disabled="!custom.trim()">{{ t('Use') }}</button>
        </form>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Laid out as the menu's other fields (label, then the control). */
.picker { display: grid; grid-template-columns: minmax(7em, 1fr) 2fr; align-items: center; gap: var(--gap); font-weight: var(--bold); }
@media (max-width: 640px) { .picker { grid-template-columns: 1fr; gap: var(--margin); } }
.anchor { position: relative; min-width: 0; }

/* The control: a text box's frame and text, with a caret. */
.field {
  display: flex; align-items: center; gap: var(--gap); width: 100%; min-height: var(--hit); padding: 0 var(--margin);
  border: 1px solid var(--c-box-border); border-radius: var(--radius-s); background: transparent; text-align: start;
  color: var(--c-text-light); text-shadow: var(--text-shadow); font-weight: var(--bold);
}
.field:hover, .field.open { background: rgb(255 255 255 / 0.18); }
.field .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.field .tag { flex: none; font-size: var(--f-small); opacity: 0.85; }
/* (a drawn chevron: the font has no ▾) */
.caret { flex: none; width: 0.45em; height: 0.45em; margin: 0 0.2em 0.2em; border: solid currentColor; border-width: 0 0.12em 0.12em 0; rotate: 45deg; transition: rotate var(--dur), margin var(--dur); }
.field.open .caret { rotate: 225deg; margin-block: 0.2em 0; }

/* The list, over what follows. */
.panel {
  position: absolute; z-index: 5; inset-inline: 0; top: calc(100% + var(--margin));
  display: flex; flex-direction: column; max-height: min(calc(320 * var(--px)), 60vh);
  background: rgb(250 250 250); border: 1px solid var(--c-box-border); border-radius: var(--radius);
  box-shadow: 0 calc(6 * var(--px)) calc(18 * var(--px)) rgb(0 0 0 / 0.3);
  font-size: var(--f-medium); font-weight: normal; color: var(--c-text); text-shadow: none; overflow: hidden;
}
.list { list-style: none; margin: 0; padding: var(--margin); overflow-y: auto; flex: 1; min-height: 0; }
.section {
  padding: var(--gap) var(--margin) var(--margin); font-size: var(--f-small); font-weight: var(--bold);
  text-transform: uppercase; letter-spacing: 0.04em; opacity: 0.65;
}
.row { display: flex; align-items: center; gap: var(--margin); border-radius: var(--radius-s); padding-inline-end: var(--margin); }
.row:hover { background: var(--c-list-hover); }
.row.on { background: var(--c-list-selected); color: var(--c-text-light); }
.row.down .main { opacity: 0.55; }
.main {
  flex: 1; min-width: 0; display: grid; gap: 2px; min-height: var(--hit); padding: var(--margin);
  border: 0; background: none; color: inherit; text-align: start;
}
.main:focus-visible { outline-offset: -2px; border-radius: var(--radius-s); }
.main .name { font-weight: var(--bold); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.main .meta { font-size: var(--f-small); opacity: 0.75; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* Ping: a dot, green, amber or red. */
.ping { flex: none; display: inline-flex; align-items: center; gap: 0.35em; font-size: var(--f-small); font-variant-numeric: tabular-nums; opacity: 0.85; }
.ping::before { content: ''; width: 0.6em; height: 0.6em; border-radius: 50%; background: currentColor; opacity: 0.35; }
.ping.good::before { background: rgb(60 170 60); opacity: 1; }
.ping.fair::before { background: var(--c-orange); opacity: 1; }
.ping.bad::before { background: var(--c-danger); opacity: 1; }

.icon {
  flex: none; display: grid; place-items: center; width: var(--hit); height: var(--hit); padding: 0;
  border: 0; border-radius: var(--radius-s); background: none; color: inherit; text-decoration: none; font-size: var(--f-small); opacity: 0.6;
}
.icon:hover, .icon:focus-visible { opacity: 1; background: rgb(0 0 0 / 0.08); }
.forget:hover, .forget:focus-visible { color: var(--c-danger); }
/* Forgetting is offered on the row pointed at (always on touch). */
@media (hover: hover) { .forget { visibility: hidden; } .row:hover .forget, .forget:focus-visible { visibility: visible; } }

.custom { display: flex; gap: var(--margin); padding: var(--margin); border-top: 1px solid rgb(59 88 129 / 0.3); }
.custom .wx-input { flex: 1; min-width: 0; font-weight: normal; }
.custom .wx-input:focus { background: #fff; color: var(--c-text); outline: var(--border) solid var(--c-input-focus); outline-offset: -1px; }
.use {
  flex: none; min-height: var(--hit); padding: 0 var(--gap); border: 0; border-radius: var(--radius-s);
  background: var(--c-box-border); color: var(--c-text-light); font-weight: var(--bold);
}
.use:disabled { opacity: 0.4; cursor: default; }
.use:not(:disabled):hover { background: rgb(79 115 168); }
</style>
