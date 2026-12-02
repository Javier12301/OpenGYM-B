// The routine editor body, shared by the saved-routine screen and the import review. It edits
// through `edit(fn)`, where `fn` mutates the routine it is given — the caller decides whether
// that routine lives in the store or in a draft, so there is one editor rather than two that
// drift apart.
//
// A draft can hold entries the real state never does: `pending` (a name that did not resolve)
// and `{ name }` alternatives. They are rendered in place, with the same resolve choices.
import { useStore } from '../store/useStore.js'
import { exOr } from '../lib/exercises.js'
import { t, exName } from '../lib/i18n.js'
import { uid } from '../lib/format.js'
import { supersetUnits, cleanupSg, exLine } from '../lib/history.js'
import { Thumb } from './Media.jsx'
import { glyphPicker, exercisePicker, exConfigSheet, collectionPicker, ResolveRow } from '../sheets.jsx'
import Icon from './Icon.jsx'
import { glyphOf } from '../lib/glyphs.js'
import { editStatus } from '../lib/draft.js'
import { Button, SelectRow, Row } from './ui.jsx'
import { POLICIES_FOR, POLICY_NAME, POLICY_DESC } from '../lib/progression.js'
import BodyMap from './BodyMap.jsx'
import { loadOfRoutine, rankOf, MUSCLE_NAME } from '../lib/muscles.js'

const pendingAlts = e => (e.alternatives || []).filter(a => a && typeof a === 'object' && !a.create).length

