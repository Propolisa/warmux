// The page's translations: its msgids are the string literals of its `t('…')`
// calls (web/src); the engine's catalog (engine/po/<lang>.po) translates
// those it shares with the menus, web/po/<lang>.po the page's own.
// Shared by gen-catalog.mjs and the i18n test.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const ENGINE_PO = join(root, 'engine', 'po')
export const WEB_PO = join(root, 'web', 'po')
export const SRC = join(root, 'web', 'src')

/** web/src's .vue and .ts files (tests aside): [path, text]. */
export function sources(dir = SRC) {
  return readdirSync(dir, { recursive: true }).sort()
    .filter((f) => /\.(vue|ts)$/.test(f) && !/\.(test|d)\.ts$/.test(f))
    .map((f) => [f, readFileSync(join(dir, f), 'utf8')])
}

// A quoted JS string literal: its value (escapes \n, \t and \<char>).
export const STRING = String.raw`'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"`
export const unquote = (s) => s.slice(1, -1).replace(/\\(.)/g, (_, c) => ({ n: '\n', t: '\t' })[c] ?? c)
const CALL = new RegExp(String.raw`(?<![\w$.])t\(\s*(${STRING})`, 'g')

/** The msgids of the page: the literal first arguments of its t() calls. */
export function pageMsgids(files = sources()) {
  return [...new Set(files.flatMap(([, text]) => [...text.matchAll(CALL)].map((m) => unquote(m[1]))))].sort()
}

/** A gettext catalog's entries (msgctxt and plurals' other forms aside). */
export function readPo(file) {
  const str = (lines) => lines.map((l) => JSON.parse(l.replace(/^(msgid|msgstr(\[0\])?)\s+/, ''))).join('')
  const bytes = readFileSync(file)
  const charset = bytes.toString('latin1').match(/charset=([\w-]+)/)?.[1] ?? 'utf-8' // hu.po, et.po: ISO-8859-*
  return new TextDecoder(charset).decode(bytes).split(/\n\s*\n/).flatMap((entry) => {
    const lines = entry.split('\n').filter((l) => !l.startsWith('#'))
    const start = (re) => lines.findIndex((l) => re.test(l))
    const id = start(/^msgid /), msgstr = start(/^msgstr(\[0\])? /)
    if (id < 0 || msgstr < 0) return []
    const end = (i) => { let j = i + 1; while (j < lines.length && lines[j].startsWith('"')) j++; return j }
    const msgid = str(lines.slice(id, end(id)))
    return msgid ? [{ msgid, msgstr: str(lines.slice(msgstr, end(msgstr))), fuzzy: /^#,.*fuzzy/m.test(entry) }] : []
  })
}

/** {msgid: msgstr} of a catalog, without fuzzy and untranslated entries (as gettext). */
export const translations = (file) =>
  Object.fromEntries(readPo(file).filter((e) => e.msgstr && !e.fuzzy).map((e) => [e.msgid, e.msgstr]))

/** The engine's languages (engine/po/<lang>.po). */
export const languages = () => readdirSync(ENGINE_PO).filter((f) => f.endsWith('.po')).map((f) => f.slice(0, -3)).sort()

/** A language's messages: the page's own (web/po), then the engine's, which win. */
export function messages(lang) {
  const file = join(WEB_PO, `${lang}.po`)
  const web = existsSync(file) ? translations(file) : {}
  return { ...web, ...translations(join(ENGINE_PO, `${lang}.po`)) }
}

/** The page's msgids the engine's catalog lacks (web/po translates them). */
export function webMsgids(msgids = pageMsgids()) {
  const engine = new Set(languages().flatMap((l) => readPo(join(ENGINE_PO, `${l}.po`)).map((e) => e.msgid)))
  return msgids.filter((id) => !engine.has(id))
}
