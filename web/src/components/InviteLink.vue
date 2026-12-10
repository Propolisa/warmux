<script setup lang="ts">
// The lobby's invite (invite.ts): a link to this room (relay, room, its key)
// copied for a message, or shared where the device can (navigator.share). If
// the clipboard is out of reach (a LAN page over http), the link is shown to
// copy by hand.
import { computed, nextTick, ref } from 'vue'
import { inviteUrl } from '../invite'
import { art, DEFAULT_RELAY, network } from '../store'
import { play } from '../sound'
import { t } from '../i18n'

const link = computed(() => network.value && inviteUrl(location.origin + location.pathname, { ...network.value, key: network.value.password }, DEFAULT_RELAY))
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
      <img :src="art('weapon/parachute/parachute_ico.png')" alt="" />
      <span aria-live="polite">{{ copied ? t('Link copied') : t('Invite') }}</span>
    </button>
    <button v-if="canShare" type="button" class="small bold" @click="share">
      <img :src="art('menu/ico_network.png')" alt="" /><span>{{ t('Share') }}</span>
    </button>
    <input v-if="shown" ref="manual" class="wx-input small" readonly :value="link" :aria-label="t('Invite link')" @focus="($event.target as HTMLInputElement).select()" />
  </div>
</template>

<style scoped>
/* One row of small ButtonPics (picture over label), however narrow the box. */
.invite { flex: none; display: flex; flex-wrap: wrap; gap: var(--margin); }
button {
  flex: 1 1 0; min-width: 0; min-height: var(--hit); padding: 2px; line-height: 1;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px;
  border: 1px solid transparent; background: none; color: var(--c-text);
}
button span { max-width: 100%; text-align: center; overflow-wrap: anywhere; }
button:hover, button:focus-visible { border-color: var(--c-hover-frame); color: var(--c-text-hover); outline: none; }
img { height: calc(22 * var(--px)); min-height: 20px; }
input { flex: 1 1 100%; min-width: 0; }
</style>
