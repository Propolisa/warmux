// Menu sounds and music, as the native menus play them (menu.cpp: ok/cancel
// on the action buttons, main_menu.cpp: clic; jukebox "menu" playlist).
import { watch } from 'vue'
import { art, settings, view } from './store'
import { game } from './engine/session'
import { page } from './lifecycle'

export type MenuSound = 'ok' | 'cancel' | 'clic' | 'error'

export function play(name: MenuSound) {
  if (!settings.effectsOn || !settings.effects) return
  const audio = new Audio(art(`sound/default/misc/${name}.ogg`))
  audio.volume = settings.effects / 100
  audio.play().catch(() => {}) // autoplay policy: ignore until first gesture
}

// Menu music, the only one outside matches (the engine plays none on the web):
// starts on the first gesture (browsers forbid autoplay), stops while a match
// loads or plays, and goes on in the network lobby and the results, as natively;
// never from a page away (lifecycle.ts), back with the menu it belongs to.
let music: HTMLAudioElement | null = null
function updateMusic() {
  music ??= Object.assign(new Audio(art('music/menu/Divertissement_pour_flute.ogg')), { loop: true })
  music.volume = settings.music / 100
  const match = view.value === 'game' && !['lobby', 'results', 'error'].includes(game.phase)
  if (match || page.hidden || !settings.musicOn || !settings.music) music.pause()
  else music.play().catch(() => {})
}
addEventListener('pointerdown', updateMusic, { once: true })
watch([view, () => game.phase, () => page.hidden, () => settings.music, () => settings.musicOn], () => music && updateMusic())

// The touch slingshot's draw (touch/Sling.vue): the weapons' loading sound
// (sound/default/weapons/load.ogg), made here so that its pitch follows the
// draw. That sound is a square wave, its fundamental filtered away, rising
// from 21 to 91 Hz while a shot charges (MAX_TIME_LOADING, weapon.cpp), its
// log-frequency as time^1.5; the energy charges as time², so the pitch at an
// energy e is 21 × (91/21)^(e^0.75).
let audio: AudioContext | null = null
export function drawSound() {
  if (!settings.effectsOn || !settings.effects) return null
  audio ??= new AudioContext()
  void audio.resume()
  const now = audio.currentTime
  const tone = new OscillatorNode(audio, { type: 'square', frequency: 21 })
  const gain = new GainNode(audio, { gain: 0 })
  gain.gain.setTargetAtTime(0.3 * (settings.effects / 100), now, 0.08) // its fade in
  tone.connect(new BiquadFilterNode(audio, { type: 'highpass', frequency: 400 }))
    .connect(new BiquadFilterNode(audio, { type: 'lowpass', frequency: 1200 })).connect(gain).connect(audio.destination)
  tone.start()
  return {
    energy(e: number) { tone.frequency.setTargetAtTime(21 * (91 / 21) ** (e ** 0.75), audio!.currentTime, 0.02) },
    stop() { gain.gain.setTargetAtTime(0, audio!.currentTime, 0.02); tone.stop(audio!.currentTime + 0.1) },
  }
}
