<script setup lang="ts">
// ControlConfig (gui/control_config.cpp), read-only: action and its key.
import { catalog } from '../store'
import { actionLabel, keyLabel } from '../engine/keys'
</script>

<template>
  <table class="keys">
    <tr v-for="b in catalog!.keyBindings" :key="b.action + b.key"><td>{{ actionLabel(b.action) }}</td><td><kbd>{{ keyLabel(b) }}</kbd></td></tr>
  </table>
</template>

<style scoped>
.keys { border-collapse: collapse; width: 100%; }
.keys td { padding: 2px var(--margin); }
.keys tr:nth-child(odd) { background: var(--c-list-hover); }
</style>
