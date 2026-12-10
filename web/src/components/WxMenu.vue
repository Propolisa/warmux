<script setup lang="ts">
// Menu (engine/src/menu/menu.cpp): stretched background, content, and the
// OK / Cancel picture buttons centered at the bottom. Esc (or B) = cancel.
import { onBeforeUnmount } from 'vue'
import WxSprite from './WxSprite.vue'
import { art, go } from '../store'
import { play } from '../sound'
import { t } from '../i18n'

// Cancel returns to the main menu unless the parent handles it (pause menu).
const props = withDefaults(defineProps<{ bg?: string; ok?: boolean; cancel?: boolean; wide?: boolean; back?: () => void }>(), { bg: 'menu/background.jpg', cancel: true })
const emit = defineEmits<{ ok: [] }>()

function onOk() { play('ok'); emit('ok') }
function onCancel() { play('cancel'); props.back ? props.back() : go('main') }
const onKey = (e: KeyboardEvent) => e.key === 'Escape' && props.cancel && e.isTrusted && onCancel()
addEventListener('keydown', onKey)
onBeforeUnmount(() => removeEventListener('keydown', onKey))
</script>

<template>
  <div class="menu" :class="{ wide }" :style="{ backgroundImage: `url(${art(bg)})` }">
    <div class="content"><slot /></div>
    <footer v-if="ok || cancel">
      <WxSprite v-if="ok" src="menu/validate.png" :label="t('OK')" :w="32" :h="32" vertical @click="onOk" />
      <WxSprite v-if="cancel" src="menu/cancel.png" :label="t('Cancel')" :w="32" :h="32" vertical data-pad-back @click="onCancel" />
    </footer>
  </div>
</template>

<style scoped>
.menu {
  position: fixed; inset: 0; display: flex; flex-direction: column;
  background: #000 center / 100% 100% no-repeat;
  padding: calc(var(--safe-t) + var(--margin)) calc(var(--safe-r) + var(--margin)) var(--safe-b) calc(var(--safe-l) + var(--margin));
}
@media (orientation: portrait) { .menu { background-size: cover; } }
.content { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.wide .content { margin: 5vh 5vw 0; }
@media (max-width: 640px) { .wide .content { margin: 2vw 2vw 0; } }
footer {
  display: flex; justify-content: center; gap: calc(48 * var(--px));
  min-height: calc(40 * var(--px)); padding-block: var(--margin); align-items: center; flex: none;
}
</style>
