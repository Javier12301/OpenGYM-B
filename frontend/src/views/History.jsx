import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { t } from '../lib/i18n.js'
import { fmtMonth } from '../lib/format.js'
import { WorkoutRow, workoutDetailSheet } from '../sheets.jsx'
import Icon from '../components/Icon.jsx'

/** Newest first, split into one group per calendar month. `w.d` is always YYYY-MM-DD, so the
 *  month key is a plain slice and sorts correctly as a string — same trick Calendar and Stats
 *  already use. A year of training reads as an undifferentiated wall without these breaks. */
function byMonth(workouts) {
  const groups = new Map()
  for (const w of [...workouts].reverse()) {
    const ym = w.d.slice(0, 7)
    if (!groups.has(ym)) groups.set(ym, [])
    groups.get(ym).push(w)
  }
  return [...groups]
}

export default function History() {
  const nav = useNavigate()
  const S = useStore(s => s.S)
  return <>
    <div className="hdr"><button className="iconbtn" onClick={() => nav('/stats')} aria-label={t('Stats')}><Icon name="chevronLeft" /></button>
      <div style={{ flex: 1, marginLeft: 12 }}><h1>{t('History')}</h1><div className="sub">{t('{0} workouts', S.workouts.length)}</div></div></div>
    {S.workouts.length ? byMonth(S.workouts).map(([ym, ws]) => (
      <section className="sect" key={ym}>
        <h2 className="sect-t cap1">{fmtMonth(ym)}</h2>
        <div className="list">{ws.map(w => <WorkoutRow key={w.id} w={w} onClick={() => workoutDetailSheet(w)} />)}</div>
      </section>
    )) : <div className="empty"><div className="ico"><Icon name="history" /></div>{t('No workouts yet.')}</div>}
  </>
}
