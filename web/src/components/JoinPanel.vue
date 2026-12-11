<script setup lang="ts">
// A newcomer to a running match watches it catch up, then joins it here
// (engine network/join.h): its teams come in at the next turn, sharing one
// averaged share of the teams in play, as a new alliance.
import { ref, watch } from 'vue'
import WxSpin from './WxSpin.vue'
import WxButtonPic from './WxButtonPic.vue'
import { command, game } from '../engine/session'
import { play } from '../sound'
import { t } from '../i18n'

const count = ref(1)
watch(() => game.joinMax, (max) => { count.value = Math.min(Math.max(1, count.value), Math.max(1, max)) })
function join() { play('clic'); command({ type: 'join', count: count.value }) }
</script>

<template>
  <section v-if="game.joinMax > 0" class="join wx-box" role="dialog" :aria-label="t('Join the match')">
    <p class="title">{{ t('Join the match') }}</p>
    <p class="small">{{ t('Your teams share the average characters and health of the teams in play.') }}</p>
    <div class="row">
      <WxSpin v-if="game.joinMax > 1" v-model="count" class="count" :label="t('Number of teams:')" icon="menu/team_number.png" :min="1" :max="game.joinMax" />
      <WxButtonPic icon="menu/i_play.png" :label="t('Join the match')" @click="join" />
    </div>
  </section>
</template>

<style scoped>
.join { display: grid; justify-items: center; gap: var(--margin); max-width: min(90vw, 28rem); text-align: center; pointer-events: auto; }
.join p { margin: 0; }
.row { display: flex; align-items: center; justify-content: center; gap: var(--gap); }
.count { flex: none; width: calc(120 * var(--px)); } /* as the lobby's */
.count :deep(.label) { font-size: var(--f-small); }
</style>
