// The session's log, for "Copy log" (components/CopyLog.vue): everything the
// console gets (the engine's stdout and stderr, the page's and the network
// library's messages, `net` events) and uncaught errors, timed from the
// page's start, the last MAX_LINES.
//
// Open the app once with ?debug for a small panel of its warnings and errors
// (testing on a phone without dev tools); ?debug=0 turns it off again. It
// sticks, so it also reaches the installed app.
const MAX_LINES = 2000
const t0 = performance.now()
const lines: string[] = []
const listeners: (() => void)[] = []

const json = (a: object) => { try { return JSON.stringify(a) } catch { return String(a) } }
const text = (a: unknown) => (a instanceof Error ? a.stack ?? String(a) : a && typeof a === 'object' ? json(a) : String(a))
function log(kind: string, args: unknown[]) {
  lines.push(`${((performance.now() - t0) / 1000).toFixed(1)}s ${kind} ${args.map(text).join(' ')}`)
  if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES)
  listeners.forEach((f) => f())
}
for (const kind of ['log', 'info', 'warn', 'error'] as const) {
  const original = console[kind].bind(console)
  console[kind] = (...args: unknown[]) => { log(kind, args); original(...args) }
}
addEventListener('error', (e) => log('uncaught', [e.error ?? e.message]))
addEventListener('unhandledrejection', (e) => log('rejected', [e.reason]))

// Room passwords, relay tokens and keys, wherever they show: in a URL or JSON,
// as the engine's host logs a wrong one, and the given secrets as they are.
const SECRETS = [/\b((?:password|token|key|credential)=)[^&\s"']+/gi, /("(?:password|token|credential|username)"\s*:\s*")[^"]*/gi, /(wrong password )\S+/gi]
export function redact(s: string, secrets: (string | undefined)[] = []) {
  for (const secret of secrets) if (secret) s = s.split(secret).join('***')
  return SECRETS.reduce((s, re) => s.replace(re, '$1***'), s)
}

/** The log after a header, its secrets hidden. */
export const logText = (header: string[], secrets: (string | undefined)[] = []) =>
  redact([...header, '', ...lines].join('\n'), secrets)

const flag = new URLSearchParams(location.search).get('debug')
if (flag !== null) flag === '0' ? localStorage.removeItem('warmux.debug') : localStorage.setItem('warmux.debug', '1')
if (localStorage.getItem('warmux.debug')) {
  const panel = document.createElement('details')
  panel.className = 'wx-debug'
  panel.innerHTML = '<summary></summary><pre></pre>'
  const [summary, pre] = [...panel.children] as HTMLElement[]
  listeners.push(() => {
    const problems = lines.filter((l) => / (warn|error|uncaught|rejected) /.test(l))
    summary.textContent = `⚠ ${problems.length}`
    pre.textContent = redact(problems.join('\n'))
  })
  listeners[0]()
  document.body.append(panel)
}
