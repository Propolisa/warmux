// Every piece of original art the UI names must ship: a path the catalog
// doesn't know is a missing picture or sound at run time. Paths built at run
// time (`menu/player_local_${kind}.png`) must match at least one shipped file.
import { expect, test } from 'vitest'

const sources = import.meta.glob<string>(['./**/*.{vue,ts}', '!./**/*.test.ts'], { query: '?raw', import: 'default', eager: true })
const catalog = Object.values(import.meta.glob<{ art: Record<string, string> }>('../public/catalog.json', { import: 'default', eager: true }))[0]
const PATH = /(['"`])((?:menu|icon|team|map|weapon|interface|object|sound|music|font|body|particle|water)\/[^'"`\s]+\.(?:png|jpe?g|webp|ogg|ttf|svg))\1/g

test('all art the UI refers to is in the catalog', () => {
  const art = Object.keys(catalog.art)
  const used = new Set(Object.values(sources).flatMap((code) => [...code.matchAll(PATH)].map((m) => m[2])))
  expect(used.size).toBeGreaterThan(10)
  const missing = [...used].filter((p) => {
    const pattern = new RegExp(`^${p.split(/\$\{[^}]*\}/).map((part: string) => part.replace(/[.*+?^()|[\]\\]/g, '\\$&')).join('[^/]+')}$`)
    return !art.some((a) => pattern.test(a))
  })
  expect(missing).toEqual([])
})
