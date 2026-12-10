<script setup lang="ts">
// CheckBox (gui/check_box.cpp): a box and its label, the whole label clickable.
// A native checkbox (role, focus, Space, gamepad A) drawn crisp at any size:
// the option boxes' rounded frame and blue border, the OK button's green tick.
const value = defineModel<boolean>({ required: true })
defineProps<{ label: string }>()
</script>

<template>
  <label class="checkbox">
    <input v-model="value" type="checkbox" />
    <span>{{ label }}</span>
  </label>
</template>

<style scoped>
.checkbox { display: inline-flex; align-items: center; gap: var(--margin); min-height: var(--hit); cursor: pointer; }
input {
  appearance: none; flex: none; margin: 0; cursor: inherit;
  width: max(calc(var(--hit) * 0.75), calc(20 * var(--px))); aspect-ratio: 1;
  border: var(--border) solid var(--c-box-border); border-radius: calc(4 * var(--px)); background: var(--c-box);
  display: grid; place-items: center;
}
input::after { /* the tick, drawn as two strokes of a rotated L */
  content: ''; width: 36%; height: 66%; margin-top: -14%;
  border: solid var(--c-tick); border-width: 0 calc(3 * var(--px) + 1px) calc(3 * var(--px) + 1px) 0; border-radius: 1px;
  filter: drop-shadow(1px 1px 0 var(--c-tick-shade)); transform: rotate(45deg) scale(0); transition: transform var(--dur);
}
input:checked::after { transform: rotate(45deg) scale(1); }
.checkbox:hover input, input:focus-visible { border-color: var(--c-title); outline: none; }
input:focus-visible { box-shadow: 0 0 0 2px var(--c-hover-frame); }
</style>
