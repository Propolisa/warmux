<script setup lang="ts">
// ButtonPic (gui/big/button_pic.cpp): 100px picture, small label under it;
// hover draws a thin red frame and darkens the label.
import { art } from '../store'
import { t } from '../i18n'

defineProps<{ icon: string; label: string }>()
</script>

<template>
  <button type="button" class="pic">
    <img :src="art(icon)" alt="" />
    <span>{{ t(label) }}</span>
  </button>
</template>

<style scoped>
.pic {
  display: flex; flex-direction: column; align-items: center; justify-content: space-between;
  width: calc(120 * var(--px)); height: calc(110 * var(--px)); padding: 0;
  border: 1px solid transparent; background: none; color: var(--c-text); font-size: var(--f-small);
}
.pic:hover, .pic:focus-visible { border-color: var(--c-hover-frame); color: var(--c-text-hover); outline: none; }
.pic img { width: var(--icon); height: var(--icon); object-fit: contain; flex: none; }
.pic span { line-height: 1; white-space: nowrap; font-weight: var(--bold); }
</style>
