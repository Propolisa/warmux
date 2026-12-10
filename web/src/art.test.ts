// Every piece of original art the UI names must ship: a path the catalog
// doesn't know is a missing picture or sound at run time. Paths built at run
// time (`menu/player_local_${kind}.png`) must match at least one shipped file.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

const src = join(__dirname)
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(join(dir, e.name)) : /\.(vue|ts)$/.test(e.name) && !e.name.endsWith('.test.ts') ? [join(dir, e.name)] : [])
const PATH = /(['"`])((?:menu|icon|team|map|weapon|interface|sound|music|font)\/[^'"`\s]+\.(?:png|jpe?g|webp|ogg|ttf|svg))\1/g

test('all art the UI refers to is in the catalog', () => {
  const art = Object.keys(JSON.parse(readFileSync(join(src, '../public/catalog.json'), 'utf8')).art)
  const used = new Set(files(src).flatMap((f) => [...readFileSync(f, 'utf8').matchAll(PATH)].map((m) => m[2])))
  expect(used.size).toBeGreaterThan(10)
  const missing = [...used].filter((p) => {
    const pattern = new RegExp(`^${p.split(/\$\{[^}]*\}/).map((s) => s.replace(/[.*+?^()|[\]\\]/g, '\\$&')).join('[^/]+')}$`)
    return !art.some((a) => pattern.test(a))
  })
  expect(missing).toEqual([])
})
