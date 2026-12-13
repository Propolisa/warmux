<script setup lang="ts">
// The Options' Alerts tab: what a network game tells the player while they
// look elsewhere (notify.ts), kind by kind, in the tab's title and as a
// system notification, and the switch for the latter (it asks the browser).
// Applies at once, as the sound does.
import { computed } from 'vue'
import WxCheckbox from './WxCheckbox.vue'
import { alerts, blockedHint, GROUPS, KINDS, setSystem, type AlertKind } from '../notify'
import { t } from '../i18n'

const notifying = computed({ get: () => alerts.system, set: (on: boolean) => void setSystem(on) })
const kinds = (group: string) => (Object.keys(KINDS) as AlertKind[]).filter((id) => KINDS[id].group === group)
</script>

<template>
  <div class="alerts option-page">
    <div class="head">
      <WxCheckbox v-model="notifying" class="bold" :label="t('System notifications')" />
      <p class="small">{{ blockedHint() || t('Alerts show while the game is open in another tab or window, not once it is closed.') }}</p>
    </div>
    <table>
      <thead>
        <tr><th /><th class="small">{{ t('Tab title') }}</th><th class="small">{{ t('Notification') }}</th></tr>
      </thead>
      <tbody v-for="g in GROUPS" :key="g.id">
        <tr><th colspan="3" class="group title">{{ g.label() }}</th></tr>
        <tr v-for="id in kinds(g.id)" :key="id" :data-alert="id">
          <td class="bold">{{ KINDS[id].label() }}</td>
          <td><WxCheckbox v-model="alerts[id].tab" class="bare" :label="`${KINDS[id].label()}: ${t('Tab title')}`" /></td>
          <td><WxCheckbox v-model="alerts[id].system" class="bare" :class="{ off: !alerts.system }" :label="`${KINDS[id].label()}: ${t('Notification')}`" /></td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.alerts { display: grid; gap: var(--margin); align-content: start; font-size: var(--f-medium); overflow-y: auto; }
.head :deep(.checkbox) { font-size: var(--f-option); }
.head { display: grid; justify-items: center; gap: var(--margin); text-align: center; }
.head p { margin: 0; opacity: 0.8; }
table { border-collapse: collapse; margin: 0 auto; }
th, td { padding: 0 var(--gap); text-align: center; }
td:first-child { text-align: left; }
.group { text-align: left; padding-top: var(--margin); font-size: var(--f-medium); }
/* The box alone: its label, for screen readers only. */
.bare :deep(span) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
/* Notifications off: the kinds' choices wait for them. */
.bare.off { opacity: 0.45; }
</style>
