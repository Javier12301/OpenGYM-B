// Review an import before any of it exists. The draft lives in the UI store (see lib/draft.js);
// every routine opens in the same editor as a saved one, and only "Import" writes — to the
// library, to the active plan's chosen weekdays, or to a new plan. Leaving discards it.
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { commitDraft, pendingCount, editStatus, removedOf, restoreRemoved } from '../lib/draft.js'
import { exOr } from '../lib/exercises.js'
import { exLine } from '../lib/history.js'
import { activePlan } from '../lib/plans.js'
import { t, exName } from '../lib/i18n.js'
import { DAYN, DAYS, exCount, WEEK_ORDER } from '../lib/format.js'
import { glyphOf } from '../lib/glyphs.js'
import Icon from '../components/Icon.jsx'
import { Button, Check, Segmented, Switch, Row, TextField } from '../components/ui.jsx'
import RoutineEditor from '../components/RoutineEditor.jsx'
import DayChips from '../components/DayChips.jsx'

// Where to go once the draft is gone. An edit returns to its routine; the redirect below runs in
// the same render that clears the draft, so it is the one that has to know.
let exitTo = '/plan'

const dayList = days => WEEK_ORDER.filter(d => (days || []).includes(d)).map(d => t(DAYS[d])).join(', ')

