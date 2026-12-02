import { useEffect, useRef } from 'react'
import { useUI } from '../store/useUI.js'

// One bottom sheet (or centered dialog) with swipe-to-dismiss.
function Sheet({ sheet }) {
  const { closeSheet } = useUI()
  const ref = useRef(null)
  const drag = useRef({ startY: null, delta: 0 })

  const onTouchStart = e => {
    const el = ref.current
    // a gesture that begins on a slider (or opted-out control) belongs to that control,
    // not to the sheet's swipe-to-dismiss — so it keeps working while you drag
    if (e.target.closest && e.target.closest('input[type=range], [data-nodrag]')) {
      drag.current = { startY: null, delta: 0 }
      return
    }
    drag.current = { startY: el.scrollTop <= 0 ? e.touches[0].clientY : null, delta: 0 }
  }
  const onTouchMove = e => {
    const el = ref.current, d = drag.current
    if (d.startY === null) return
    d.delta = e.touches[0].clientY - d.startY
    if (d.delta > 0 && el.scrollTop <= 0) {
      e.preventDefault()
      el.style.transition = 'none'
      el.style.transform = `translateY(${d.delta}px)`
    } else d.delta = 0
  }
  const onTouchEnd = () => {
    const el = ref.current, d = drag.current
    if (d.startY === null) return
    el.style.transition = 'transform .2s'
    if (d.delta > 90 && !sheet.locked) { el.style.transform = 'translateY(110%)'; setTimeout(() => closeSheet(sheet.id), 180) }
    else el.style.transform = ''
    d.startY = null
  }

  // non-passive touchmove so preventDefault works (bottom sheets only; centered dialogs have no ref)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    return () => el.removeEventListener('touchmove', onTouchMove)
  }, [])

  const close = () => closeSheet(sheet.id)
  if (sheet.kind === 'center') {
    return (
      <div>
        <div className="mback" onClick={() => { if (!sheet.locked) close() }} />
        <div className="center">{sheet.render(close)}</div>
      </div>
    )
  }
  return (
    <div>
      <div className="mback" onClick={() => { if (!sheet.locked) close() }} />
      <div className="sheet" ref={ref} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        <div className="grab" />
        {sheet.render(close)}
      </div>
    </div>
  )
}

export default function Modals() {
  const sheets = useUI(s => s.sheets)

  // lock the page behind any open sheet (iOS-safe)
  useEffect(() => {
    if (!sheets.length) return
    const y = window.scrollY || 0
    const b = document.body.style
    b.position = 'fixed'; b.top = -y + 'px'; b.left = '0'; b.right = '0'; b.width = '100%'
    return () => {
      b.position = b.top = b.left = b.right = b.width = ''
      window.scrollTo(0, y)
    }
  }, [sheets.length > 0])

  // Escape dismisses the top sheet, the same way the backdrop, the swipe and the Android back
  // button already do — `closeTop` is the one place that decides, so a `locked` sheet still
  // refuses. There was no key handler at all before this: on a desktop browser the only way
  // out of a sheet was to find its button.
  useEffect(() => {
    if (!sheets.length) return
    const onKey = e => { if (e.key === 'Escape') useUI.getState().closeTop() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [sheets.length > 0])

  // Lift the sheet above the on-screen keyboard.
  //
  // `#modal-root` is fixed to the LAYOUT viewport, which the keyboard does not shrink — so a
  // sheet anchored to the bottom sat underneath the keys, and opening one to type a plan name
  // looked like nothing had happened at all. `visualViewport` is the only thing that reports
  // where the keyboard actually is, and it works the same in a browser and in the Android
  // WebView, which the viewport meta tag and the manifest's soft-input mode do not.
  useEffect(() => {
    const vv = window.visualViewport
    if (!sheets.length || !vv) return
    const root = document.getElementById('modal-root')
    const apply = () => {
      // What the keyboard covers: the gap between the bottom of the visual viewport and the
      // bottom of the layout viewport. 0 whenever no keyboard is up.
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop)
      if (!root) return
      root.style.setProperty('--kb', kb + 'px')
      root.classList.toggle('kb', kb > 0)
      // The sheet got shorter: keep the field being typed into on screen.
      const f = document.activeElement
      if (kb > 0 && f && f.closest && f.closest('.sheet') && f.scrollIntoView) f.scrollIntoView({ block: 'nearest' })
    }
    apply()
    vv.addEventListener('resize', apply)
    vv.addEventListener('scroll', apply)
    return () => {
      vv.removeEventListener('resize', apply)
      vv.removeEventListener('scroll', apply)
      if (root) { root.style.removeProperty('--kb'); root.classList.remove('kb') }
    }
  }, [sheets.length > 0])

  if (!sheets.length) return null
  return (
    <div id="modal-root" className="open">
      {sheets.map(s => <Sheet key={s.id} sheet={s} />)}
    </div>
  )
}
