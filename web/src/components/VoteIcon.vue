<script setup lang="ts">
// A cartoon thumb, up (green) or down (red), drawn as the game's art is: thick
// dark outline, a lit side, a blue cuff. The votes to kick (VotePrompt).
defineProps<{ up?: boolean }>()
const id = `thumb-${Math.random().toString(36).slice(2, 8)}`
</script>

<template>
  <svg viewBox="0 0 64 64" aria-hidden="true">
    <defs>
      <linearGradient :id="id" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" :stop-color="up ? '#b6f27a' : '#ff9a7a'" />
        <stop offset="1" :stop-color="up ? '#3f9b28' : '#c4281c'" />
      </linearGradient>
    </defs>
    <g :transform="up ? undefined : 'rotate(180 32 34)'" stroke="#1b1b1b" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round">
      <path :fill="`url(#${id})`" d="M22 30 L30 30 L38 11 C40.5 5.5 48 7.5 46.5 14 L43.5 28 L56 28 C62 28 62.5 35 58 36.5 C62.5 38 62 44 57 44.5 C61 46 60 52 55 52.5 C58.5 54 57 60 51.5 60 L22 60 Z" />
      <path fill="none" stroke-width="2.5" d="M44 36.5 H57 M45 44.5 H56 M45 52.5 H54" />
      <rect x="5" y="27" width="17" height="35" rx="3" fill="#3b5881" />
      <path fill="none" stroke="#fff" stroke-opacity="0.55" stroke-width="2.5" d="M33 29 L40.5 13" />
      <circle cx="13.5" cy="54" r="2.2" fill="#fff" stroke="none" />
    </g>
  </svg>
</template>
