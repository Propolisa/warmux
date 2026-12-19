<script setup lang="ts">
// The server (relay) in use and the list to pick another (servers.ts): Automatic,
// the public servers, those seen before (links, QR codes, typed addresses), or an
// address typed here. Each shows what it tells about itself (GET /info) and its ping.
import { computed, ref, watch } from 'vue'
import { DEFAULT_RELAY, settings } from '../store'
import {
  contactLink, flag, forget, infos, known, listServers, pings, published, refreshServers, survey, useAddress, useAuto, useServer,
  type ListedServer,
} from '../servers'
import { play } from '../sound'
import { t } from '../i18n'

const open = ref(false)
const custom = ref('')
const lists = computed(() => listServers(DEFAULT_RELAY, published.value, known))
const all = computed(() => [...lists.value.publicServers, ...lists.value.seen])
const inUse = computed(() => settings.relay || DEFAULT_RELAY)

const same = (a: string, b: string) => a.replace(/\/$/, '').toLowerCase() === b.replace(/\/$/, '').toLowerCase()
const host = (address: string) => { try { return new URL(address.replace(/^ws/, 'http')).host } catch { return address } }
const infoOf = (s: ListedServer) => infos.get(s.address) ?? s.known?.info
const nameOf = (s: ListedServer) => infoOf(s)?.name || (s.isDefault ? t('Warmux public relay') : host(s.address))
const isCurrent = (s: ListedServer) => !settings.relayAuto && (s.key && settings.relayKey ? s.key === settings.relayKey : same(s.address, inUse.value))
const pingText = (s: ListedServer) => {
  const ms = pings.get(s.address)
  return ms === undefined ? '…' : ms === null ? t('offline') : t('%s ms', ms)
}
const current = computed(() => all.value.find((s) => same(s.address, inUse.value)) ?? { address: inUse.value })
const summary = computed(() => {
  const info = infoOf(current.value)
  return [settings.relayAuto ? t('Automatic') : '', info?.location].filter(Boolean).join(' · ')
})

function toggle() {
  play('clic')
  open.value = !open.value
  if (open.value) { void refreshServers(); void survey(all.value) }
}
// Servers that appear while the list is open (a check found them) are surveyed too.
watch(() => all.value.map((s) => s.address).join(' '), () => { if (open.value) void survey(all.value.filter((s) => !pings.has(s.address))) })

