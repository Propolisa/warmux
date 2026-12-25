<script setup lang="ts">
// PictureTextCBox (gui/picture_text_cbox.cpp): picture on a green ring when
// on; red ring plus a slash when off; label below.
import { abacus, art } from '../store'

const value = defineModel<boolean>({ required: true })
defineProps<{ label: string; icon: string }>()
</script>

<template>
  <button type="button" class="check" role="switch" :aria-checked="value" @click="value = !value">
    <span v-if="abacus" class="tick" aria-hidden="true">{{ value ? '[*]' : '[ ]' }}</span>
    <span v-else class="art">
      <img :src="art(value ? 'menu/enabled.png' : 'menu/disabled_back.png')" alt="" />
      <img class="picture" :src="art(icon)" alt="" />
      <img v-if="!value" class="slash" :src="art('menu/disabled_front.png')" alt="" />
    </span>
    <span>{{ label }}</span>
  </button>
</template>

<style scoped>
.check {
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--margin);
  min-width: calc(110 * var(--px)); height: 100%; min-height: calc(130 * var(--px)); padding: 0; border: 0; background: none;
  color: var(--c-text); font-size: var(--f-option); text-align: center; overflow-wrap: break-word; hyphens: auto;
}
.tick { font-size: calc(32 * var(--px)); white-space: pre; line-height: var(--torus); }
.art { position: relative; width: var(--torus); height: var(--torus); flex: none; }
.art img { position: absolute; inset: 0; margin: auto; width: 100%; height: 100%; }
.art .picture, .art .slash { width: auto; height: auto; max-width: 60%; max-height: 60%; }
</style>
