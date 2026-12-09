<script setup lang="ts">
// Two-frame button sprite from the original art (frame 2 = hover), e.g.
// menu/validate.png (vertical) or menu/big_left.png (horizontal).
import { art } from '../store'
import { t } from '../i18n'

const props = defineProps<{ src: string; label: string; w: number; h: number; vertical?: boolean }>()
const style = {
  backgroundImage: `url(${art(props.src)})`,
  backgroundSize: props.vertical ? '100% 200%' : '200% 100%',
  width: `calc(${props.w} * var(--px))`,
  height: `calc(${props.h} * var(--px))`,
}
</script>

<template>
  <button type="button" class="sprite" :class="{ vertical }" :style="style" :aria-label="t(label)" :title="t(label)" />
</template>

<style scoped>
.sprite {
  border: 0; padding: 0; background-color: transparent; background-repeat: no-repeat;
  background-position: 0 0; min-width: var(--hit); min-height: var(--hit); background-origin: content-box;
}
.sprite:hover { background-position: 100% 0; }
.sprite.vertical:hover { background-position: 0 100%; }
</style>
