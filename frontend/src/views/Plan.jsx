import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { DAYN, uid, exCount, WEEK_ORDER, withoutDayPrefix } from '../lib/format.js'
import { t, exName } from '../lib/i18n.js'
import { dayAssignSheet, loadStarterPlan, planToolsSheet, planPickerSheet, collectionSheet } from '../sheets.jsx'
import { activePlan, groupRoutines } from '../lib/plans.js'
import { exOr } from '../lib/exercises.js'
import Icon from '../components/Icon.jsx'
import { Button, SearchField } from '../components/ui.jsx'
import { glyphOf, DEFAULT_GLYPH } from '../lib/glyphs.js'

export default function Plan() {
  const nav = useNavigate()
  const S = useStore(s => s.S)
  const update = useStore(s => s.update)
  const plan = activePlan(S)
  const planCount = (S.plans || []).length
  const [q, setQ] = useState('')
  const [open, setOpen] = useState({})
  const groups = groupRoutines(S.routines, q, id => exName(exOr(id)))
  // Folders start closed once there is something to fold, so a long library is a short list of
  // collections; a search opens everything it matched.
  const expanded = name => !name || !!q.trim() || (open[name] ?? groups.length === 1)

  const addRoutine = () => {
    const r = { id: uid(), name: t('New routine'), emoji: DEFAULT_GLYPH, ex: [] }
    update(s => { s.routines.push(r) })
    nav('/plan/r/' + r.id)
  }

  return <>
    <div className="hdr">
      <div><h1>{t('Plan')}</h1><div className="sub">{t('Your weekly routine')}</div></div>
      <button className="iconbtn" onClick={planToolsSheet} aria-label={t('Share your plan')} title={t('Share your plan')}><Icon name="upload" /></button>
    </div>
    <div className="cols"><div>
      {/* The active program, and one tap to change it — only once there is more than one plan.
          With a single plan it is just "your week", and the way to a second plan is the small
          link beside the schedule heading (the picker is the only place plans are created). */}
      {planCount > 1 && <div className="item" data-testid="active-plan" onClick={planPickerSheet} style={{ marginBottom: 14 }}>
        <span className="lrow-i"><Icon name="calendar" /></span>
        <div className="grow">
          <div className="tt">{plan ? plan.name : t('Your week')}</div>
          <div className="ss">{t('{0} plans', planCount)}</div>
        </div>
        <span className="tag">{t('Change plan')}</span>
        <Icon name="chevronRight" className="chev" />
      </div>}
      {planCount > 1 ? <h4 className="sec">{t('Week schedule')}</h4> : <div className="row between" style={{ alignItems: 'baseline' }}>
        <h4 className="sec">{t('Week schedule')}</h4>
        <button className="link" data-testid="active-plan" onClick={planPickerSheet}>{t('New plan')}</button>
      </div>}
      <div className="list" style={{ display: 'flex', flexDirection: 'column' }}>
        {WEEK_ORDER.map(d => {
          const r = S.routines.find(x => x.id === S.week[d])
          return <div key={d} className="item" onClick={() => dayAssignSheet(d)}>
            <div className="wkday tt">{t(DAYN[d])}</div>
            <div className="grow wkroutine">{r ? <span className="tag acc" title={r.name}><Icon name={glyphOf(r.emoji)} /><span className="tag-t">{withoutDayPrefix(r.name, t(DAYN[d]))}</span></span> : <span className="tag">{t('Rest')}</span>}</div>
            <Icon name="chevronRight" className="chev" /></div>
        })}
      </div>
    </div><div>
      <div className="row between" style={{ marginTop: 22, marginBottom: 10 }}>
        <h4 className="sec" style={{ margin: 0 }}>{t('Routines')}</h4>
        <Button size="sm" variant="tinted" icon="plus" onClick={addRoutine}>{t('New')}</Button>
      </div>
      {S.routines.length > 5 && <div style={{ marginBottom: 10 }}>
        <SearchField value={q} onChange={e => setQ(e.target.value)} onClear={() => setQ('')} placeholder={t('Search routines')} data-testid="routine-search" />
      </div>}
      {S.routines.length ? <>
        {groups.map(g => <div key={g.name || '~'} style={{ marginBottom: 12 }}>
          {g.name && <div className="item" data-testid="collection" onClick={() => setOpen(o => ({ ...o, [g.name]: !expanded(g.name) }))} style={{ marginBottom: 6 }}>
            <span className="lrow-i"><Icon name="folder" /></span>
            <div className="grow"><div className="tt">{g.name}</div><div className="ss">{t(g.routines.length === 1 ? '{0} routine' : '{0} routines', g.routines.length)}</div></div>
            <button className="iconbtn" aria-label={t('Open collection')} data-testid="collection-open" onClick={ev => { ev.stopPropagation(); collectionSheet(g.name) }}><Icon name="calendar" /></button>
            <Icon name={expanded(g.name) ? 'chevronDown' : 'chevronRight'} className="chev" />
          </div>}
          {expanded(g.name) && <div className="list" style={g.name ? { marginLeft: 12 } : null}>{g.routines.map(r => <div key={r.id} className="item" onClick={() => nav('/plan/r/' + r.id)}>
            <span className="lrow-i"><Icon name={glyphOf(r.emoji)} /></span>
            <div className="grow"><div className="tt">{r.name}</div><div className="ss">{exCount(r.ex.length)}</div></div>
            <Icon name="chevronRight" className="chev" /></div>)}</div>}
        </div>)}
        {!groups.length && <div className="empty">{t('No routines match “{0}”.', q.trim())}</div>}
      </> : <>
        <div className="empty"><div className="ico"><Icon name="clipboard" /></div>{t('No routines yet.')}<br />{t('Create one or load the starter plan.')}</div>
        <Button icon="clipboard" onClick={loadStarterPlan}>{t('Load starter plan (Push / Pull / Legs)')}</Button>
      </>}
    </div></div>
  </>
}
