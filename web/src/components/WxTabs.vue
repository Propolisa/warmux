<script setup lang="ts">
import { revealSelected } from '../scroll'
// MultiTabs (gui/tabs.cpp): titles in a header, current one red and bold,
// border lines open under the current tab; arrows only when titles overflow.
import { onMounted, onBeforeUnmount, ref } from 'vue'
import WxSprite from './WxSprite.vue'
import { t } from '../i18n'

const tab = defineModel<string>({ required: true })
const props = defineProps<{ tabs: { id: string; label: string }[] }>()
const header = ref<HTMLElement>()
const overflow = ref(false)
const step = (d: number) => {
  const i = props.tabs.findIndex((x) => x.id === tab.value) + d
  if (props.tabs[i]) tab.value = props.tabs[i].id
  revealSelected(header.value, 'nearest')
}
const observer = new ResizeObserver(() => (overflow.value = !!header.value && header.value.scrollWidth > header.value.clientWidth + 1))
onMounted(() => header.value && observer.observe(header.value))
onBeforeUnmount(() => observer.disconnect())
</script>

<template>
  <section class="tabs wx-box">
    <div class="head">
      <span v-show="overflow" class="cell"><WxSprite src="menu/big_left.png" :label="t('Previous tab')" :w="32" :h="32" @click="step(-1)" /></span>
      <div ref="header" class="titles" role="tablist">
        <button
          v-for="tb in tabs" :key="tb.id" type="button" role="tab"
          :aria-selected="tb.id === tab" :class="{ title: tb.id === tab }" @click="tab = tb.id"
        >{{ tb.label }}</button>
      </div>
      <span v-show="overflow" class="cell"><WxSprite src="menu/big_right.png" :label="t('Next tab')" :w="32" :h="32" @click="step(1)" /></span>
    </div>
    <div class="page" role="tabpanel"><slot /></div>
  </section>
</template>

<style scoped>
.tabs { flex: 1; min-height: 0; display: flex; flex-direction: column; padding: 0; }
.head { display: flex; align-items: stretch; height: calc(44 * var(--px)); min-height: var(--hit); flex: none; }
.cell { flex: none; width: max(var(--hit), calc(40 * var(--px))); display: grid; place-items: center; border-bottom: var(--border) solid var(--c-box-border); }
.titles { flex: 1; display: flex; overflow-x: auto; scrollbar-width: none; }
.titles button {
  flex: 1 0 0; min-width: max-content; padding: 0 var(--gap); /* equal widths, as long as they fit */
  border: 0; border-bottom: var(--border) solid var(--c-box-border); background: none;
  font-size: var(--f-tab); font-weight: var(--bold); color: var(--c-text); white-space: nowrap;
}
.titles button[aria-selected='true'] {
  color: var(--c-title); text-shadow: var(--text-shadow);
  border: var(--border) solid var(--c-box-border); border-top: 0; border-bottom-color: transparent;
}
.titles button:first-child[aria-selected='true'] { border-inline-start: 0; }
.titles button:last-child[aria-selected='true'] { border-inline-end: 0; }
.page { flex: 1; min-height: 0; overflow: auto; padding: var(--gap); }
</style>