export default function ImportReview() {
  const nav = useNavigate()
  const S = useStore(s => s.S)
  const update = useStore(s => s.update)
  const draft = useUI(s => s.draft)
  const { editDraft, setDraft, toast } = useUI.getState()
  const [dest, setDest] = useState('library')
  const [planName, setPlanName] = useState('')
  const [activate, setActivate] = useState(true)
  useEffect(() => { if (!draft) { nav(exitTo, { replace: true }); exitTo = '/plan' } }, [!!draft])
  if (!draft) return null
  if (draft.kind === 'edit') return <EditReview draft={draft} />

  const plan = activePlan(S)
  const included = draft.routines.filter(r => r.include !== false)
  const open = pendingCount(draft)
  const exTotal = included.reduce((n, r) => n + r.ex.filter(e => e.id || e.pending?.create).length, 0)
  const scheduling = dest !== 'library'

  const cancel = () => { setDraft(null); nav('/plan') }
  const confirm = () => {
    update(s => { commitDraft(s, draft, { kind: dest, planName: planName.trim() || draft.name, activate }) })
    setDraft(null)
    nav('/plan')
    toast(t('{0} routines imported', included.length))
  }
  // A weekday belongs to one routine: picking it for this one takes it off any other.
  const toggleDay = (key, d) => editDraft(dr => dr.routines.forEach(r => {
    const has = (r.days || []).includes(d)
    if (r.key === key) r.days = has ? r.days.filter(x => x !== d) : [...(r.days || []), d]
    else if (has) r.days = r.days.filter(x => x !== d)
  }))
  // What the active plan has on a weekday this import would take over.
  const replaced = r => (r.days || [])
    .filter(d => plan?.week?.[d])
    .map(d => ({ d, name: S.routines.find(x => x.id === plan.week[d])?.name }))
    .filter(x => x.name)

  return <div className="narrow">
    <div className="hdr">
      <div><h1 style={{ fontSize: 24 }}>{t('Review before importing')}</h1>{draft.name && <div className="sub">{draft.name}</div>}</div>
      <button className="iconbtn" onClick={cancel} aria-label={t('Cancel')}><Icon name="xmark" /></button>
    </div>

    <div className="muted small" style={{ marginBottom: 12 }}>
      {t(included.length === 1 ? '{0} routine' : '{0} routines', included.length)} · {exCount(exTotal)}
    </div>
    {open > 0 && <div className="small" data-testid="draft-open-count" style={{ color: 'var(--orange)', marginBottom: 12, lineHeight: 1.4 }}>
      {t(open === 1 ? '{0} name was not recognised — open its routine to decide. Anything left undecided is not imported.'
        : '{0} names were not recognised — open their routines to decide. Anything left undecided is not imported.', open)}
    </div>}
    {draft.dropped > 0 && <div className="small" style={{ color: 'var(--yellow)', marginBottom: 12, lineHeight: 1.4 }}>
      {t(draft.dropped === 1
        ? '{0} exercise in the file isn’t in your library and was left out.'
        : '{0} exercises in the file aren’t in your library and were left out.', draft.dropped)}
    </div>}

    <h4 className="sec">{t('Routines')}</h4>
    <div className="list" style={{ marginBottom: 16 }}>
      {draft.routines.map(r => {
        const on = r.include !== false
        const todo = pendingCount({ routines: [{ ...r, include: true }] })
        return <div key={r.key} className="item" data-testid="draft-routine" style={on ? null : { opacity: .55 }}
          onClick={() => nav('/import/r/' + r.key)}>
          <span onClick={ev => ev.stopPropagation()}>
            <Check checked={on} onChange={v => editDraft(d => { d.routines.find(x => x.key === r.key).include = v })} />
          </span>
          <span className="lrow-i"><Icon name={glyphOf(r.emoji)} /></span>
          <div className="grow">
            <div className="tt">{r.name}</div>
            <div className="ss">{exCount(r.ex.length)}{r.days?.length ? ' · ' + dayList(r.days) : ''}</div>
            {todo > 0 && <div className="small" style={{ color: 'var(--orange)' }}>{t('{0} to review', todo)}</div>}
          </div>
          <Icon name="chevronRight" className="chev" />
        </div>
      })}
    </div>

    <h4 className="sec">{t('Collection')}</h4>
    <div style={{ marginBottom: 6 }}>
      <TextField data-testid="draft-collection" value={draft.group || ''} placeholder={t('No collection')}
        onChange={e => editDraft(d => { d.group = e.target.value })} />
    </div>
    <div className="dim small" style={{ marginBottom: 16 }}>{t('Keeps these routines together in your library. Leave it empty to file them loose.')}</div>

    <h4 className="sec">{t('Where should they go?')}</h4>
    <div style={{ marginBottom: 10 }}>
      <Segmented value={dest} onChange={setDest} options={[
        { value: 'library', label: t('Just save') },
        { value: 'plan', label: t('Current plan') },
        { value: 'newPlan', label: t('New plan') }
      ]} />
    </div>
    <div className="dim small" style={{ marginBottom: 14, lineHeight: 1.4 }}>
      {dest === 'library' ? t('Added to your routines. No calendar is changed.')
        : dest === 'plan' ? t('Scheduled on the days you pick below in “{0}”. Other days stay as they are.', plan ? plan.name : t('Your week'))
          : t('A new plan with the days you pick below. Your current plan stays as it is.')}
    </div>

    {dest === 'newPlan' && <div className="sect-b" style={{ marginBottom: 14 }}>
      <div style={{ padding: '10px 12px' }}>
        <TextField data-testid="new-plan-name" value={planName} placeholder={draft.name || t('New plan')} onChange={e => setPlanName(e.target.value)} />
      </div>
      <Row icon="calendar" iconTint="var(--blue)" title={t('Make it the active plan')} subtitle={t('You can switch back at any time.')}>
        <Switch checked={activate} onChange={setActivate} />
      </Row>
    </div>}

    {scheduling && included.map(r => {
      const lost = dest === 'plan' ? replaced(r) : []
      return <div key={r.key} className="sect-b" data-testid="draft-days" style={{ marginBottom: 10, padding: 12 }}>
        <div className="tt" style={{ marginBottom: 8 }}>{r.name}</div>
        <DayChips days={r.days} onToggle={d => toggleDay(r.key, d)} />
        {lost.length > 0 && <div className="small" style={{ color: 'var(--yellow)', marginTop: 8, lineHeight: 1.4 }}>
          {lost.map(x => t('Replaces {0} on {1}', x.name, t(DAYN[x.d]))).join(' · ')}
        </div>}
        {!(r.days || []).length && <div className="small dim" style={{ marginTop: 8 }}>{t('Not scheduled — saved to your routines only.')}</div>}
      </div>
    })}

    <div style={{ height: 8 }} />
    <Button variant="primary" icon="download" data-testid="import-confirm" disabled={!included.length} onClick={confirm}>
      {t('Import {0} routines', included.length)}
    </Button>
    <div style={{ height: 8 }} />
    <Button variant="ghost" className="dim" onClick={cancel}>{t('Cancel')}</Button>
    <div style={{ height: 30 }} />
  </div>
}

