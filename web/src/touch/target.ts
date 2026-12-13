// The target picked on the map for a weapon that takes one (launch.ts
// Flow.target: air attack, anvil, teleport, girder), in world pixels, until
// the launch button calls it in (Sling.vue), as a click there would.
import { reactive } from 'vue'
import { command } from '../engine/session'

export const pick = reactive({ at: null as [number, number] | null, facing: 1 as -1 | 1 })

/** Calls the target in (facing: the weapon's direction counts); false when none is picked. */
export function callIn(facing: boolean): boolean {
  if (!pick.at) return false
  command({ type: 'target', x: Math.round(pick.at[0]), y: Math.round(pick.at[1]), ...(facing && { facing: pick.facing }) })
  pick.at = null
  return true
}
