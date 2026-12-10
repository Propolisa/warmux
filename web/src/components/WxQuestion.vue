<script setup lang="ts">
// Question (gui/question.cpp) with a single answer: a message box in the
// middle of the screen (big bold white text, warning icon for warnings),
// closed by any click or key. A warning offers to copy the log (CopyLog).
import { onBeforeUnmount } from 'vue'
import { art } from '../store'
import CopyLog from './CopyLog.vue'

defineProps<{ message: string; warning?: boolean }>()
const emit = defineEmits<{ close: [] }>()
const close = () => emit('close')
addEventListener('keydown', close, { once: true })
onBeforeUnmount(() => removeEventListener('keydown', close))
</script>

<template>
  <div class="question" role="alertdialog" :aria-label="message" @click="close">
    <div class="wx-box box">
      <img v-if="warning" :src="art('menu/warning.png')" alt="" />
      <p>{{ message }}</p>
      <CopyLog v-if="warning" class="log" />
    </div>
  </div>
</template>

<style scoped>
.question { position: fixed; inset: 0; z-index: var(--z-overlay); display: grid; place-items: center; }
.box {
  display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: var(--gap); font-size: var(--f-message);
  max-width: min(90vw, 30em); max-height: 90vh; overflow: auto;
}
img { flex: none; height: 2.2em; }
p { flex: 1 1 0; font-weight: var(--bold); color: var(--c-text-light); text-shadow: var(--text-shadow); text-align: center; }
.log { flex: 1 1 100%; font-size: var(--f-small); }
</style>