/** An AI edit of one saved routine: the editor on the draft, what changed, and save/cancel. */
function EditReview({ draft }) {
  const S = useStore(s => s.S)
  const update = useStore(s => s.update)
  const { editDraft, setDraft, toast } = useUI.getState()
  const r = draft.routines[0]
  const leave = () => { exitTo = '/plan/r/' + draft.targetRoutineId; setDraft(null) }
  const cancel = leave
  const save = () => {
    update(s => { commitDraft(s, draft, { kind: 'edit' }) })
    leave()
    toast(t('Routine updated'))
  }
  const added = r.ex.filter(e => editStatus(draft, e) === 'new').length
  const changed = r.ex.filter(e => editStatus(draft, e) === 'changed').length
  const gone = removedOf(draft)
  const open = pendingCount(draft)
  return <div className="narrow">
    <RoutineEditor draft={draft} routine={r} back={cancel} backLabel={t('Cancel')} edit={fn => editDraft(d => fn(d.routines[0]))} />
    <div className="small" data-testid="edit-summary" style={{ margin: '12px 2px', lineHeight: 1.4 }}>
      {added + changed + gone.length
        ? [[added, 'New: {0}'], [changed, 'Changed: {0}'], [gone.length, 'Removed: {0}']].filter(([n]) => n).map(([n, k]) => t(k, n)).join(' · ')
        : t('The AI did not change any exercise.')}
    </div>
    {open > 0 && <div className="small" style={{ color: 'var(--orange)', marginBottom: 12, lineHeight: 1.4 }}>
      {t(open === 1 ? '{0} name was not recognised — decide above. Anything left undecided is not saved.'
        : '{0} names were not recognised — decide above. Anything left undecided is not saved.', open)}
    </div>}
    {gone.length > 0 && <>
      <h4 className="sec">{t('Removed by the AI')}</h4>
      <div className="list" style={{ marginBottom: 12 }}>{gone.map(({ ex, idx }) => <div key={idx} className="item" data-testid="edit-removed">
        <div className="grow">
          <div className="tt capitalize">{exName(exOr(ex.id))}</div>
          <div className="ss">{exLine(ex, S.unit)}</div>
        </div>
        <Button size="sm" data-testid="edit-restore" onClick={() => editDraft(d => restoreRemoved(d, idx))}>{t('Restore')}</Button>
      </div>)}</div>
    </>}
    <Button variant="primary" icon="check" data-testid="edit-save" onClick={save}>{t('Save changes')}</Button>
    <div style={{ height: 8 }} />
    <Button variant="ghost" className="dim" onClick={cancel}>{t('Cancel')}</Button>
    <div style={{ height: 30 }} />
  </div>
}

/** One routine of the draft, in the same editor a saved routine uses. */
export function DraftRoutineEdit() {
  const nav = useNavigate()
  const { key } = useParams()
  const draft = useUI(s => s.draft)
  const r = draft?.routines.find(x => x.key === key)
  useEffect(() => { if (!r) nav('/import', { replace: true }) }, [!!r])
  if (!r) return null
  return <div className="narrow">
    <RoutineEditor draft={draft} routine={r} back={() => nav('/import')} backLabel={t('Review before importing')}
      edit={fn => useUI.getState().editDraft(d => fn(d.routines.find(x => x.key === key)))} />
    <div style={{ height: 10 }} />
    <Button onClick={() => nav('/import')}>{t('Done')}</Button>
    <div style={{ height: 30 }} />
  </div>
}
