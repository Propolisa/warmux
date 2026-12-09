// The touch overlay's buttons. One table drives both the in-game overlay and
// the Help screen, so they can never disagree. `action` names an engine
// action from the default key bindings; `hold` keeps the key down while the
// finger is down (walking, aiming, charging a shot).
export interface TouchControl {
  action: string
  label: string
  icon: string // SVG path, 24×24 viewBox
  hold?: boolean
  zone: 'move' | 'act' | 'top'
  big?: boolean
}

export const TOUCH_CONTROLS: TouchControl[] = [
  { action: 'move_left', label: 'Walk left', icon: 'M15 5 8 12l7 7', hold: true, zone: 'move' },
  { action: 'move_right', label: 'Walk right', icon: 'm9 5 7 7-7 7', hold: true, zone: 'move' },
  { action: 'up', label: 'Aim up', icon: 'm5 15 7-7 7 7', hold: true, zone: 'act' },
  { action: 'down', label: 'Aim down', icon: 'm5 9 7 7 7-7', hold: true, zone: 'act' },
  { action: 'back_jump', label: 'Back jump', icon: 'M18 18c0-7-4-11-10-11m0 0 4-3m-4 3 4 3', zone: 'act' },
  { action: 'high_jump', label: 'High jump', icon: 'M12 20V5m0 0-5 5m5-5 5 5M7 3h10', zone: 'act' },
  { action: 'jump', label: 'Jump', icon: 'M6 18c0-7 4-11 10-11m0 0-4-3m4 3-4 3', zone: 'act' },
  { action: 'shoot', label: 'Fire (hold to charge)', icon: 'M12 3v4m0 10v4M3 12h4m10 0h4M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8', hold: true, zone: 'act', big: true },
  { action: 'toggle_weapons_menus', label: 'Weapons', icon: 'M4 7h16M4 12h16M4 17h16', zone: 'top' },
  { action: 'next_character', label: 'Next character', icon: 'M8 12a4 4 0 1 0 8 0 4 4 0 0 0-8 0M3 21c1-4 5-5 9-5s8 1 9 5', zone: 'top' },
  { action: 'center', label: 'Center camera', icon: 'M12 2v5m0 10v5M2 12h5m10 0h5M12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6', zone: 'top' },
]
