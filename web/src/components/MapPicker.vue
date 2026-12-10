<script setup lang="ts">
// MapSelectionBox (menu/map_selection_box.cpp): the maps' previews in a row,
// the selected one's name and author below. On narrow screens (phones held
// upright, where the map is a tab of its own), a masonry scrolling down: the
// previews, named, dealt left to right into columns, each as tall as its
// pictures. `random`: the random map.
import { computed, nextTick, ref, watch } from 'vue'
import { art, catalog } from '../store'
import { play } from '../sound'
import { t } from '../i18n'
import { revealSelected } from '../scroll'

const map = defineModel<string>({ required: true })
const props = defineProps<{ maps: string[]; disabled?: boolean }>()

const items = computed(() => props.maps.map((id) => {
  if (id === 'random') return { id, name: t('Random map'), preview: art('map/random_map.jpg'), author: t('Choose randomly between the different maps') }
  const m = catalog.value?.maps.find((m) => m.id === id)
  return { id, name: m?.name ?? id, preview: m?.preview ?? '', author: m ? [m.author.name, m.author.nickname, m.author.country].filter(Boolean).join(', ') : '' }
}))
const selected = computed(() => items.value.find((m) => m.id === map.value) ?? items.value.at(-1))

const COLUMNS = matchMedia('(max-width: 640px)').matches ? Math.max(2, Math.floor(innerWidth / 160)) : 1
const columns = computed(() => Array.from({ length: COLUMNS }, (_, c) => items.value.filter((_, i) => i % COLUMNS === c)))

const list = ref<HTMLElement>()
watch([list, selected], () => nextTick(() => revealSelected(list.value, 'center')), { immediate: true })
function pick(id: string) {
  play('clic')
  map.value = id
}
</script>

<template>
  <div class="maps wx-box">
    <div ref="list" class="scroll">
      <div class="previews" role="listbox" :aria-label="t('Map')" :aria-disabled="disabled">
        <div v-for="(column, c) in columns" :key="c" class="column" role="presentation">
          <button v-for="m in column" :key="m.id" type="button" role="option" :aria-selected="m.id === selected?.id" :disabled :title="m.name" @click="pick(m.id)">
            <img :src="m.preview" :alt="m.name" loading="lazy" />
            <span class="name small bold">{{ m.name }}</span>
          </button>
        </div>
      </div>
    </div>
    <p class="bold small center">{{ selected?.name }}</p>
    <p class="bold small center">{{ selected?.author }}</p>
  </div>
</template>

<style scoped>
.maps { flex: none; display: flex; flex-direction: column; min-height: 0; border-width: calc(3 * var(--px)); }
.scroll { overflow-x: auto; scroll-snap-type: x proximity; }
.previews { display: flex; gap: var(--margin); width: max-content; }
.column { display: contents; }
.previews button { padding: var(--margin); border: 0; background: none; scroll-snap-align: center; }
.previews button:not(:disabled):hover { background: var(--c-list-hover); }
.previews button[aria-selected='true'] { background: var(--c-list-selected); }
.previews button:disabled:not([aria-selected='true']) { opacity: 0.6; }
.previews img { display: block; height: var(--preview-height, calc(120 * var(--px))); max-width: none; aspect-ratio: 4 / 3; object-fit: contain; }
.name { display: none; }
.center { text-align: center; }
@media (max-width: 640px) {
  .maps { flex: 1; }
  .scroll { flex: 1; min-height: 0; overflow: hidden auto; scroll-snap-type: none; }
  .previews { width: auto; align-items: flex-start; }
  .column { flex: 1; min-width: 0; display: grid; gap: var(--margin); }
  .previews button { display: grid; gap: 2px; }
  .previews img { width: 100%; height: auto; aspect-ratio: auto 4 / 3; } /* 4:3 until loaded: the selected one is revealed where it stays */
  .name { display: block; overflow-wrap: anywhere; }
}
</style>
