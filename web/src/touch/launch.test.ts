// Every weapon that shows the launch button has its flow written down, the
// table names only weapons the game has (engine/data/game_mode), and each
// flow fits how the engine uses the weapon (engine/src/weapon).
import { expect, test, vi } from 'vitest'

vi.mock('../i18n', () => ({ t: (msgid: string) => msgid }))
const { FLOWS, flowOf, launchIcon, launchKind, launchLabel } = await import('./launch')

const modes = import.meta.glob<string>('../../../engine/data/game_mode/{classic,blitz,unlimited}.xml', { query: '?raw', import: 'default', eager: true })
// Each mode's weapons: [id, aims] (min_angle != max_angle, as Weapon::UseCrossHair).
const weapons = Object.values(modes).flatMap((text) => {
  const xml = text.match(/<weapons>([\s\S]*)<\/weapons>/)![1]
  return [...xml.matchAll(/<(\w+)>([\s\S]*?)<\/\1>/g)].map(([, id, body]): [string, boolean] => {
    const angle = (k: string) => body.match(new RegExp(`<${k}>(-?\\d+)</${k}>`))?.[1] ?? '0'
    return [id, angle('min_angle') !== angle('max_angle')]
  })
})
const aims = new Map(weapons)
// The weapons whose ChooseTarget fires or places them (engine/src/weapon/*.cpp).
const sources = import.meta.glob<string>('../../../engine/src/weapon/*.cpp', { query: '?raw', import: 'default', eager: true })
const chooses = new Set(Object.values(sources).flatMap((src) => (/::ChooseTarget\([^)]*\)\s*\{(?:(?!\n\})[\s\S])*[^_\w]Shoot\(\)/.test(src)
  ? [...src.matchAll(/\(\s*WEAPON_\w+,\s*"(\w+)"/g)].map((m) => m[1]) : [])))

test('every weapon that does not aim has its flow', () => {
  expect(weapons.length).toBeGreaterThan(30)
  expect([...new Set(weapons.filter(([, a]) => !a).map(([id]) => id))].filter((id) => !FLOWS[id])).toEqual([])
  expect(Object.keys(FLOWS).filter((id) => !aims.has(id))).toEqual([])
})

test('a target is picked on the map for the weapons that fire at a click, which do not aim', () => {
  expect(chooses.size).toBeGreaterThan(0)
  for (const [id] of weapons) expect(!!flowOf(id).target, id).toBe(chooses.has(id))
  for (const [id, flow] of Object.entries(FLOWS)) if (flow.target || flow.facing || flow.rotate) expect(aims.get(id), id).toBe(false)
})

test('each kind has its picture and name, each hint its line; unknown weapons get "use"', () => {
  for (const flow of Object.values(FLOWS)) {
    expect(launchIcon(flow.kind)).toMatch(/launch-\w+\.svg/)
    expect(launchLabel(flow.kind)).toBeTruthy()
    if (flow.hint) expect(flow.hint()).toBeTruthy()
  }
  expect(launchKind('dynamite')).toBe('drop')
  expect(launchKind('no-such-weapon')).toBe('use')
  expect(launchKind(undefined)).toBe('use')
})