function pick(s: ListedServer) {
  play('clic')
  useServer(settings, s, DEFAULT_RELAY, infoOf(s))
  open.value = false
}
function auto() {
  play('clic')
  useAuto(settings)
  open.value = false
}
async function useCustom() {
  let address = custom.value.trim()
  if (!address) return
  if (!/^[a-z]+:\/\//i.test(address)) address = `wss://${address}`
  play('clic')
  await useAddress(settings, address.replace(/^http/i, 'ws'), DEFAULT_RELAY)
  custom.value = ''
  open.value = false
}
</script>

<template>
  <div class="picker">
    <button type="button" class="current field" :aria-expanded="open" @click="toggle">
      <span class="label">{{ t('Server:') }}</span>
      <span class="what">
        <span class="bold">{{ flag(infoOf(current)?.country) }} {{ nameOf(current) }}</span>
        <span v-if="summary" class="small"> · {{ summary }}</span>
      </span>
      <span aria-hidden="true">{{ open ? '▴' : '▾' }}</span>
    </button>
    <div v-if="open" class="servers">
      <ul class="wx-list" role="listbox" :aria-label="t('Servers')">
        <li>
          <button type="button" role="option" :aria-selected="settings.relayAuto" @click="auto">
            <span class="bold">{{ t('Automatic') }}</span>
            <span class="small"> · {{ t('the newest public server that answers') }}</span>
          </button>
        </li>
        <li class="section small bold">{{ t('Public servers') }}</li>
        <li v-for="s in lists.publicServers" :key="s.address" class="server">
          <button type="button" role="option" :aria-selected="isCurrent(s)" @click="pick(s)">
            <span class="line">
              <span class="bold">{{ flag(infoOf(s)?.country) }} {{ nameOf(s) }}</span>
              <span v-if="infoOf(s)?.relayData" class="badge small" :title="t('Players without WebRTC can play here too')">{{ t('no WebRTC needed') }}</span>
            </span>
            <span class="line small">
              <span>{{ pingText(s) }}</span>
              <span v-if="infoOf(s)?.location">{{ infoOf(s)?.location }}</span>
              <span v-if="infoOf(s)?.maintainer">{{ t('by %s', infoOf(s)!.maintainer!) }}</span>
              <span class="address">{{ host(s.address) }}</span>
            </span>
          </button>
          <a v-if="infoOf(s)?.contact" class="contact small" :href="contactLink(infoOf(s)!.contact!)" target="_blank" rel="noopener noreferrer">{{ infoOf(s)!.contact }}</a>
        </li>
        <template v-if="lists.seen.length">
          <li class="section small bold">{{ t('Seen before') }}</li>
          <li v-for="s in lists.seen" :key="s.address" class="server">
            <button type="button" role="option" :aria-selected="isCurrent(s)" @click="pick(s)">
              <span class="line">
                <span class="bold">{{ flag(infoOf(s)?.country) }} {{ nameOf(s) }}</span>
                <span v-if="infoOf(s)?.relayData" class="badge small" :title="t('Players without WebRTC can play here too')">{{ t('no WebRTC needed') }}</span>
              </span>
              <span class="line small">
                <span>{{ pingText(s) }}</span>
                <span v-if="infoOf(s)?.location">{{ infoOf(s)?.location }}</span>
                <span v-if="infoOf(s)?.maintainer">{{ t('by %s', infoOf(s)!.maintainer!) }}</span>
                <span class="address">{{ host(s.address) }}</span>
              </span>
            </button>
            <a v-if="infoOf(s)?.contact" class="contact small" :href="contactLink(infoOf(s)!.contact!)" target="_blank" rel="noopener noreferrer">{{ infoOf(s)!.contact }}</a>
            <button v-if="s.known" type="button" class="forget small" :aria-label="t('Forget %s', nameOf(s))" :title="t('Forget')"
              @click="play('clic'); forget(s.known)">✕</button>
          </li>
        </template>
      </ul>
    </div>
    <form v-if="open" class="custom" @submit.prevent="useCustom">
        <input v-model="custom" class="wx-input" type="text" inputmode="url" :placeholder="t('Other server: wss://…')" :aria-label="t('Server address:')"
          autocomplete="off" spellcheck="false" />
        <button type="submit" class="action small bold">{{ t('Use') }}</button>
    </form>
  </div>
</template>

<style scoped>
.picker { display: grid; gap: var(--gap); }
.current {
  display: grid; grid-template-columns: minmax(7em, 1fr) 2fr auto; align-items: center; gap: var(--gap);
  width: 100%; min-height: var(--hit); padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left;
  font-weight: var(--bold); cursor: pointer;
}
.current .what { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--c-text-light); text-shadow: var(--text-shadow); }
.current:hover .what, .current:focus-visible .what { color: var(--c-title); }
@media (max-width: 640px) { .current { grid-template-columns: 1fr auto; } .current .label { grid-column: 1 / -1; } }
.servers { border: 1px solid var(--c-box-border); font-size: var(--f-medium); max-height: calc(220 * var(--px)); overflow-y: auto; }
.section { padding: var(--gap) var(--margin) 0; opacity: 0.8; }
.server { display: flex; align-items: center; }
.server > button[role='option'] { flex: 1; min-width: 0; }
.line { display: flex; flex-wrap: wrap; align-items: center; gap: 0 var(--gap); }
.line.small { gap: 0; }
.line.small > span + span::before { content: '\a0·\a0'; }
.address { opacity: 0.7; }
.badge { padding: 0 0.4em; border: 1px solid currentColor; border-radius: 0.3em; opacity: 0.8; }
.contact { flex: none; padding: 0 var(--gap); color: inherit; max-width: 40%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.contact:hover, .contact:focus-visible { color: var(--c-title); }
.server > .forget { flex: none; width: auto; min-width: var(--hit); min-height: var(--hit); padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: center; cursor: pointer; } /* not a full-width row (base.css .wx-list) */
.forget:hover, .forget:focus-visible { color: var(--c-title); }
.custom { display: flex; gap: var(--gap); }
.custom .wx-input { flex: 1; font-size: inherit; color: var(--c-text-light); background: transparent; }
.action { min-height: var(--hit); padding: 0 var(--gap); border: 1px solid currentColor; background: none; color: inherit; font: inherit; }
.action:hover, .action:focus-visible { border-color: var(--c-title); color: var(--c-title); outline: none; }
</style>
