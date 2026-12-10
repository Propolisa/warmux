// Stand-in engine for UI work and tests (used when engine/warmux.js is
// missing, or with ?mock). Draws the chosen map's preview, the teams, and the
// keys and taps it receives. Every third shot (Space or tap) ends the game,
// to exercise the results screen.
import type { CustomTeam, Engine, GameSetup, Listener, Results } from './bridge'
import { art, catalog } from '../store'

export function createMockEngine(canvas: HTMLCanvasElement, emit: Listener): Engine {
  const ctx = canvas.getContext('2d')!
  let setup: GameSetup | null = null
  let preview: HTMLImageElement | null = null
  let flags: HTMLImageElement[] = []
  let paused = false
  let shots = 0
  let chargeStart = 0
  const keys: string[] = []
  let customTeams: CustomTeam[] = []
  let keyBindings = catalog.value?.keyBindings ?? []

  const image = (src: string) => Object.assign(new Image(), { src })

  // Space or a tap fires: hold to charge, release to shoot.
  function press(key: string) {
    if (!setup || paused) return
    keys.unshift(key)
    keys.length = Math.min(keys.length, 6)
    if (key === 'Space' || key === 'Tap') chargeStart = performance.now()
  }
  function release() {
    if (!setup || !chargeStart) return
    chargeStart = 0
    if (++shots % 3 === 0) emit('game-over', results(setup))
  }
  addEventListener('keydown', (e) => { if (!e.repeat) press(e.key === ' ' ? 'Space' : e.key) })
  addEventListener('keyup', (e) => { if (e.key === ' ') release() })
  canvas.addEventListener('pointerdown', () => press('Tap'))
  canvas.addEventListener('pointerup', release)

  function results(s: GameSetup): Results {
    const teams = s.teams.map((t, i) => ({ id: t.id, name: catalog.value?.teams.find((c) => c.id === t.id)?.name ?? t.id, energy: i === 0 ? 40 + t.characters * 10 : 0, alive: i === 0 }))
    return { winner: teams[0]?.id ?? null, teams }
  }

  function draw() {
    requestAnimationFrame(draw)
    if (!setup) return
    const w = (canvas.width = canvas.clientWidth)
    const h = (canvas.height = canvas.clientHeight)
    ctx.fillStyle = '#2b356c'
    ctx.fillRect(0, 0, w, h)
    if (preview?.complete && preview.naturalWidth) {
      const s = Math.max(w / preview.naturalWidth, h / preview.naturalHeight)
      ctx.drawImage(preview, (w - preview.naturalWidth * s) / 2, (h - preview.naturalHeight * s) / 2, preview.naturalWidth * s, preview.naturalHeight * s)
    }
    const size = Math.min(48, w / 12)
    flags.forEach((f, i) => f.complete && ctx.drawImage(f, w / 2 - (flags.length * (size + 8)) / 2 + i * (size + 8), h * 0.55, size, size))
    ctx.font = `bold ${Math.max(14, size / 2.4)}px Ubuntu, sans-serif`
    ctx.textAlign = 'center'
    ctx.fillStyle = 'rgb(0 0 0 / 0.55)'
    ctx.fillRect(0, h * 0.18, w, size * 1.6)
    ctx.fillStyle = '#fff'
    ctx.fillText(`Mock engine — ${setup.map} · ${setup.mode}${paused ? ' · paused' : ''}`, w / 2, h * 0.18 + size)
    ctx.fillText(keys.join('  ') || 'press keys or tap', w / 2, h * 0.55 + size * 1.8)
    if (chargeStart) {
      const p = Math.min(1, (performance.now() - chargeStart) / 2000)
      ctx.fillStyle = '#ffd447'
      ctx.fillRect(w * 0.3, h * 0.55 + size * 2.3, w * 0.4 * p, size / 4)
    }
  }
  requestAnimationFrame(draw)

  return {
    mock: true,
    setConfig: () => {},
    startGame(s) {
      setup = s
      shots = 0
      keys.length = 0
      paused = false
      const c = catalog.value
      preview = image(c?.maps.find((m) => m.id === s.map)?.preview ?? art('map/random_map.jpg'))
      flags = s.teams.flatMap((t) => c?.teams.find((ct) => ct.id === t.id)?.flag ?? []).map(image)
      // The engine's loading steps, simulated so the loading screen is visible.
      const labels = ['Maps', 'Weapons', 'Teams', 'Sounds']
      let step = 0
      const tick = setInterval(() => {
        if (++step > labels.length) {
          clearInterval(tick)
          emit('game-started', undefined)
          emit('turn', { mine: true, weapon: 'bazooka', menu: false, bar: [0, 0] })
          return
        }
        emit('loading', { step, steps: labels.length, label: labels[step - 1] })
      }, 150)
    },
    catalog: () => ({ gameModes: catalog.value?.gameModes.map((m) => m.id) ?? [], customTeams: [...customTeams], keys: keyBindings }),
    gameMode: () => null,
    command(cmd) {
      if (cmd.type === 'pause' || cmd.type === 'resume') paused = cmd.type === 'pause'
      if (cmd.type === 'pause') emit('menu', { name: 'pause' })
      if (cmd.type === 'save-team' || cmd.type === 'delete-team') {
        const old = cmd.type === 'save-team' ? cmd.previous : cmd.name
        customTeams = customTeams.filter((t) => t.name !== old)
        if (cmd.type === 'save-team') customTeams.push({ name: cmd.name, characters: cmd.characters })
      }
      if (cmd.type === 'set-keys') keyBindings = cmd.keys
      if (cmd.type === 'key') cmd.pressed ? press(cmd.action === 'shoot' ? 'Space' : cmd.action) : cmd.action === 'shoot' && release()
      if (cmd.type === 'weapons-menu' || cmd.type === 'wheel') press(cmd.type)
      if (cmd.type === 'quit') { setup = null; emit('quit', undefined) }
    },
  }
}
