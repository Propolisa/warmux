// Error log for testing on a phone without dev tools: open the app once with
// ?debug (?debug=0 turns it off again; it sticks, so it also reaches the
// installed app). Console errors and warnings, uncaught errors and rejected
// promises are collected in a small panel with a Copy button.
const flag = new URLSearchParams(location.search).get('debug')
if (flag !== null) flag === '0' ? localStorage.removeItem('warmux.debug') : localStorage.setItem('warmux.debug', '1')

if (localStorage.getItem('warmux.debug')) {
  const t0 = performance.now()
  const lines: string[] = []
  const panel = document.createElement('details')
  panel.className = 'wx-debug'
  panel.innerHTML = '<summary></summary><button type="button">Copy</button><pre></pre>'
  const [summary, copy, pre] = [...panel.children] as HTMLElement[]
  const render = () => { summary.textContent = `⚠ ${lines.length}`; pre.textContent = lines.join('\n') }
  const text = (a: unknown) => (a instanceof Error ? a.stack ?? String(a) : typeof a === 'object' ? JSON.stringify(a) : String(a))
  const log = (kind: string, args: unknown[]) => {
    lines.push(`${((performance.now() - t0) / 1000).toFixed(1)}s ${kind} ${args.map(text).join(' ')}`)
    render()
  }
  for (const kind of ['error', 'warn'] as const) {
    const original = console[kind].bind(console)
    console[kind] = (...args: unknown[]) => { log(kind, args); original(...args) }
  }
  addEventListener('error', (e) => log('uncaught', [e.error ?? e.message]))
  addEventListener('unhandledrejection', (e) => log('rejected', [e.reason]))
  copy.onclick = () => navigator.clipboard.writeText(`${navigator.userAgent}\n${location.href}\n${lines.join('\n')}`)
    .then(() => (copy.textContent = 'Copied'), () => getSelection()?.selectAllChildren(pre))
  render()
  document.body.append(panel)
}
