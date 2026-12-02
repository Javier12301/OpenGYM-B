import { useEffect } from 'react'
import { useUI } from '../store/useUI.js'
import { t } from '../lib/i18n.js'
import { fmtSec } from '../lib/history.js'
import { Button } from './ui.jsx'


// One bar, two meanings: the rest countdown between sets, and the work countdown during a
// timed set (issue #16). They are mutually exclusive by construction — startWork() stops any
// running rest — so the bar can never have to show both, and a work set gets its own colour
// plus a "Done" that logs the time actually held.
export default function RestTimer() {
  const timer = useUI(s => s.timer)
  const work = useUI(s => s.work)
  const { addRest, stopRest, finishWorkEarly, stopWork } = useUI()
  const on = work || timer
  // The bar is fixed above the tab bar and floats over whatever is beneath it — during a
  // rest that was the next set's row. Extra bottom padding lets the page scroll clear.
  useEffect(() => {
    document.body.classList.toggle('resting', !!on)
    return () => document.body.classList.remove('resting')
  }, [!!on])
  if (!on) return null
  const pct = (on.left / on.total) * 100

  if (work) return (
    <div id="timer" className="working">
      <div className="t">{fmtSec(work.left)}</div>
      <div className="grow">
        {work.label && <div className="lbl">{work.label}</div>}
        <div className="bar"><i style={{ width: pct + '%' }} /></div>
      </div>
      <Button size="sm" onClick={stopWork}>{t('Cancel')}</Button>
      <Button size="sm" variant="primary" icon="check" onClick={finishWorkEarly}>{t('Done')}</Button>
    </div>
  )
  // One row, in number-line order: −15 · clock · +15, then Skip at the far edge, away from the
  // buttons you tap to change the time. The progress bar sits under the clock, so the row
  // stays short enough not to cover the set you are about to do.
  return (
    <div id="timer" className="rest">
      <button className="tadj" aria-label={t('15 s less')} onClick={() => addRest(-15)}>−15</button>
      <div className="mid">
        <div className="t">{fmtSec(timer.left)}</div>
        <div className="bar"><i style={{ width: pct + '%' }} /></div>
      </div>
      <button className="tadj" aria-label={t('15 s more')} onClick={() => addRest(15)}>+15</button>
      <Button size="sm" variant="primary" className="skip" onClick={stopRest}>{t('Skip')}</Button>
    </div>
  )
}
