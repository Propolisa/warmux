<script setup lang="ts">
// ReplayMenu (menu/replay_menu.cpp): "Select a replay:" lists the replays
// saved after games (the results' "Save replay?" tab), "Replay info" shows
// the selected one's version, date, duration, comment and teams; OK plays it.
import { computed, onMounted, ref } from 'vue'
import WxMenu from '../components/WxMenu.vue'
import WxQuestion from '../components/WxQuestion.vue'
import type { ReplayFile } from '../engine/bridge'
import { replays } from '../engine/session'
import { catalog, go, replayToWatch } from '../store'
import { t } from '../i18n'

const list = ref<ReplayFile[] | null>(null)
const selected = ref('')
const question = ref('')
const info = computed(() => list.value?.find((r) => r.file === selected.value))
onMounted(async () => {
  try { list.value = await replays() } catch (e) { list.value = []; question.value = String(e) }
  if (list.value[0]) selected.value = list.value[0].file
})

// ReplayMenu::ChangeReplay's formats: "%Y-%m-%d %HH%Mm%S", "%um%us".
const pad = (n: number) => String(n).padStart(2, '0')
function date(s: number) {
  const d = new Date(s * 1000)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}H${pad(d.getMinutes())}m${pad(d.getSeconds())}`
}
const duration = (ms: number) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}m${s % 60}s` }
const teamName = (id: string) => catalog.value?.teams.find((t) => t.id === id)?.name ?? id
const flag = (id: string) => catalog.value?.teams.find((t) => t.id === id)?.flag ?? ''
const name = (file: string) => file.replace(/\.wrf$/i, '')

function ok() {
  const r = info.value
  if (!r) return
  if (!r.valid) return void (question.value = r.error)
  // Replay::LoadReplay: "Bad version: %s != %s", "Couldn't find map %s"
  if (!r.playable) return void (question.value = t('Bad version: %s != %s', r.version, catalog.value?.version ?? ''))
  if (!catalog.value?.maps.some((m) => m.id === r.map)) return void (question.value = t("Couldn't find map %s", r.map))
  replayToWatch.value = { file: r.file, map: r.map }
  go('game')
}
</script>

<template>
  <WxMenu wide ok @ok="ok">
    <div class="replays">
      <section class="files wx-box">
        <p class="title head">{{ t('Select a replay:') }}</p>
        <ul class="wx-list list" role="listbox" :aria-label="t('Select a replay:')">
          <li v-for="r in list ?? []" :key="r.file">
            <button type="button" role="option" :aria-selected="selected === r.file" @click="selected = r.file" @dblclick="selected = r.file; ok()">
              {{ name(r.file) }}
            </button>
          </li>
          <li v-if="list && !list.length" class="item empty">{{ t('No replay saved yet: save one after a game, in the results.') }}</li>
        </ul>
      </section>
      <section class="info wx-box" aria-live="polite">
        <p class="title head">{{ t('Replay info') }}</p>
        <dl v-if="info?.valid">
          <dt class="title">{{ t('Version') }}</dt><dd>{{ info.version }}</dd>
          <dt class="title">{{ t('Date') }}</dt><dd>{{ date(info.date) }}</dd>
          <dt class="title">{{ t('Duration') }}</dt><dd>{{ duration(info.duration) }}</dd>
          <dt class="title">{{ t('Comment') }}</dt><dd>{{ info.comment }}</dd>
          <dt class="title">{{ t('Teams') }}</dt>
          <dd>
            <ul class="teams">
              <li v-for="(id, i) in info.teams" :key="i"><img v-if="flag(id)" :src="flag(id)" alt="" />{{ teamName(id) }}</li>
            </ul>
          </dd>
        </dl>
        <p v-else-if="info" class="error">{{ info.error }}</p>
      </section>
    </div>
    <WxQuestion v-if="question" :message="question" warning @close="question = ''" />
  </WxMenu>
</template>

<style scoped>
/* Two boxes side by side (8/19 of the width each), stacked on narrow screens. */
.replays { flex: 1; min-height: 0; display: grid; grid-template-columns: 1fr 1fr; gap: calc(2 * 100vw / 19); }
@media (max-width: 640px) { .replays { grid-template-columns: 1fr; grid-template-rows: minmax(0, 1fr) auto; gap: var(--gap); } }
.wx-box { display: flex; flex-direction: column; min-height: 0; background: transparent; }
/* Labels in the accent (the original's primary_red) at z × 18, values dark grey bold at z × 16 (z: height / 430). */
.head { font-size: clamp(var(--f-medium), calc(18 * 100vh / 430), calc(27 * var(--px))); margin: 0 0 var(--margin); }
.list { flex: 1; min-height: calc(100 * var(--px)); overflow: auto; padding: 2px; border: var(--border) solid var(--c-box-border); border-radius: var(--radius-s); font-size: var(--f-medium); font-weight: var(--bold); }
.empty { color: var(--c-text); font-weight: normal; }
.info { overflow: auto; }
dl { margin: 0; font-size: clamp(var(--f-small), calc(16 * 100vh / 430), calc(24 * var(--px))); }
dt { font-size: 1.125em; margin-top: var(--margin); }
dd { margin: 0; color: var(--c-text); font-weight: var(--bold); overflow-wrap: anywhere; }
.teams { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
.teams li { display: flex; align-items: center; gap: var(--margin); }
.teams img { width: 1.5em; height: 1.5em; object-fit: contain; }
.error { color: var(--c-danger); font-weight: var(--bold); }
</style>
