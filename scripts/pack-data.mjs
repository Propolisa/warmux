#!/usr/bin/env node
// Splits engine/data into Emscripten file_packager packs, mounted under /data:
//   core      everything the engine needs to boot and play, plus every map's
//             config.xml + preview so the engine lists all maps
//   map-<id>  the rest of one map (terrain, sky, decorations)
//   music     background music (optional)
//   font-cjk  Japanese / Chinese fonts (only for those languages)
//   locale-<lang>  engine/po/<lang>.po compiled to /locale/<lang>/LC_MESSAGES/warmux.mo
//             (msgfmt), loaded when that language is chosen
// Each pack is <name>.js (ES module: `await load(Module)`, before or after the
// engine started), <name>.js.metadata and <name>.data. packs.json lists them
// with their download size so the UI can show progress and lazy-load maps.
//
// Usage: node scripts/pack-data.mjs [outdir]   (default web/public/engine)
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const data = `${root}/engine/data`
const out = path.resolve(process.argv[2] ?? `${root}/web/public/engine`)
const emsdk = process.env.EMSDK ?? '/opt/emsdk'
const packager = `${emsdk}/upstream/emscripten/tools/file_packager.py`

// Never shipped: desktop/installer icons, other platforms' configs, the unused
// virtual keyboard and orphaned files. (DTDs stay: XML files reference them.)
const junk = ['*/icon', '*/vkeyb', '*.desktop', '*/.nomedia', '*/readme.txt',
  `${data}/warmux_default_*_config.xml`, `${data}/object/smokea.png`]
const cjkFonts = ['VL-Gothic-Regular.ttf', 'wqy-microhei-lite.ttc']

const maps = fs.readdirSync(`${data}/map`, { withFileTypes: true })
  .filter(d => d.isDirectory()).map(d => d.name).sort()
// Files of a map that core carries: its config and the preview it names.
const mapIndexFiles = m => ['config.xml',
  fs.readFileSync(`${data}/map/${m}/config.xml`, 'utf8').match(/name="preview"\s+file="([^"]+)"/)[1]]

// Translations: one tiny pack per language, laid out as gettext expects.
const po = `${root}/engine/po`
const mo = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR ?? '/tmp'), 'warmux-mo-'))
const langs = fs.readdirSync(po).filter(f => f.endsWith('.po')).map(f => f.slice(0, -3)).sort()
for (const l of langs) {
  fs.mkdirSync(`${mo}/${l}/LC_MESSAGES`, { recursive: true })
  execFileSync('msgfmt', ['-o', `${mo}/${l}/LC_MESSAGES/warmux.mo`, `${po}/${l}.po`])
}

const packs = [
  { name: 'core', preload: [`${data}@/data`], exclude: [
    `${data}/music`, ...cjkFonts.map(f => `${data}/font/${f}`),
    ...maps.flatMap(m => [`${data}/map/${m}/*`, ...mapIndexFiles(m).map(f => `!${data}/map/${m}/${f}`)])] },
  ...maps.map(m => ({ name: `map-${m}`, map: m, preload: [`${data}/map/${m}@/data/map/${m}`],
    exclude: mapIndexFiles(m).map(f => `${data}/map/${m}/${f}`) })),
  { name: 'music', preload: [`${data}/music@/data/music`] },
  { name: 'font-cjk', preload: cjkFonts.map(f => `${data}/font/${f}@/data/font/${f}`) },
  ...langs.map(l => ({ name: `locale-${l}`, lang: l, preload: [`${mo}/${l}@/locale/${l}`] })),
]

fs.mkdirSync(out, { recursive: true })
for (const f of fs.readdirSync(out)) if (/\.(data|js\.metadata)$/.test(f)) fs.rmSync(`${out}/${f}`)
const manifest = packs.map(({ name, map, lang, preload, exclude = [] }) => {
  execFileSync('python3', [packager, `${name}.data`, '--preload', ...preload,
    '--exclude', ...junk, ...exclude, `--js-output=${name}.js`,
    '--separate-metadata', '--export-es6', '--no-node', '--quiet'], { cwd: out, stdio: 'inherit' })
  const files = JSON.parse(fs.readFileSync(`${out}/${name}.js.metadata`)).files.length
  return { name, ...(map && { map }), ...(lang && { lang }), size: fs.statSync(`${out}/${name}.data`).size, files }
})
fs.rmSync(mo, { recursive: true })
fs.writeFileSync(`${out}/packs.json`, JSON.stringify({ packs: manifest }, null, 1) + '\n')

const mb = n => (n / 2 ** 20).toFixed(2) + ' MB'
const smallest = manifest.filter(p => p.map).sort((a, b) => a.size - b.size)[0]
console.log(`${manifest.length} packs in ${out}: core ${mb(manifest[0].size)}, ` +
  `smallest map ${smallest.map} ${mb(smallest.size)}, ` +
  `all ${mb(manifest.reduce((s, p) => s + p.size, 0))}`)
