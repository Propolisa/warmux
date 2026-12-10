// Key labels for the help and key-binding screens, from the engine's
// bindings (engine/data/warmux_default_config.xml → catalog.keyBindings).
import type { KeyBinding } from './bridge'
import { t } from '../i18n'

const MODIFIERS = ['shift', 'control', 'alt'] as const

const KEY_LABELS: Record<string, string> = {
  left: '←', right: '→', up: '↑', down: '↓', return: 'Enter', space: 'Space', escape: 'Esc',
  pageup: 'PgUp', pagedown: 'PgDn', kp_plus: 'Num +', kp_minus: 'Num −', control: 'Ctrl',
}
export const keyLabel = (b: KeyBinding) =>
  [...MODIFIERS.filter((m) => b[m]), b.key]
    .map((k) => KEY_LABELS[k] ?? k[0].toUpperCase() + k.slice(1))
    .join(' + ')

// The engine's names of the actions (ManMachineInterface::GetHumanReadableKeyName).
const actionLabels = (): Record<string, string> => ({
  quit: t('Quit'), weapons1: t("'Heavy' weapon category"), weapons2: t("'Rifle' weapon category"),
  weapons3: t("'Throwing' weapon category"), weapons4: t("'Special' weapon category"), weapons5: t("'Duel' weapon category"),
  weapons6: t("'Move' weapon category"), weapons7: t("'Tool' weapon category"), weapons8: t('Weapon category 8'),
  pause: t('Pause'), fullscreen: t('Toggle fullscreen'), toggle_interface: t('Toggle interface'), center: t('Center on active character'),
  toggle_weapons_menus: t('Toggle weapons menu'), chat: t('Chat'), move_left: t('Move left'), move_left_slowly: t('Move left slowly'),
  move_right: t('Move right'), move_right_slowly: t('Move right slowly'), up: t('Up'), up_slowly: t('Up slowly'),
  down: t('Down'), down_slowly: t('Down slowly'), move_camera_left: t('Move camera left'), move_camera_right: t('Move camera right'),
  move_camera_up: t('Move camera up'), move_camera_down: t('Move camera down'), jump: t('Jump'), high_jump: t('High jump'),
  help: t('Help'), back_jump: t('Back jump'), shoot: t('Shoot'), change_weapon: t('Change weapon'),
  weapon_less: t('Decrease explosion delay'), weapon_more: t('Increase explosion delay'), next_character: t('Next character'),
  menu_options_from_game: t('Open options menu'), minimap_from_game: t('Toggle minimap'), decrease_minimap: t('Decrease minimap size'),
  increase_minimap: t('Increase minimap size'), decrease_volume: t('Decrease sound volume'), increase_volume: t('Increase sound volume'),
  screenshot: t('Take screenshot'),
})
export const actionLabel = (action: string) => {
  const delay = action.match(/^weapon_(\d)$/)?.[1]
  return delay ? t('Explosion delay of %u', delay) : actionLabels()[action] ?? action
}
