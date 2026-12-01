#!/usr/bin/env node
// Drive the app's WebView on a connected device/emulator through the Chrome DevTools Protocol:
// evaluate JS, click by CSS selector or text, and take screenshots. Debug builds only (the
// WebView must be debuggable). Selectors beat adb tap coordinates: they survive layout changes.
//
//   node scripts/android-cdp.mjs [--pkg ch.duartesantos.opengym.offline] <command> [arg]
//     eval  "<js expression>"     print the JSON result
//     click "<css selector>"      click the first match
//     text  "<visible text>"      click the innermost element whose text matches exactly
//     shot  <file.png>            screenshot via adb screencap (includes system bars)
//     go    "#/plan"              navigate the hash router
//
// Never point this at the production package with real data unless you mean to.
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const args = process.argv.slice(2)
let pkg = 'ch.duartesantos.opengym.offline'
if (args[0] === '--pkg') { pkg = args[1]; args.splice(0, 2) }
const [cmd, arg] = args
const SDK = process.env.ANDROID_HOME || `${process.env.LOCALAPPDATA}/Android/Sdk`
const adb = (...a) => execFileSync(`${SDK}/platform-tools/adb`, a, { encoding: 'buffer', maxBuffer: 64 << 20 })

if (cmd === 'shot') {
  writeFileSync(arg, adb('exec-out', 'screencap', '-p'))
  console.log(arg)
  process.exit(0)
}

const pid = adb('shell', 'pidof', pkg).toString().trim()
if (!pid) throw new Error(`${pkg} is not running`)
const PORT = 9223
adb('forward', `tcp:${PORT}`, `localabstract:webview_devtools_remote_${pid}`)
const pages = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
const target = pages.find(p => p.type === 'page')
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
let id = 0
const send = (method, params = {}) => new Promise((res, rej) => {
  const my = ++id
  ws.addEventListener('message', function on(ev) {
    const m = JSON.parse(ev.data)
    if (m.id !== my) return
    ws.removeEventListener('message', on)
    m.error ? rej(new Error(m.error.message)) : res(m.result)
  })
  ws.send(JSON.stringify({ id: my, method, params }))
})
const evaluate = async expr => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
  return r.result.value
}

const CLICK_TEXT = t => `(() => {
  const want = ${JSON.stringify(t)}
  const all = [...document.querySelectorAll('button, a, [role=button], .item, .chip, .tag, span, div')]
  const hit = all.filter(e => e.offsetParent !== null && e.textContent.trim() === want)
    .sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length)[0]
  if (!hit) return 'not found: ' + want
  hit.click(); return 'clicked: ' + hit.tagName + '.' + hit.className
})()`

let out
if (cmd === 'eval') out = await evaluate(arg)
else if (cmd === 'click') out = await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(arg)}); if (!e) return 'not found'; e.click(); return 'clicked' })()`)
else if (cmd === 'text') out = await evaluate(CLICK_TEXT(arg))
else if (cmd === 'go') out = await evaluate(`location.hash = ${JSON.stringify(arg)}; location.hash`)
else throw new Error('usage: eval | click | text | shot | go')
console.log(typeof out === 'string' ? out : JSON.stringify(out, null, 2))
ws.close()
