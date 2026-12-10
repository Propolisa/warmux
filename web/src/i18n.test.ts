// The page's text is translated: the page's own msgids (those the engine's
// catalog lacks) have a translation in web/po for every language of the
// engine, translations keep the placeholders of their msgid, and no
// user-visible string literal bypasses t().
import { describe, expect, it } from 'vitest'
import { STRING, WEB_PO, languages, messages, pageMsgids, readPo, sources, unquote, webMsgids } from '../scripts/i18n.mjs'

const files = sources()
const msgids = pageMsgids(files)
const own = webMsgids(msgids)
const placeholders = (s: string) => s.match(/%[sdu]/g)?.join() ?? ''

describe('translations', () => {
  it.each(languages())('%s', (lang) => {
    const catalog = messages(lang)
    expect(own.filter((id) => !catalog[id]), 'untranslated').toEqual([])
    expect(msgids.filter((id) => catalog[id] && placeholders(catalog[id]) !== placeholders(id)), 'placeholders').toEqual([])
    expect(readPo(`${WEB_PO}/${lang}.po`).map((e) => e.msgid).filter((id) => !own.includes(id)), 'unused').toEqual([])
  })
})

// Heuristics for text that bypasses t():
// - template text with letters, outside {{ }};
// - static text attributes (aria-label, title, placeholder, alt, label, message)
//   with letters, and template literals with words in bound ones;
// - in scripts, sentences (a capital, then words) and UI fields (label, caption,
//   text, title, message, hint) given a literal;
// - t() of anything but a literal that holds a literal (t(a ? 'x' : 'y')).
const NOT_TEXT = new Set(['Warmux', 'II', 'x', 'github.com/propolisa/warmux'])
const TEXT_ATTR = 'aria-label|title|placeholder|alt|label|message'
const letters = (s: string) => /\p{L}/u.test(s) && !NOT_TEXT.has(s.trim())
const TAG = /<\/?[\w-]+(?:\s+[^\s=>/]+(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?)*\s*\/?>/g
const stripComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

function templateIssues(html: string) {
  html = html.replace(/<!--[\s\S]*?-->/g, '')
  const issues = html.replace(/\{\{[\s\S]*?\}\}/g, ' ').split(TAG).map((s) => s.trim()).filter(letters)
  for (const [tag] of html.matchAll(TAG)) {
    for (const [, bound, name, value] of tag.matchAll(/\s(:?)([\w-]+)="([^"]*)"/g)) {
      if (!new RegExp(`^(${TEXT_ATTR})$`).test(name)) continue
      if (bound) issues.push(...scriptIssues(value).map((s) => `${name}: ${s}`))
      else if (letters(value)) issues.push(`${name}="${value}"`)
    }
  }
  for (const [, code] of html.matchAll(/\{\{([\s\S]*?)\}\}/g)) issues.push(...scriptIssues(code))
  return issues
}

function scriptIssues(code: string) {
  code = stripComments(code)
  const issues: string[] = []
  const words = /\p{Lu}\p{Ll}*[,:]? \p{L}/u
  for (const m of code.matchAll(new RegExp(STRING, 'g'))) {
    const before = code.slice(0, m.index).trimEnd()
    if (/(?<![\w$.])t\($|\bimport\b.*from$|\b(Error|console\.\w+)\($/.test(before)) continue
    const s = unquote(m[0])
    if (words.test(s) || (/\b(label|caption|text|title|message|hint)\s*:$/.test(before) && letters(s))) issues.push(s)
  }
  for (const m of code.matchAll(/`([^`]*)`/g)) {
    const text = m[1].replace(/\$\{[^}]*\}/g, ' ')
    if (/\p{L}{2,}[^/]* \p{L}/u.test(text) && !/[/.(]/.test(text)) issues.push(m[0])
  }
  for (const m of code.matchAll(new RegExp(String.raw`(?<![\w$.])t\((?!\s*(?:${STRING})\s*[,)])[^()]*?(${STRING})`, 'g'))) issues.push(`t(…${m[1]}…)`)
  return issues
}

// The mock engine stands for the engine, which translates its own text.
const checked = files.filter(([f]) => f !== 'engine/mock.ts')

describe('no text bypasses t()', () => {
  it.each(checked)('%s', (file, text) => {
    const template = text.match(/<template>([\s\S]*)<\/template>/)?.[1] ?? ''
    const script = file.endsWith('.vue') ? text.match(/<script[^>]*>([\s\S]*?)<\/script>/)?.[1] ?? '' : text
    expect([...templateIssues(template), ...scriptIssues(script)]).toEqual([])
  })
})