export default function RoutineEditor({ routine: r, edit, back, backLabel, draft }) {
  const S = useStore(s => s.S)
  // A plan file brings its own custom exercises, which only exist in the draft until it is
  // committed. They are looked up there first — read-only, never registered as the user's.
  const lookup = id => {
    const c = draft && (draft.customEx || []).find(x => x.id === id)
    return c ? { ...c, tg: c.tg || '', eq: c.eq || '' } : exOr(id)
  }
  const exEdit = fn => edit(x => fn(x.ex))
  const move = (i, dir) => exEdit(ex => { const j = i + dir; if (j < 0 || j >= ex.length) return;[ex[i], ex[j]] = [ex[j], ex[i]]; cleanupSg(ex) })
  const toggleLink = i => exEdit(ex => {
    if (i < 1) return
    const cur = ex[i], prev = ex[i - 1]
    if (cur.sg && prev.sg && cur.sg === prev.sg) delete cur.sg
    else { const gid = prev.sg || ('sg' + uid()); prev.sg = gid; cur.sg = gid }
    cleanupSg(ex)
  })
  const remove = i => exEdit(x => { x.splice(i, 1); cleanupSg(x) })

  const units = supersetUnits(r.ex)
  const unitFirst = new Set(units.filter(u => u.length > 1).map(u => u[0]))
  const inSS = new Set(units.filter(u => u.length > 1).flat())

  return <>
    <div className="hdr">
      <button className="iconbtn" onClick={back} aria-label={backLabel}><Icon name="chevronLeft" /></button>
      <div style={{ flex: 1, margin: '0 12px' }}>
        <input className="input" defaultValue={r.name} style={{ fontWeight: 600, fontSize: 20, letterSpacing: '-.021em' }}
          onChange={e => edit(x => { x.name = e.target.value.trim() || t('Routine') })} />
      </div>
      <button className="iconbtn" aria-label={t('Pick an icon')} onClick={() => glyphPicker(r.emoji, g => edit(x => { x.emoji = g }))}><Icon name={glyphOf(r.emoji)} /></button>
    </div>

    <div className="sect-b" style={{ marginBottom: 16 }}>
      <SelectRow icon="chartLine" title={t('Progression')} sheetTitle={t('Progression')}
        value={r.prog || 'linear'} onChange={v => edit(x => { x.prog = v })}
        options={POLICIES_FOR.reps.map(p => ({ value: p, label: t(POLICY_NAME[p]), subtitle: t(POLICY_DESC[p]) }))} />
    </div>
    <div className="small dim" style={{ margin: '-10px 2px 16px' }}>
      {t('Applies to every exercise in this routine that does not set its own rule.')}
    </div>
    {/* In an import the collection is set once for the whole file, on the review screen. */}
    {!draft && <div className="sect-b" style={{ marginBottom: 16 }}>
      <Row icon="folder" title={t('Collection')} value={r.group || t('None')} accessory="chevron"
        onClick={() => collectionPicker(r.group, g => edit(x => { if (g) x.group = g; else delete x.group }))} />
    </div>}

    {r.ex.length ? <div className="list">{r.ex.map((e, i) => {
      const linkedPrev = i > 0 && e.sg && r.ex[i - 1].sg === e.sg
      const reorder = <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 'none', alignItems: 'center' }}>
        {i > 0 && <button className={'iconbtn' + (linkedPrev ? ' on-ss' : '')} title={t('Superset with exercise above')} style={{ width: 32, height: 28, borderRadius: 8, fontSize: 15 }} onClick={ev => { ev.stopPropagation(); toggleLink(i) }}><Icon name="link" /></button>}
        <div style={{ display: 'flex', gap: 2 }}>
          <button className="iconbtn" aria-label={t('Move up')} style={{ width: 28, height: 24, borderRadius: 7, fontSize: 12 }} onClick={ev => { ev.stopPropagation(); move(i, -1) }}><Icon name="chevronUp" /></button>
          <button className="iconbtn" aria-label={t('Move down')} style={{ width: 28, height: 24, borderRadius: 7, fontSize: 12 }} onClick={ev => { ev.stopPropagation(); move(i, 1) }}><Icon name="chevronDown" /></button>
        </div>
      </div>
      if (e.pending) return <div key={i}>
        {unitFirst.has(i) && <div className="ss-label"><Icon name="link" />{t('Superset')}</div>}
        <div className={'item' + (inSS.has(i) ? ' in-ss' : '')} data-testid="draft-pending" style={{ alignItems: 'flex-start' }}>
          <span className="lrow-i" style={{ color: 'var(--orange)' }}><Icon name="search" /></span>
          <div className="grow">
            <div className="tt capitalize">{e.pending.name}</div>
            <div className="ss">{exLine(e, S.unit)}</div>
            <ResolveRow created={!!e.pending.create}
              onPick={ex => exEdit(x => { delete x[i].pending; x[i].id = ex.id })}
              onCreate={v => exEdit(x => { x[i].pending.create = v || undefined })}
              onIgnore={() => remove(i)} />
            {/* Its alternatives are decided here too: the config sheet only opens once the
                exercise itself is known. */}
            {(e.alternatives || []).map((a, k) => typeof a === 'string'
              ? <div key={k} className="small dim" style={{ marginTop: 8 }}>{t('Alternative')}: <span className="capitalize">{lookup(a).n}</span></div>
              : <div key={k} data-testid="draft-pending-alt" style={{ marginTop: 10 }}>
                <div className="small"><span className="dim">{t('Alternative')}:</span> <span className="capitalize">{a.name}</span></div>
                <ResolveRow created={!!a.create}
                  onPick={ex => exEdit(x => { x[i].alternatives[k] = ex.id })}
                  onCreate={v => exEdit(x => { x[i].alternatives[k] = { ...a, create: v || undefined } })}
                  onIgnore={() => exEdit(x => { x[i].alternatives.splice(k, 1) })} />
              </div>)}
          </div>
          {reorder}
        </div>
      </div>
      // An unresolvable id is shown rather than skipped — hiding it left an entry you
      // could neither see nor delete, but that still turned up in the workout.
      const ex = lookup(e.id)
      const altsToReview = pendingAlts(e)
      const status = editStatus(draft, e)
      return <div key={i}>
        {unitFirst.has(i) && <div className="ss-label"><Icon name="link" />{t('Superset')}</div>}
        <div className={'item' + (inSS.has(i) ? ' in-ss' : '')} onClick={() => {
          // The config sheet returns only the config; identity fields stay (`was` pairs an AI
          // edit with the original, `key` ties the entry to its slot).
          exConfigSheet(ex, e, cfg => exEdit(x => {
            const { id, sg, was, key } = x[i]
            x[i] = { id, ...(sg ? { sg } : {}), ...(was != null ? { was } : {}), ...(key ? { key } : {}), ...cfg }
          }), () => remove(i), r)
        }}>
          <Thumb ex={ex} />
          <div className="grow">
            <div className="tt capitalize">{exName(ex)}{status && <span className={'tag' + (status === 'new' ? ' acc' : '')} data-testid={'edit-' + status} style={{ marginLeft: 6 }}>{t(status === 'new' ? 'Added' : 'Changed')}</span>}</div>
            <div className="ss">{exLine(e, S.unit)}</div>
            {altsToReview > 0 && <div className="small" style={{ color: 'var(--orange)' }}>{t(altsToReview === 1 ? '{0} alternative to review' : '{0} alternatives to review', altsToReview)}</div>}
          </div>
          {reorder}
        </div>
      </div>
    })}</div> : <div className="empty"><div className="ico"><Icon name="dumbbell" /></div>{t('No exercises yet — add your first one.')}</div>}

    {/* Coverage of the routine as planned, so a gap shows up while you're building it
        rather than after a month of training around it. */}
    {r.ex.some(e => e.id) && (() => {
      const load = loadOfRoutine({ ex: r.ex.filter(e => e.id) })
      const { worked } = rankOf(load)
      return <div className="card" style={{ marginTop: 12 }}>
        <h2>{t('What this session hits')}</h2>
        <BodyMap load={load} body={S.body} />
        <div className="mchips">
          {worked.slice(0, 6).map(m => <span key={m} className="mchip">{t(MUSCLE_NAME[m])}</span>)}
        </div>
      </div>
    })()}

    <div className="small dim row" style={{ margin: '10px 2px', gap: 5 }}><Icon name="link" style={{ fontSize: 13 }} />{t('Tap the link button on an exercise to superset it with the one above — you’ll do them back-to-back.')}</div>
    <Button variant="primary" onClick={() => exercisePicker(ex => exConfigSheet(ex, null, cfg => exEdit(x => { x.push({ id: ex.id, ...cfg }) }), null, r))} icon="plus">{t('Add exercise')}</Button>
  </>
}
