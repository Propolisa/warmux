// Translations: the menus' labels are the engine's own msgids, so both use
// engine/po (the menus through assets/locale/<lang>.json from gen-catalog,
// the engine through its locale-<lang> pack). `t` is reactive on the language.
import { computed, ref, watch } from 'vue'
import { catalog, settings } from './store'

/** Language code of engine/po in use: the chosen one, else the browser's best match, else English. */
export const language = computed(() => {
  const codes = catalog.value?.languages.map((l) => l.code) ?? []
  if (codes.includes(settings.language)) return settings.language
  for (const tag of navigator.languages) {
    const [lang, region] = tag.split('-')
    const match = codes.find((c) => c === `${lang}_${region}`) ?? codes.find((c) => c === lang || c.startsWith(`${lang}_`))
    if (match) return match
  }
  return 'en'
})
const messages = ref<Record<string, string>>({})
watch(language, async (code) => {
  const res = code === 'en' ? null : await fetch(`assets/locale/${code}.json`).catch(() => null)
  messages.value = res?.ok ? await res.json() : {}
  document.documentElement.lang = code.replace('_', '-')
}, { immediate: true })

/** gettext: the translation of `msgid`, with `%s` replaced by `args` in order (Format()). */
export function t(msgid: string, ...args: (string | number)[]): string {
  let i = 0
  return (messages.value[msgid] || msgid).replace(/%[sdu]/g, () => String(args[i++] ?? ''))
}
