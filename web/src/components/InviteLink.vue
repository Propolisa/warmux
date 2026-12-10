<script setup lang="ts">
// The lobby's invite (invite.ts): a link to this room (relay, room, password)
// copied for a message, or shared where the device can (navigator.share). If
// the clipboard is out of reach (a LAN page over http), the link is shown to
// copy by hand.
import { computed, nextTick, ref } from 'vue'
import { inviteUrl } from '../invite'
import { art, DEFAULT_RELAY, network } from '../store'
import { play } from '../sound'
import { t } from '../i18n'

const link = computed(() => network.value && inviteUrl(location.origin + location.pathname, network.value, DEFAULT_RELAY))
const canShare = 'share' in navigator
const copied = ref(false)
const manual = ref<HTMLInputElement>()
const shown = ref(false)
let timer: ReturnType<typeof setTimeout>

async function copy() {
  play('clic')
  try {
    await navigator.clipboard.writeText(link.value!)
    copied.value = true
    clearTimeout(timer)
    timer = setTimeout(() => (copied.value = false), 2500)
  } catch {
    shown.value = true
    nextTick(() => manual.value?.select())
  }
}
async function share() {
  play('clic')
  try {
    await navigator.share({ title: t('Join my Warmux game'), text: t('Join my Warmux game'), url: link.value! })
  } catch (e) {
    if ((e as Error).name !== 'AbortError') copy()
  }
}
</script>

<template>
  <div v-if="link" class="invite">
    <button type="button" class="small bold" @click="copy">
      <img :src="art('menu/player_remote_human.png')" alt="" />
      <span aria-live="polite">{{ copied ? t('Link copied') : t('Invite') }}</span>
    </button>
    <button v-if="canShare" type="button" class="small bold" @click="share">
      <img :src="art('menu/ico_network.png')" alt="" />{{ t('Share') }}
    </button>
    <input v-if="shown" ref="manual" class="wx-input small" readonly :value="link" :aria-label="t('Invite link')" @focus="($event.target as HTMLInputElement).select()" />
  </div>
</template>

<style scoped>
.invite { flex: none; display: flex; flex-wrap: wrap; align-items: center; align-content: flex-start; gap: var(--margin); }
button {
  display: flex; align-items: center; gap: var(--margin); min-height: var(--hit); padding: 0 var(--margin);
  border: 1px solid transparent; background: none; color: var(--c-text);
}
button:hover, button:focus-visible { border-color: var(--c-hover-frame); color: var(--c-text-hover); outline: none; }
img { height: calc(22 * var(--px)); min-height: 18px; }
input { flex: 1 1 100%; min-width: 0; }
</style>
