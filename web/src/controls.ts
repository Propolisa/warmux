// The touch overlay's buttons. One table drives the in-game overlay and the
// Help screen. `action` is an engine action from the default key bindings;
// `hold` keeps the key down while the finger is down (walk, aim, charge a
// shot); `longPress` sends another action when held (the original touch
// interface: "maintaining the touch to high jump").
// Art: pieces of the original touch bar (interface/not_skin/
// background_control_interface.png, 615×79) or menu icons; svg as fallback.
export const CONTROL_BAR = { src: 'interface/not_skin/background_control_interface.png', w: 615, h: 79 }

export interface TouchControl {
  action: string
  label: string
  zone: 'move' | 'act' | 'top'
  crop?: [x: number, y: number, w: number, h: number] // in CONTROL_BAR
  img?: string // engine/data path
  icon?: string // svg path, 24×24
  flip?: boolean
  hold?: boolean
  longPress?: string
  big?: boolean
}

export const TOUCH_CONTROLS: TouchControl[] = [
  { action: 'move_left', label: 'Walk left', crop: [6, 12, 54, 54], hold: true, zone: 'move' },
  { action: 'move_right', label: 'Walk right', crop: [60, 12, 54, 54], hold: true, zone: 'move' },
  { action: 'up', label: 'Aim up', crop: [436, 10, 54, 56], hold: true, zone: 'act' },
  { action: 'down', label: 'Aim down', crop: [490, 10, 54, 56], hold: true, zone: 'act' },
  { action: 'back_jump', label: 'Back jump', crop: [120, 12, 56, 56], flip: true, zone: 'act' },
  { action: 'jump', label: 'Jump (hold: high jump)', crop: [120, 12, 56, 56], longPress: 'high_jump', zone: 'act' },
  { action: 'shoot', label: 'Fire (hold to charge)', crop: [552, 12, 56, 56], hold: true, zone: 'act', big: true },
  { action: 'weapon_more', label: 'Weapon timer', crop: [178, 0, 48, 79], zone: 'act' },
  { action: 'toggle_weapons_menus', label: 'Weapons', img: 'menu/ico_weapons.png', zone: 'top' },
  { action: 'next_character', label: 'Next character', img: 'menu/ico_skins.png', zone: 'top' },
  { action: 'center', label: 'Center camera', icon: 'M12 2v5m0 10v5M2 12h5m10 0h5M12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6', zone: 'top' },
]
