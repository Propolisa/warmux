// Every weapon that shows the launch button has its kind written down, and the
// table names only weapons the game has (engine/data/game_mode).
import { expect, test, vi } from 'vitest'

vi.mock('../i18n', () => ({ t: (msgid: string) => msgid }))
const { WEAPONS, launchIcon, launchKind, launchLabel } = await import('./launch')

const modes = import.meta.glob<string>('../../../engine/data/game_mode/{classic,blitz,unlimited}.xml', { query: '?raw', import: 'default', eager: true })
// Each mode's weapons: [id, aims] (min_angle != max_angle, as Weapon::UseCrossHair).
const weapons = Object.values(modes).flatMap((text) => {
  const xml = text.match(/<weapons>([\s\S]*)<\/weapons>/)![1]
  return [...xml.matchAll(/<(\w+)>([\s\S]*?)<\/\1>/g)].map(([, id, body]): [string, boolean] => {
    const angle = (k: string) => body.match(new RegExp(`<${k}>(-?\\d+)</${k}>`))?.[1] ?? '0'
    return [id, angle('min_angle') !== angle('max_angle')]
  })
})

test('every weapon that does not aim has a launch kind', () => {
  const listed = new Set(Object.values(WEAPONS).flat())
  expect(weapons.length).toBeGreaterThan(30)
  expect([...new Set(weapons.filter(([, aims]) => !aims).map(([id]) => id))].filter((id) => !listed.has(id))).toEqual([])
  expect([...listed].filter((id) => !weapons.some(([w]) => w === id))).toEqual([])
})

test('each kind has its picture and name; unknown weapons get "use"', () => {
  for (const kind of Object.keys(WEAPONS) as (keyof typeof WEAPONS)[]) {
    expect(launchIcon(kind)).toMatch(/launch-\w+\.svg/)
    expect(launchLabel(kind)).toBeTruthy()
  }
  expect(launchKind('dynamite')).toBe('drop')
  expect(launchKind('no-such-weapon')).toBe('use')
  expect(launchKind(undefined)).toBe('use')
})
