<script setup lang="ts">
// A coach mark (coach.ts): a ring around the control it is about, the
// original pointing hand miming its gesture, and the caption (with the
// controller, the caption alone, led by the buttons it is about). Never in the
// way: everything but the caption box lets touches through, so the game goes
// on. During the walkthrough, a touch anywhere else moves to the next step.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { coach, currentMark, endWalkthrough, nextStep, walkthroughLength } from './coach'
import { art } from '../store'
import { t } from '../i18n'

const mark = computed(currentMark)
const walkthrough = computed(() => coach.step >= 0)
const box = ref<HTMLElement>()

// The target's box: its controls together, or the middle of the battlefield.
const rect = ref<DOMRect | null>(null)
function measure() {
  const target = mark.value?.target
  if (!target) return
  if (target === 'pad') { rect.value = null; return }
  if (target === 'field') {
    rect.value = new DOMRect(innerWidth * 0.3, innerHeight * 0.3, innerWidth * 0.4, innerHeight * 0.3)
    return
  }
  const rects = [...document.querySelectorAll(`[data-coach~="${target}"]`)].map((e) => e.getBoundingClientRect()).filter((r) => r.width)
  rect.value = rects.length ? rects.reduce((a, r) => {
    const x = Math.min(a.x, r.x), y = Math.min(a.y, r.y)
    return new DOMRect(x, y, Math.max(a.right, r.right) - x, Math.max(a.bottom, r.bottom) - y)
  }) : null
}
watch(mark, () => nextTick(measure), { immediate: true })

// In landscape, caption beside a target on a side of the screen (toward the
// middle), else above it in the lower half or below it in the upper half;
// kept on screen.
const captionStyle = computed(() => {
  const r = rect.value
  if (!r) return { left: '50%', bottom: 'calc(var(--safe-b) + 18%)', translate: '-50% 0' }
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2
  const top = `clamp(8px, ${cy}px - 3rem, 100% - 9rem)`, landscape = innerWidth > innerHeight
  if (landscape && cx < innerWidth * 0.35) return { top, left: `${r.right + 14}px`, width: `min(18rem, ${innerWidth - r.right - 22}px)` }
  if (landscape && cx > innerWidth * 0.65) return { top, right: `${innerWidth - r.left + 14}px`, width: `min(18rem, ${r.left - 22}px)` }
  return {
    left: `clamp(8px, ${cx}px - min(9rem, 50vw - 8px), 100vw - min(18rem, 100vw - 16px) - 8px)`,
    ...(cy < innerHeight / 2 ? { top: `${r.bottom + 14}px` } : { bottom: `${innerHeight - r.top + 14}px` }),
  }
})

// Walkthrough: a touch outside the caption box goes on (the touch still acts).
function onDown(e: PointerEvent) {
  if (walkthrough.value && !box.value?.contains(e.target as Node)) nextStep()
}
onMounted(() => {
  addEventListener('pointerdown', onDown, { capture: true, passive: true })
  addEventListener('resize', measure)
})
onBeforeUnmount(() => {
  removeEventListener('pointerdown', onDown, { capture: true })
  removeEventListener('resize', measure)
})
</script>

<template>
  <div v-if="mark" class="coach" aria-live="polite">
    <template v-if="rect">
      <div v-if="mark.target !== 'field'" class="ring" :style="{ left: `${rect.left - 6}px`, top: `${rect.top - 6}px`, width: `${rect.width + 12}px`, height: `${rect.height + 12}px` }" />
      <img
        :key="`${coach.step}${mark.caption}`" class="hand" :class="mark.gesture" :src="art('interface/whitetheme/cursors/hand-cursor.png')" alt=""
        :style="{ left: `${rect.left + rect.width / 2}px`, top: `${rect.top + rect.height / 2}px` }"
      />
    </template>
    <div ref="box" class="caption wx-box" :style="captionStyle">
      <p class="bold"><kbd v-for="g in mark.glyphs" :key="g" class="pad-glyph" :data-glyph="g">{{ g }}</kbd>{{ mark.caption }}</p>
      <footer v-if="walkthrough">
        <span class="small">{{ coach.step + 1 }} / {{ walkthroughLength() }}</span>
        <button type="button" @click="endWalkthrough">{{ t('Skip') }}</button>
        <button type="button" class="next" @click="nextStep">{{ t('Next') }}</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.coach { position: fixed; inset: 0; z-index: var(--z-touch); pointer-events: none; }
.coach > *, .coach .ring, .coach .hand { position: fixed; }
.ring {
  border: 3px solid var(--c-orange); border-radius: 18px;
  box-shadow: 0 0 12px var(--c-orange); animation: pulse 1.2s ease-in-out infinite;
}
.caption {
  width: min(18rem, 100vw - 16px); pointer-events: auto; border-radius: 8px;
  box-shadow: 0 4px 16px rgb(0 0 0 / 0.4); animation: appear var(--dur) ease-out;
}
.caption .pad-glyph { margin-inline-end: 0.3em; }
.caption footer { display: flex; align-items: center; gap: var(--margin); margin-top: var(--margin); }
.caption footer span { flex: 1; }
.caption button {
  min-height: var(--hit); min-width: var(--hit); padding: 0 var(--gap);
  border: 1px solid var(--c-box-border); border-radius: var(--radius-s); background: var(--c-box); font-weight: var(--bold);
}
.caption .next { background: var(--c-box-border); color: var(--c-text-light); }

/* The hand's fingertip (top left of the picture) on the target, miming the gesture. */
.hand { width: 42px; translate: -6px 0; filter: drop-shadow(0 2px 3px rgb(0 0 0 / 0.5)); }
.tap { animation: tap 1.2s ease-in-out infinite; }
.double-tap { animation: double-tap 1.4s ease-in-out infinite; }
.hold, .long-press { animation: hold 1.8s ease-in-out infinite; }
.drag { animation: drag 2s ease-in-out infinite; }
@keyframes tap { 0%, 100% { transform: translateY(14px); } 40%, 60% { transform: none scale(0.9); } }
@keyframes double-tap { 0%, 30%, 60%, 100% { transform: translateY(12px); } 15%, 45% { transform: scale(0.9); } }
@keyframes hold { 0%, 100% { transform: translateY(14px); opacity: 0.6; } 20%, 80% { transform: scale(0.88); opacity: 1; } }
@keyframes drag { 0%, 100% { transform: translateX(-60px); } 50% { transform: translateX(60px); } }
@keyframes pulse { 50% { opacity: 0.45; } }
@keyframes appear { from { opacity: 0; transform: translateY(6px); } }
@media (prefers-reduced-motion: reduce) { .hand, .ring { animation: none; } }
</style>
