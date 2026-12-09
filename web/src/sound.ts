// Menu sounds and music, as the native menus play them (menu.cpp: ok/cancel
// on the action buttons, main_menu.cpp: clic; jukebox "menu" playlist).
import { watch } from 'vue'
import { art, settings, view } from './store'

export type MenuSound = 'ok' | 'cancel' | 'clic' | 'error'

export function play(name: MenuSound) {
  if (!settings.effectsOn || !settings.effects) return
  const audio = new Audio(art(`sound/default/misc/${name}.ogg`))
  audio.volume = settings.effects / 100
  audio.play().catch(() => {}) // autoplay policy: ignore until first gesture
}

// Menu music: starts on the first gesture (browsers forbid autoplay), stops in game.
let music: HTMLAudioElement | null = null
function updateMusic() {
  music ??= Object.assign(new Audio(art('music/menu/Divertissement_pour_flute.ogg')), { loop: true })
  music.volume = settings.music / 100
  if (view.value === 'game' || !settings.musicOn || !settings.music) music.pause()
  else music.play().catch(() => {})
}
addEventListener('pointerdown', updateMusic, { once: true })
watch([view, () => settings.music, () => settings.musicOn], () => music && updateMusic())
