import { useEffect, useRef, useState } from 'react'
import { askNotificationPermission } from './lib/restTimer.js'
import { useStore } from './store/useStore.js'
import { useUI } from './store/useUI.js'
import { EXDB, EXIDX, BODYPARTS, isCardio, isBodyweightEq, allExercises, equipmentOf, exOr } from './lib/exercises.js'
import { fmtDate, fmtNum, fmtVol, fmtDur, durPart, todayISO, uid, exCount, DAYN, MONTHS_LONG, ACCENTS } from './lib/format.js'
import { lastEntryFor, bestWeightFor, buildSets, effectiveRoutineId, workoutVolume, setsDone, setsDoneActive, lastBW, supersetUnits, unitOf, regroupEntries, ungroupEntry, saveStructure, setLabel, defaultConfig, cleanupSg, modeOf, hasSetPlan, planRows, effortOf, isBw, isPerSide, sideReps, setTypeOf, setResultOf, countsForPR, prsForEntry } from './lib/history.js'
import { beep, vibrate } from './lib/sound.js'
import { t, instrFor, getLang, INSTR_LANGS, exName } from './lib/i18n.js'
import { nav } from './lib/nav.js'
import { starterRoutines } from './lib/starter.js'
import Media, { Thumb } from './components/Media.jsx'
import Icon from './components/Icon.jsx'
import { Button, Slider, Switch, Segmented, SelectRow, Row, Check, NumberField, Stepper } from './components/ui.jsx'
import { glyphOf, GLYPH_GROUPS, DEFAULT_GLYPH } from './lib/glyphs.js'
import { PLATE_SIZES, sizesFor, loadKindFor, barFor, loadFor, fmtPlate, totalFor, stackStepFor } from './lib/plates.js'
import { isFav, toggleFav, aliasesOf, setAliases, usageOf, rankExercises, GEAR, hasGearProfile, gearOK, toggleGear, suggestAlternatives } from './lib/catalog.js'
import { duplicateOf, duplicates, mergeExercise, undoMerge, sameName } from './lib/exercise-merge.js'
import BodyMap from './components/BodyMap.jsx'
import { loadOfWorkouts } from './lib/muscles.js'
import { parseImport, mergeImport } from './lib/import-csv.js'
import { buildPlanBundle, printPlan } from './lib/plan-share.js'
import { draftFromImport, draftFromEdit, routineToLlm } from './lib/draft.js'
import { llmPrompt } from './lib/llm-prompt.js'
import { periodRange, selectWorkouts, toCSV, toJSON, toMarkdown } from './lib/export-history.js'
import { estimate1RM, best1RM, is1RMRecord, REP_CAP } from './lib/onerm.js'
import { matchesExerciseQuery } from './lib/search.js'
import { weekOf, activePlan, switchPlan, addPlan, removePlan, collectionsOf, scheduleRoutines } from './lib/plans.js'
import DayChips from './components/DayChips.jsx'
import RoutinePickList from './components/RoutinePickList.jsx'
import { nextPrescription, applyPrescription, policyFor, defaultIncrement, POLICIES_FOR, POLICY_NAME, POLICY_DESC, MAX_BW_SETS } from './lib/progression.js'
import { MOBILE, shareExport, copyText } from './lib/mobile.js'

const S = () => useStore.getState().S
const update = (...a) => useStore.getState().update(...a)
const ui = () => useUI.getState()
const toast = m => ui().toast(m)
const snd = () => S().sound

/* ============================ custom confirm dialog ============================ */
function ConfirmDialog({ title, message, confirmText, cancelText, danger, onConfirm, close }) {
  return <div style={{ textAlign: 'center', padding: '4px 0' }}>
    {title && <h3 style={{ marginBottom: 8 }}>{title}</h3>}
    <div className="muted" style={{ marginBottom: 18, lineHeight: 1.5 }}>{message}</div>
    <button className={'btn ' + (danger ? 'danger' : 'primary')} onClick={() => { close(); onConfirm && onConfirm() }}>{confirmText || t('Confirm')}</button>
    <div style={{ height: 8 }} />
    <Button variant="ghost" className="dim" onClick={close}>{cancelText || t('Cancel')}</Button>
  </div>
}
// Themed replacement for window.confirm — callback-based (no blocking).
export function confirmSheet(opts) {
  ui().openSheet(close => <ConfirmDialog {...opts} close={close} />, { kind: 'center' })
}

/* ============================ safe sign-out ============================ */
// Signing out empties this device. Sync first; if anything would stay behind, say so and let the
// person choose. Every path saves an automatic copy before clearing (useStore.signOut).
export function signOutFlow({ exportBackup, done }) {
  const st = () => useStore.getState()
  confirmSheet({
    title: t('Sign out?'),
    message: t('Synced data stays in your account. This device will be emptied.'),
    confirmText: t('Sign out'), danger: true,
    onConfirm: () => checkAndSignOut({ exportBackup, done }),
  })
  async function checkAndSignOut(opts) {
    toast(t('Syncing…'))
    const chk = await st().checkBeforeSignOut()
    if (!chk.pending) { await st().signOut(); opts.done && opts.done(); return }
    ui().openSheet(close => <PendingSignOut reason={chk.reason} close={close} {...opts}
      retry={() => checkAndSignOut(opts)} />, { kind: 'center' })
  }
}
const PENDING_WHY = {
  auth: 'Your session expired, so the latest changes could not be uploaded.',
  offline: 'You are offline, so the latest changes could not be uploaded.',
  paused: 'The server is not responding, so the latest changes could not be uploaded.',
  timeout: 'Syncing is taking too long, so the latest changes may not be uploaded.',
  error: 'Syncing failed, so the latest changes could not be uploaded.',
  edited: 'There are changes that have not been uploaded yet.',
}
function PendingSignOut({ reason, close, retry, exportBackup, done }) {
  const signOut = async () => { close(); await useStore.getState().signOut(); done && done() }
  return <div style={{ textAlign: 'center', padding: '4px 0' }}>
    <h3 style={{ marginBottom: 8 }}>{t('Unsynced changes')}</h3>
    <div className="muted" style={{ marginBottom: 18, lineHeight: 1.5 }}>{t(PENDING_WHY[reason] || PENDING_WHY.error)}</div>
    <Button variant="primary" data-testid="signout-retry" onClick={() => { close(); retry() }}>{t('Try again')}</Button>
    <div style={{ height: 8 }} />
    <Button data-testid="signout-export" onClick={async () => { await exportBackup(); await signOut() }}>{t('Export a copy and sign out')}</Button>
    <div style={{ height: 8 }} />
    <Button variant="ghost" className="dim" data-testid="signout-force" onClick={() => {
      close()
      confirmSheet({ title: t('Discard unsynced changes?'), message: t('They stay only in an automatic copy on this device.'),
        confirmText: t('Sign out anyway'), danger: true, onConfirm: signOut })
    }}>{t('Sign out anyway')}</Button>
    <div style={{ height: 8 }} />
    <Button variant="ghost" className="dim" onClick={close}>{t('Cancel')}</Button>
  </div>
}

/* ============================ starter plan ============================ */
export function loadStarterPlan() {
  const [push, pull, legs] = starterRoutines()
  update(st => {
    st.routines.push(push, pull, legs)
    const wk = weekOf(st); wk[1] = push.id; wk[3] = pull.id; wk[5] = legs.id
  })
  toast(t('Starter plan loaded — Mon Push · Wed Pull · Fri Legs'))
}

/* ============================ weight picker (shared: body weight + goal) ============================ */
// Fixed range, not a moving window — a window that resizes itself mid-drag (the previous
// attempt) makes the thumb's position unpredictable: every time it grows, everything already
// placed on it shifts toward one side. A static range never has that problem, at the cost of
// coarser precision per pixel — the +/- buttons cover exact values.
// The ceiling follows the profile's unit: 300 covers a body weight or a working weight in
// kg, but as pounds it cut off at 136 kg — below plenty of people's body weight, and well
// below an everyday squat.
const W_LO = 1
const wHi = unit => (unit === 'lb' ? 660 : 300)
function WeightInput({ value, setValue, unit }) {
  const W_HI = wHi(unit)
  const clamp = x => Math.max(W_LO, Math.min(W_HI, Math.round((x || 0) * 10) / 10))
  const sv = Math.max(W_LO, Math.min(W_HI, value))
  const onSlide = v => setValue(clamp(v))
  return <>
    <div className="bwstep">
      <button className="bw-pm" onClick={() => onSlide(value - 0.1)} aria-label={t('0.1 less')}><Icon name="minus" /></button>
      <div className="bw-read">{fmtNum(value)}<span className="u"> {unit}</span></div>
      <button className="bw-pm" onClick={() => onSlide(value + 0.1)} aria-label={t('0.1 more')}><Icon name="plus" /></button>
    </div>
    <div className="chips" style={{ justifyContent: 'center', margin: '8px 0' }}>
      <button className="chip" onClick={() => onSlide(value - 1)}>−1</button>
      <button className="chip" onClick={() => onSlide(value - 0.5)}>−0.5</button>
      <button className="chip" onClick={() => onSlide(value + 0.5)}>+0.5</button>
      <button className="chip" onClick={() => onSlide(value + 1)}>+1</button>
    </div>
    <Slider value={sv} min={W_LO} max={W_HI} step={0.5} onChange={onSlide} />
  </>
}

/* ============================ body weight ============================ */
function BwSheet({ required, onDone, close }) {
  const st = useStore(s => s.S)
  const unit = st.unit
  const bw = lastBW(st)
  const [v, setV] = useState(bw ? bw.w : 70)
  const save = () => {
    const n = Math.round((v || 0) * 10) / 10
    if (!n || n <= 0) { toast(t('Enter a valid weight')); return }
    update(s => {
      const iso = todayISO()
      const ex = s.bodyweight.find(b => b.d === iso)
      if (ex) { ex.w = n; ex.t = Date.now() } else s.bodyweight.push({ d: iso, w: n, t: Date.now() })
      s.bodyweight.sort((a, b) => (a.d < b.d ? -1 : 1))
    })
    close()
    if (onDone) onDone(n); else toast(t('Weight saved'))
  }
  const recent = [...st.bodyweight].reverse().slice(0, 3)
  const delEntry = d => update(s => { s.bodyweight = s.bodyweight.filter(b => b.d !== d) })
  return <>
    <h3>{required ? t('Quick check-in') : t('Log body weight')}</h3>
    <div className="muted small">{required ? t('Slide or tap to set your weight — tracked before every workout so your curve stays honest.') : t('Today') + ', ' + fmtDate(todayISO(), true)}</div>
    <WeightInput value={v} setValue={setV} unit={unit} />
    <div style={{ height: 14 }} />
    <Button variant="primary" onClick={save}>{required ? t('Save & start workout') : t('Save')}</Button>
    {required && <>
      <div style={{ height: 8 }} /><Button variant="ghost" className="dim" onClick={() => { close(); onDone && onDone(null) }}>{t('Start without weighing in')}</Button>
      <div style={{ height: 2 }} /><Button variant="ghost" className="dim" icon="reset" onClick={() => { close(); nav('/workout') }}>{t('Choose a different workout')}</Button>
      {/* A weight can be required to *record* one; it can never be required to leave. Cancelling
          logs nothing, starts nothing and leaves `active` exactly as it was. */}
      <div style={{ height: 2 }} /><Button variant="ghost" className="dim" data-testid="cancel-weighin" onClick={close}>{t('Cancel')}</Button>
    </>}
    {!required && recent.length > 0 && <>
      <h4 className="sec">{t('Recent weigh-ins')}</h4>
      <div className="list" style={{ gap: 0 }}>
        {recent.map(b => <div key={b.d} className="row between" style={{ padding: '9px 2px', borderBottom: '1px solid var(--sep)' }}>
          <span className="small muted">{fmtDate(b.d, true)}</span>
          <span className="row" style={{ gap: 12 }}><b>{fmtNum(b.w)} {unit}</b>
            <button className="iconbtn" style={{ width: 32, height: 30, borderRadius: 8, fontSize: 15, color: 'var(--red)' }} onClick={() => delEntry(b.d)} aria-label={t('Delete')}><Icon name="trash" /></button></span>
        </div>)}
      </div>
    </>}
  </>
}
export function bwSheet(opts = {}) {
  // Deliberately not `locked`. It used to be, which is why the pre-workout weigh-in could not
  // be dismissed by the backdrop, a swipe or the back button: the flow demanded a number
  // before it would let go of the screen. Backing out is now a normal dismissal and simply
  // never calls `onDone`, so no weight is logged and no workout starts.
  const h = ui().openSheet(close => <BwSheet {...opts} close={close} />)
  return h
}

/* ============================ import from another app ============================ */
// Shows what a parsed export would actually do before anything is written. An import is
// the one action where "just try it" is expensive — it's someone's entire training
// history — so the numbers, the unit conversion and the exercises we couldn't recognise
// are all on screen before the confirm button.
function ImportSummary({ parsed, close }) {
  const st = useStore(s => s.S)
  const isBW = parsed.kind === 'bodyweight'
  const have = isBW
    ? parsed.bodyweight.filter(b => st.bodyweight.some(x => x.d === b.d)).length
    : parsed.workouts.filter(w => st.workouts.some(x => x.d === w.d)).length
  const fresh = (isBW ? parsed.bodyweight.length : parsed.workouts.length) - have

  const doImport = () => {
    let res
    update(s => { res = mergeImport(s, parsed) })
    close()
    toast(isBW
      ? t('{0} weigh-ins imported', res.added)
      : t('{0} workouts imported', res.added))
  }

  return <>
    <h3>{parsed.source ? t('Import from {0}', parsed.source) : t('Import history')}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>
      {parsed.from === parsed.to ? fmtDate(parsed.from, true) : fmtDate(parsed.from, true) + ' – ' + fmtDate(parsed.to, true)}
    </div>

    <div className="tiles" style={{ textAlign: 'left' }}>
      {isBW ? <>
        <div className="tile"><div className="l">{t('Weigh-ins')}</div><div className="v" style={{ fontSize: '1.1rem' }}>{parsed.bodyweight.length}</div></div>
        <div className="tile"><div className="l">{t('New')}</div><div className="v" style={{ fontSize: '1.1rem' }}>{fresh}</div></div>
      </> : <>
        <div className="tile"><div className="l">{t('Workouts')}</div><div className="v" style={{ fontSize: '1.1rem' }}>{parsed.workouts.length}</div></div>
        <div className="tile"><div className="l">{t('Sets')}</div><div className="v" style={{ fontSize: '1.1rem' }}>{parsed.sets}</div></div>
        <div className="tile"><div className="l">{t('Exercises matched')}</div><div className="v" style={{ fontSize: '1.1rem' }}>{parsed.matched}</div></div>
        <div className="tile"><div className="l">{t('Added as your own')}</div><div className="v" style={{ fontSize: '1.1rem' }}>{parsed.created}</div></div>
      </>}
    </div>

    {parsed.mixedUnits ? <div className="small" style={{ color: 'var(--yellow)', marginBottom: 10 }}>
      {t('The file mixes kg and lb — each set is converted to {0}.', st.unit)}
    </div> : parsed.converted ? <div className="small" style={{ color: 'var(--yellow)', marginBottom: 10 }}>
      {t('The file is in {0} and your profile is in {1} — weights will be converted.', parsed.fileUnit, st.unit)}
    </div> : null}
    {!isBW && !parsed.fileUnit && !parsed.mixedUnits && <div className="small dim" style={{ marginBottom: 10 }}>
      {t('The file does not say which unit it uses — numbers are imported as they are.')}
    </div>}
    {have > 0 && <div className="small dim" style={{ marginBottom: 10 }}>
      {t('{0} days already have data here and will be left alone.', have)}
    </div>}
    {/* The file rated its sets. Say so: the column is off by default, so the ratings would
        otherwise arrive invisibly and look like they had been dropped. */}
    {!isBW && (parsed.rirSets + parsed.rpeSets) > 0 && <div className="small dim" style={{ marginBottom: 10 }}>
      {t(effortOf(st) === 'none'
        ? '{0} sets bring an {1} with them — switch on Effort per set in Settings to see it.'
        : '{0} sets bring an {1} with them.',
      parsed.rirSets || parsed.rpeSets, parsed.rirSets ? 'RIR' : 'RPE')}
    </div>}
    {!isBW && parsed.unmatchedNames.length > 0 && <>
      <h4 className="sec">{t('Not in the library — added as your own exercises')}</h4>
      <div className="mchips" style={{ marginBottom: 12 }}>
        {parsed.unmatchedNames.slice(0, 12).map(n => <span key={n} className="mchip capitalize">{n}</span>)}
        {parsed.unmatchedNames.length > 12 && <span className="mchip">+{parsed.unmatchedNames.length - 12}</span>}
      </div>
    </>}

    <Button variant="primary" onClick={doImport} disabled={!fresh}>
      {fresh ? t('Import') : t('Nothing new to import')}
    </Button>
    <div style={{ height: 8 }} />
    <Button variant="ghost" className="dim" onClick={close}>{t('Cancel')}</Button>
  </>
}

/** Read a CSV/XML export, then show what it would do. */
export function importFromApp(file, onDone) {
  const rd = new FileReader()
  rd.onload = () => {
    let parsed
    try { parsed = parseImport(String(rd.result), { unit: S().unit }) }
    catch (e) { toast(t('Could not read that file')); return }
    if (parsed.error === 'empty') { toast(t('That file is empty')); return }
    if (parsed.error) { toast(t("That file's columns aren't recognised — see the docs for supported apps.")); return }
    if (parsed.kind === 'bodyweight' ? !parsed.bodyweight.length : !parsed.workouts.length) {
      // Every row skipped for an unreadable date is a locale we don't know yet, not an empty
      // export — saying so is the difference between a five-minute fix and a lost afternoon.
      toast(parsed.badDates ? t("Couldn't read the dates in that file — check the date format.")
        : t('Nothing to import from that file')); return
    }
    ui().openSheet(close => <ImportSummary parsed={parsed} close={close} />)
    onDone && onDone()
  }
  rd.onerror = () => toast(t('Could not read that file'))
  rd.readAsText(file)
}

/* ============================ target weight ============================ */
export function bwDeltaColor(delta, currentW) {
  if (!delta) return 'var(--label-2)'
  if (!S().targetW) return 'var(--label)'
  const up = S().targetW > currentW
  return (delta > 0) === up ? 'var(--acc)' : 'var(--red)'
}
function GoalSheet({ close }) {
  const st = S()
  const bw = lastBW(st)
  const [v, setV] = useState(st.targetW || (bw ? bw.w : 70))
  return <>
    <h3>{t('Target weight')}</h3>
    <div className="muted small">{t('Your goal is drawn as a line through the weight charts, and gains/losses are colored by whether they move toward it.')}</div>
    <WeightInput value={v} setValue={setV} unit={st.unit} />
    <div style={{ height: 14 }} />
    <Button variant="primary" onClick={() => {
      const n = Math.round((v || 0) * 10) / 10
      if (!n || n <= 0) { toast(t('Enter a valid weight')); return }
      update(s => { s.targetW = n }); close()
      const b = lastBW(S()); toast(t('Goal set: {0}', fmtNum(n) + ' ' + st.unit) + (b ? ' (' + t('{0} to go', fmtNum(Math.abs(n - b.w))) + ')' : ''))
    }}>{t('Save goal')}</Button>
    {st.targetW && <><div style={{ height: 8 }} /><Button variant="danger" onClick={() => { update(s => { s.targetW = null }); close(); toast(t('Goal removed')) }}>{t('Remove goal')}</Button></>}
  </>
}
export const goalSheet = () => ui().openSheet(close => <GoalSheet close={close} />)

/* ============================ exercise detail ============================ */
// Estimated 1RM for one exercise (issue #18): what the log already implies, plus a calculator
// for a set you have not done — so the number is reachable before there is any history.
function OneRM({ ex }) {
  const st = useStore(s => s.S)
  const best = best1RM(st, ex.id)
  const [w, setW] = useState(best ? best.w : (st.exWeights[ex.id] || {}).w || 20)
  const [r, setR] = useState(best ? best.r : 5)
  const est = estimate1RM(w, r)
  return <>
    <h4 className="sec">{t('Estimated 1RM')}</h4>
    {best && <div className="small" style={{ marginBottom: 8 }}>
      {t('From your log:')} <b className="accent">{fmtNum(best.est)} {st.unit}</b>
      <span className="dim"> · {t('{0} × {1} on {2}', fmtNum(best.w) + ' ' + st.unit, best.r, fmtDate(best.d, true))}</span>
    </div>}
    <div className="row cfgrow" style={{ marginBottom: 10 }}>
      <Stepper label={t('Weight ({0})', st.unit)} value={w} step={2.5} onChange={setW} />
      <Stepper label={t('Reps')} value={r} step={1} decimal={false} onChange={setR} />
    </div>
    <div className="row between" style={{ marginBottom: 4 }}>
      <span className="muted small">{t('Estimate')}</span>
      <b className="accent" style={{ fontSize: 20 }}>{est === null ? '—' : fmtNum(est) + ' ' + st.unit}</b>
    </div>
    <div className="small dim">{est === null
      ? t('Enter a weight and 1–{0} reps — beyond that an estimate is guesswork.', REP_CAP)
      : t('Epley formula — a calculation from one set, not a tested max.')}</div>
  </>
}

function ExerciseDetail({ ex, close }) {
  const st = useStore(s => s.S)
  const last = lastEntryFor(st, ex.id)
  const best = bestWeightFor(st, ex.id)
  const fav = isFav(st, ex.id)
  const aliases = aliasesOf(st, ex.id)
  return <>
    <div className="row between" style={{ alignItems: 'flex-start', gap: 8 }}>
      <h3 className="capitalize" style={{ flex: 1 }}>{exName(ex)}</h3>
      <button className={'iconbtn' + (fav ? ' on' : '')} data-testid="fav-toggle" aria-pressed={fav}
        aria-label={fav ? t('Remove from favourites') : t('Add to favourites')}
        onClick={() => update(s => { toggleFav(s, ex.id) })}><Icon name={fav ? 'starFill' : 'star'} /></button>
    </div>
    <Media ex={ex} />
    <div className="row" style={{ gap: 6, flexWrap: 'wrap', margin: '10px 0' }}>
      <span className="tag acc">{t(ex.bp)}</span>
      {ex.tg && <span className="tag"><Icon name="target" />{t(ex.tg)}</span>}
      <span className="tag"><Icon name="dumbbell" />{t(ex.eq)}</span>
      {(ex.sm || []).slice(0, 3).map((s, i) => <span key={i} className="tag">{t(s)}</span>)}
    </div>
    {ex.custom && !ex.merged && (dup => dup && <div className="dupline" data-testid="dup-line">
      <span>{t('Looks like {0}', exName(exOr(dup)))}</span>
      <button className="link" data-testid="dup-merge" onClick={() => mergeFlow(ex, dup, close)}>{t('Merge')}</button>
    </div>)(duplicateOf(st, ex))}
    {/* Your own names for it — the gym's, a coach's — found by search like the real one. */}
    <button className="aliasline" data-testid="alias-edit" onClick={() => aliasSheet(ex)}>
      {aliases.length ? <>{t('Also:')} {aliases.join(', ')}</> : t('Add another name')}
    </button>
    {ex.desc && <div className="exnote">{ex.desc}</div>}
    {best > 0 && <div className="small row" style={{ marginBottom: 6, gap: 5 }}><Icon name="trophy" style={{ fontSize: 14, color: 'var(--yellow)' }} />{t('Best:')} <b className="accent">{fmtNum(best)} {st.unit}</b>{last ? ` · ${t('last')} ${fmtDate(last.d)}: ${last.sets.map(s => setLabel(ex.id, s, last.target)).join(', ')}` : ''}</div>}
    <Button variant="primary" icon="plus" style={{ margin: '10px 0 4px' }} onClick={() => addToRoutineSheet(ex)}>{t('Add to my plan')}</Button>
    {ex.custom && <div className="row" style={{ gap: 8, marginTop: 8 }}>
      <Button icon="pencil" style={{ flex: 1 }} onClick={() => { close(); customExSheet(ex) }}>{t('Edit')}</Button>
      <Button variant="danger" icon="trash" style={{ flex: 1 }} onClick={() => deleteCustomEx(ex, close)}>{t('Delete')}</Button>
    </div>}
    {!isCardio(ex) && <OneRM ex={ex} />}
    {instrFor(ex).length > 0 &&<><h4 className="sec">{t('How to')}{!INSTR_LANGS.includes(getLang()) && <span className="dim" style={{ textTransform: 'none', letterSpacing: 0 }}> · {t('instructions in English')}</span>}</h4><ol className="steps-list">{instrFor(ex).map((s, i) => <li key={i}>{s}</li>)}</ol></>}
  </>
}
function AliasForm({ ex, close }) {
  const st = useStore(s => s.S)
  const [v, setV] = useState(() => aliasesOf(st, ex.id).join(', '))
  const save = () => { update(s => { setAliases(s, ex.id, v) }); close() }
  return <>
    <h3>{t('Other names')}</h3>
    <div className="muted small" style={{ marginBottom: 10 }}>{exName(ex)}</div>
    <input className="input" data-testid="alias-input" placeholder={t('e.g. jalón, polea al pecho')} value={v}
      onChange={e => setV(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') save() }} />
    <div style={{ height: 12 }} />
    <Button variant="primary" data-testid="alias-save" onClick={save}>{t('Save')}</Button>
  </>
}
const aliasSheet = ex => ui().openSheet(close => <AliasForm ex={ex} close={close} />)
// Merge a custom exercise into the one it duplicates (lib/exercise-merge.js). Nothing is deleted,
// and the toast's Undo takes back exactly what moved, keeping whatever arrived in between.
export function mergeFlow(ex, into, after) {
  if (S().active?.entries.some(e => e.id === ex.id)) { toast(t('Finish your current workout first')); return }
  const target = exOr(into)
  confirmSheet({
    title: t('Merge into “{0}”?', exName(target)),
    message: sameName(ex.n, into) ? t('Its workouts and routines move to “{0}”.', exName(target))
      : t('Its workouts and routines move to “{0}”, and “{1}” stays as another name for it.', exName(target), ex.n),
    confirmText: t('Merge'),
    onConfirm: () => {
      let rec = false
      update(s => { rec = mergeExercise(s, ex.id, into) })
      if (!rec) return
      after && after()
      ui().toast(t('Merged into {0}', exName(target)), { label: t('Undo'), onClick: () => update(s => { undoMerge(s, rec) }) })
    }
  })
}
function Duplicates({ close }) {
  const st = useStore(s => s.S)
  const list = duplicates(st)
  useEffect(() => { if (!list.length) close() }, [list.length])
  return <>
    <h3>{t('Possible duplicates')}</h3>
    <div className="list">
      {list.map(d => { const ex = exOr(d.id), into = exOr(d.into); return <div key={d.id} className="item" data-testid="dup-item">
        <div className="grow"><div className="tt">{exName(ex)}</div><div className="ss capitalize">→ {exName(into)}</div></div>
        <Button size="sm" variant="tinted" onClick={() => mergeFlow(ex, d.into)}>{t('Merge')}</Button>
      </div> })}
    </div>
  </>
}
export const duplicatesSheet = () => ui().openSheet(close => <Duplicates close={close} />)
export const exerciseDetailSheet = ex => ui().openSheet(close => <ExerciseDetail ex={ex} close={close} />)

/* ============================ add to routine ============================ */
function AddToRoutine({ ex, close }) {
  const st = useStore(s => s.S)
  const pick = rid => {
    close()
    const isNew = rid === '_new'
    exConfigSheet(ex, null, cfg => {
      update(s => {
        let r = isNew ? { id: uid(), name: t('New routine'), emoji: DEFAULT_GLYPH, ex: [] } : s.routines.find(x => x.id === rid)
        if (isNew) s.routines.push(r)
        if (r) r.ex.push({ id: ex.id, ...cfg })
      })
      const r = isNew ? S().routines[S().routines.length - 1] : st.routines.find(x => x.id === rid)
      toast(t('“{0}” added to {1}', exName(ex), r ? r.name : t('routine')))
      if (isNew && r) nav('/plan/r/' + r.id)
    }, null, isNew ? null : st.routines.find(x => x.id === rid))
  }
  return <>
    <h3 className="capitalize">{t('Add “{0}”', exName(ex))}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>{t('Pick a routine — sets, reps & weight come next.')}</div>
    <div className="list">
      {st.routines.map(r => <div key={r.id} className="item" onClick={() => pick(r.id)}>
        <span className="lrow-i"><Icon name={glyphOf(r.emoji)} /></span>
        <div className="grow"><div className="tt">{r.name}</div><div className="ss">{exCount(r.ex.length)}</div></div>
        {r.ex.some(e => e.id === ex.id) && <span className="tag">{t('already in')}</span>}<Icon name="plus" className="chev" />
      </div>)}
      <div className="item" onClick={() => pick('_new')}><span className="lrow-i" style={{ background: 'var(--surface-3)' }}><Icon name="plus" /></span>
        <div className="grow"><div className="tt">{t('New routine')}</div><div className="ss">{t('Create one and start with this exercise')}</div></div><Icon name="plus" className="chev" /></div>
    </div>
  </>
}
export const addToRoutineSheet = ex => ui().openSheet(close => <AddToRoutine ex={ex} close={close} />)

/* ============================ custom exercises (issue #11) ============================ */
// Name + body part is all it takes — the exercise then behaves like any built-in one
// (planning, logging, PRs, stats), just without an animation.
function CustomExForm({ existing, prefill, onDone, close }) {
  const [n, setN] = useState(existing ? existing.n : (prefill || ''))
  const [bp, setBp] = useState(existing ? existing.bp : '')
  const [desc, setDesc] = useState(existing ? (existing.desc || '') : '')
  const save = () => {
    const name = n.trim()
    if (!name) { toast(t('Give it a name')); return }
    if (!bp) { toast(t('Pick a body part')); return }
    const dup = allExercises(S()).find(e => e.n.toLowerCase() === name.toLowerCase() && e.id !== (existing || {}).id)
    if (dup) { toast(t('“{0}” already exists', dup.n)); return }
    const d = desc.trim().slice(0, 1000)
    let id = existing && existing.id
    if (existing) update(s => { const c = (s.customEx || []).find(x => x.id === id); if (c) { c.n = name; c.bp = bp; c.desc = d } })
    else {
      id = 'c' + uid()
      update(s => { (s.customEx = s.customEx || []).push({ id, n: name, bp, desc: d, tg: '', eq: 'custom', custom: true }) })
    }
    close()
    toast(existing ? t('Saved') : t('“{0}” created', name))
    onDone && onDone(EXIDX[id])
  }
  return <>
    <h3>{existing ? t('Edit custom exercise') : t('Create your own exercise')}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>{t('Name it and pick a body part — it behaves like any other exercise, just without an animation.')}</div>
    <input className="input" placeholder={t('Exercise name')} value={n} onChange={e => setN(e.target.value)} />
    <div className="chips" style={{ margin: '12px 0' }}>
      {BODYPARTS.map(b => <button key={b} className={'chip' + (bp === b ? ' on' : '')} onClick={() => setBp(b)}>{t(b)}</button>)}
    </div>
    {bp === 'cardio' && <div className="small dim row" style={{ marginBottom: 10, gap: 5 }}><Icon name="figureRun" style={{ fontSize: 13 }} />{t('Cardio exercises log time + speed instead of weight × reps.')}</div>}
    <textarea className="input" rows={4} maxLength={1000} placeholder={t('Description (optional) — setup, cues, anything you want to remember')}
      value={desc} onChange={e => setDesc(e.target.value)} />
    <div style={{ height: 14 }} />
    <Button variant="primary" onClick={save}>{existing ? t('Save') : t('Create exercise')}</Button>
    {existing && <><div style={{ height: 8 }} /><Button variant="danger" icon="trash" onClick={() => { close(); deleteCustomEx(existing) }}>{t('Delete exercise')}</Button></>}
  </>
}
export const customExSheet = (existing, onDone, prefill) => ui().openSheet(close => <CustomExForm existing={existing} prefill={prefill} onDone={onDone} close={close} />)

export function deleteCustomEx(ex, afterDelete) {
  if (S().active?.entries.some(e => e.id === ex.id)) { toast(t('Finish your current workout first')); return }
  confirmSheet({
    title: t('Delete “{0}”?', exName(ex)),
    message: t('It will be removed from your routines. Already-logged workouts keep their sets.'),
    confirmText: t('Delete'), danger: true,
    onConfirm: () => {
      update(s => {
        s.customEx = (s.customEx || []).filter(x => x.id !== ex.id)
        s.routines.forEach(r => { r.ex = r.ex.filter(e => e.id !== ex.id); cleanupSg(r.ex) })
        // stamp the name into history entries so past workouts stay readable
        s.workouts.forEach(w => w.entries.forEach(e => { if (e.id === ex.id) e.n = ex.n }))
        delete s.exWeights[ex.id]
      })
      toast(t('Exercise deleted'))
      afterDelete && afterDelete()
    }
  })
}

/* ============================ equipment profile ============================ */
function Gear() {
  const st = useStore(s => s.S)
  const on = eq => !hasGearProfile(st) || st.gear.includes(eq)
  return <>
    <h3>{t('Your equipment')}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>{t('Exercises that need something you don’t have are hidden when picking. Body weight is always there.')}</div>
    <div className="row gearchips" style={{ gap: 6, flexWrap: 'wrap' }}>
      {GEAR.map(eq => <button key={eq} className={'chip' + (on(eq) ? ' on' : '')} aria-pressed={on(eq)} data-testid={'gear-' + eq}
        onClick={() => update(s => { toggleGear(s, eq) })}>{t(eq)}</button>)}
    </div>
    {hasGearProfile(st) && <><div style={{ height: 12 }} /><Button onClick={() => update(s => { delete s.gear })}>{t('I have everything')}</Button></>}
  </>
}
export const gearSheet = () => ui().openSheet(() => <Gear />)

/* ============================ exercise picker ============================ */
function ExercisePicker({ onPick, close }) {
  const st = useStore(s => s.S)
  const usage = usageOf(st)
  const [q, setQ] = useState('')
  const [bp, setBp] = useState('')          // '' = all, '★' = yours (favourites + used), else a body part
  const [eq, setEq] = useState('')          // '' = any equipment
  const [shown, setShown] = useState(50)
  const all = allExercises(st)
  const [everything, setEverything] = useState(false)
  const yours = e => isFav(st, e.id) || usage[e.id]
  const inScope = all.filter(e => (bp === '★' ? yours(e) : (!bp || e.bp === bp)))
  // Equipment you do not have is left out unless asked for — searched for anyway, it is counted.
  const ranked = rankExercises(inScope, st, q, usage)
  const base = everything ? ranked : ranked.filter(e => gearOK(st, e))
  const hidden = ranked.length - base.length
  const eqOpts = equipmentOf(base)
  // Drop the equipment filter if the search narrowed it away, so you never hit a dead end.
  const eqOn = eqOpts.includes(eq) ? eq : ''
  const f = eqOn ? base.filter(e => e.eq === eqOn) : base
  const yoursCount = all.filter(yours).length
  return <>
    <h3>{t('Add exercise')}</h3>
    <div className="search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
      <input className="input" data-testid="exercise-search" placeholder={t('Search {0} exercises…', all.length)} value={q} onChange={e => { setQ(e.target.value); setShown(50) }} /></div>
    <div className="chips" style={{ margin: eqOpts.length > 1 ? '10px 0 6px' : '10px 0' }}>
      {yoursCount > 0 && <button className={'chip' + (bp === '★' ? ' on' : '')} data-testid="chip-yours" onClick={() => { setBp('★'); setEq(''); setShown(50) }}><Icon name="starFill" style={{ fontSize: 12, display: 'inline-block', marginRight: 4, verticalAlign: '-1px' }} />{t('Yours')} ({yoursCount})</button>}
      <button className={'chip nocap' + (!bp ? ' on' : '')} onClick={() => { setBp(''); setEq(''); setShown(50) }}>{t('All')}</button>
      {BODYPARTS.map(b => <button key={b} className={'chip' + (bp === b ? ' on' : '')} onClick={() => { setBp(b); setEq(''); setShown(50) }}>{t(b)}</button>)}
    </div>
    {eqOpts.length > 1 && <div className="chips" style={{ marginBottom: 10 }}>
      <button className={'chip nocap' + (!eqOn ? ' on' : '')} onClick={() => { setEq(''); setShown(50) }}>{t('Any equipment')}</button>
      {eqOpts.map(x => <button key={x} className={'chip' + (eqOn === x ? ' on' : '')} onClick={() => { setEq(x); setShown(50) }}>{t(x)}</button>)}
    </div>}
    <div className="list">
      {bp !== '★' && <div className="item" onClick={() => customExSheet(null, ex => onPick(ex), q.trim())}>
        <div className="thumb thumb-x"><Icon name="pencil" /></div>
        <div className="grow"><div className="tt">{t('Create your own exercise')}</div><div className="ss">{t('name + body part, no animation')}</div></div><Icon name="plus" className="chev" />
      </div>}
      {f.slice(0, shown).map(e => <div key={e.id} className="item" data-testid="picker-item" onClick={() => onPick(e)}>
        <Thumb ex={e} /><div className="grow"><div className="tt capitalize">{exName(e)}</div><div className="ss capitalize">{t(e.tg || e.bp)} · {t(e.eq)}</div></div>
        {yours(e) && <span className={'tag' + (isFav(st, e.id) ? ' acc' : '')}><Icon name={isFav(st, e.id) ? 'starFill' : 'history'} /></span>}<Icon name="plus" className="chev" />
      </div>)}
      {f.length === 0 && bp === '★' && <div className="empty">{t('Nothing chosen yet — add exercises and they’ll show up here.')}</div>}
    </div>
    {f.length > shown && <><div style={{ height: 8 }} /><Button onClick={() => setShown(s => s + 50)}>{t('Show more')}</Button></>}
    {hidden > 0 && <button className="gearmore" data-testid="gear-show-all" onClick={() => setEverything(true)}>{t('{0} need equipment you don’t have · Show', hidden)}</button>}
  </>
}
export const exercisePicker = onPick => ui().openSheet(close => <ExercisePicker onPick={onPick} close={close} />)

/* ============================ exercise config ============================ */
// Progression settings for one exercise (issue #17). Shown inside the config sheet because
// "how does this lift go up" belongs next to sets and reps, not in a separate screen. Left
// on "follow the routine" it inherits, so most people never touch it.
function ProgressionFields({ ex, mode, c, setC, routine, unit }) {
  const options = POLICIES_FOR[mode] || ['off']
  if (options.length < 2) return null
  const inherited = policyFor({ id: ex.id }, routine, mode)
  const active = policyFor({ ...c, id: ex.id }, routine, mode)
  const inc = c.inc > 0 ? c.inc : (mode === 'time' ? 5 : defaultIncrement(ex.id, unit))
  return <>
    <h4 className="sec">{t('Progression')}</h4>
    <div className="sect-b" style={{ marginBottom: 8 }}>
      <SelectRow title={t('Rule')} sheetTitle={t('Progression')} value={c.prog || ''} onChange={v => setC(x => ({ ...x, prog: v || undefined }))}
        options={[{ value: '', label: t('Follow the routine ({0})', t(POLICY_NAME[inherited])) },
          ...options.map(p => ({ value: p, label: t(POLICY_NAME[p]) }))]} />
    </div>
    <div className="small dim" style={{ marginBottom: active === 'off' ? 18 : 10 }}>{t(POLICY_DESC[active])}</div>
    {active !== 'off' && <div className="row cfgrow" style={{ marginBottom: 18 }}>
      <Stepper label={mode === 'time' ? t('Step (seconds)') : t('Step ({0})', unit)} value={inc}
        step={mode === 'time' ? 5 : 1.25} decimal={mode !== 'time'} onChange={v => setC(x => ({ ...x, inc: v }))} />
    </div>}
  </>
}

// A rep target typed the way people write it: "8" or "6-8". Committed on blur so a half-typed
// range does not flicker through the row.
function RepsInput({ value, onCommit }) {
  const [v, setV] = useState(null)
  return <input className="input" inputMode="text" aria-label={t('Reps')} value={v ?? value}
    style={{ width: 70, textAlign: 'center', padding: '8px 6px' }}
    onFocus={e => e.target.select()} onChange={e => setV(e.target.value)}
    onBlur={() => { if (v != null) onCommit(v); setV(null) }} />
}
const parseReps = v => {
  const m = String(v).match(/^\s*(\d+)\s*(?:[-–]\s*(\d+))?\s*$/)
  if (!m) return null
  const a = +m[1], b = m[2] ? +m[2] : 0
  return b && b !== a ? { reps: Math.max(a, b), repsMin: Math.min(a, b) } : { reps: a }
}

// Per-set plan: warm-ups, a top set, back-offs. Each row shows what it will actually be — its
// own numbers or the exercise's — and editing a field makes it the row's own (see planRows).
function SetPlanRows({ c, setC, unit }) {
  const rows = c.setPlan || []
  const eff = planRows({ ...c, mode: 'reps' })
  const edit = fn => setC(x => { const r = (x.setPlan || []).map(o => ({ ...o })); fn(r); return { ...x, setPlan: r, sets: r.length } })
  const half = Math.round((c.weight || 0) * 0.5 / 2.5) * 2.5
  return <>
    <div style={{ marginBottom: 8 }}>
      {rows.map((_, i) => {
        const e = eff[i], warm = e.setType === 'warmup'
        return <div key={i} className="setrow" data-testid="setplan-row">
          <span className="n">{i + 1}</span>
          <button className={'chip' + (warm ? ' on' : '')} data-testid="setplan-type" style={{ width: 76, justifyContent: 'center', flex: 'none' }}
            aria-label={warm ? t('Warm-up') : t('Working')}
            onClick={() => edit(r => { if (warm) delete r[i].setType; else r[i].setType = 'warmup' })}>{warm ? 'W' : t('Work')}</button>
          <RepsInput value={e.repsMin ? `${e.repsMin}-${e.reps}` : String(e.reps ?? '')}
            onCommit={v => { const p = parseReps(v); if (p) edit(r => { delete r[i].repsMin; Object.assign(r[i], p) }) }} />
          <span className="dim">×</span>
          <NumberField className="input" aria-label={t('Weight ({0})', unit)} style={{ width: 76, textAlign: 'center', padding: '8px 6px' }}
            value={e.weight} onChange={v => edit(r => { r[i].weight = v })} />
          <span className="small dim">{unit}</span>
          <button className="iconbtn" aria-label={t('Remove')} disabled={rows.length < 2} style={{ color: 'var(--red)', marginLeft: 'auto' }}
            onClick={() => edit(r => { r.splice(i, 1) })}><Icon name="trash" /></button>
        </div>
      })}
    </div>
    <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 18 }}>
      <Button size="sm" icon="flame" data-testid="setplan-add-warmup" onClick={() => edit(r => {
        const at = r.findIndex(x => x.setType !== 'warmup')
        r.splice(at < 0 ? r.length : at, 0, { setType: 'warmup', reps: 10, weight: half })
      })}>{t('Add warm-up')}</Button>
      <Button size="sm" icon="plus" data-testid="setplan-add-set" onClick={() => edit(r => {
        const last = r.filter(x => x.setType !== 'warmup').pop()
        r.push(last ? { ...last } : {})
      })}>{t('Add set')}</Button>
    </div>
  </>
}

function ExConfig({ ex, existing, onSave, onDelete, close, routine }) {
  const st = useStore(s => s.S)
  // By the record, not the id: an exercise from an import under review is not in the index yet.
  const cardio = isCardio(ex)
  const [c, setC] = useState(existing || defaultConfig(ex.id))
  // Cardio keeps its own duration+speed form; the reps/time choice (issue #16) is offered for
  // everything else, which is where the gap was — planks, hangs, wall sits, loaded carries.
  const mode = cardio ? 'cardio' : modeOf({ ...c, id: ex.id })
  // Both default from the dataset and are then whatever the config says — see isBw.
  const bw = !cardio && isBw({ ...c, id: ex.id })
  const perSide = isPerSide(c)
  const perSet = mode === 'reps' && hasSetPlan({ ...c, mode })
  // Turning it on starts from the sets you already have, each inheriting everything; turning it
  // off keeps the working sets and drops the warm-ups, which a flat config cannot express.
  const setPerSet = on => setC(x => {
    if (on) return { ...x, setPlan: Array.from({ length: Math.max(1, x.sets || 3) }, () => ({})) }
    const { setPlan, ...rest } = x
    return { ...rest, sets: Math.max(1, (setPlan || []).filter(r => r.setType !== 'warmup').length || rest.sets || 1) }
  })
  // A range exists only when a bottom is set below the top; `reps` is always the top.
  // In an import draft an alternative can still be a `{ name }` waiting to be resolved; it is
  // kept and shown so the decision is made here rather than lost on save.
  const alts = (c.alternatives || []).filter(a => typeof a === 'string' || (a && a.name))
  const setAlt = (i, v) => setC(x => ({ ...x, alternatives: alts.flatMap((a, j) => j !== i ? [a] : v == null ? [] : [v]) }))
  const ranged = c.repsMin > 0 && c.repsMin < (c.reps || 0)
  const repsFrom = c.repsMin || Math.max(1, (c.reps || 10) - 2)
  // Keep whatever the other mode already had (sets, weight) and fill only what is missing.
  // Leaving reps leaves the per-set plan behind the same way switching it off does.
  const setMode = m => setC(x => {
    const y = m !== 'reps' && x.setPlan ? { ...x, setPlan: undefined, sets: Math.max(1, x.setPlan.filter(r => r.setType !== 'warmup').length || x.sets || 1) } : x
    return { ...defaultConfig(ex.id, m), ...y, mode: m }
  })
  const save = () => {
    close()
    const sets = Math.max(1, Math.round(c.sets) || (cardio ? 1 : 3))
    // Only carry progression settings that differ from the inherited default, so a plan file
    // stays readable and "follow the routine" keeps meaning exactly that.
    const prog = {}
    if (c.prog) prog.prog = c.prog
    if (c.inc > 0) prog.inc = c.inc
    // Written only when it differs from what the dataset already says, so a barbell config
    // stays exactly the shape it was before these flags existed.
    // `bodyweight` is true of a hold as much as of a set of reps; `side` is not — it counts
    // reps, and a timed hold has none. Switching an exercise to Time therefore drops it
    // rather than carrying a flag nothing downstream can read.
    const flags = {}
    if (bw !== isBodyweightEq(ex.id)) flags.bodyweight = bw
    // Written only when there is one, so a plan file gains nothing it does not need.
    if (alts.length) flags.alternatives = alts
    if (cardio) onSave({ sets, min: Math.max(1, Math.round(c.min) || 20), speed: Math.max(0, c.speed || 8) })
    else if (mode === 'time') onSave({ sets, mode: 'time', sec: Math.max(1, Math.round(c.sec) || 45), weight: Math.max(0, c.weight || 0), ...flags, ...prog })
    else {
      // A unilateral target is stored even: the split has to divide, and a typed 15 would
      // otherwise plan seven reps on one side and eight on the other, every session.
      const typed = Math.max(1, Math.round(c.reps) || 10)
      const reps = perSide ? Math.ceil(typed / 2) * 2 : typed
      const out = { sets, mode: 'reps', reps, weight: Math.max(0, c.weight || 0), ...flags, ...(perSide ? { side: true } : {}), ...prog }
      if (perSet) {
        out.setPlan = c.setPlan.map(r => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined && v !== null)))
        out.sets = out.setPlan.length
      }
      // Stored only when it is actually a range: a bottom equal to the top is a single target,
      // and writing it would put a field into every plan file that says nothing.
      if (c.repsMin > 0) {
        const lo = Math.min(reps, Math.max(1, Math.round(c.repsMin)))
        if (lo < reps) out.repsMin = perSide ? Math.ceil(lo / 2) * 2 : lo
      }
      // A ceiling below the working reps would tell you to add a set on day one.
      if (bw && !(out.weight > 0) && c.repsMax > 0) out.repsMax = Math.max(reps, Math.round(c.repsMax))
      onSave(out)
    }
  }
  return <>
    <h3 className="capitalize">{exName(ex)}</h3>
    <Media ex={ex} />
    <div className="row" style={{ gap: 6, flexWrap: 'wrap', margin: '10px 0 14px' }}>
      {cardio && <span className="tag acc"><Icon name="figureRun" />{t('Cardio')}</span>}
      <span className="tag">{t(ex.tg || ex.bp)}</span><span className="tag">{t(ex.eq)}</span>
    </div>
    {ex.desc && <div className="exnote">{ex.desc}</div>}
    {!cardio && <div style={{ marginBottom: 14 }}>
      <Segmented className="seg-range" value={mode} onChange={setMode}
        options={[{ value: 'reps', label: t('Reps') }, { value: 'time', label: t('Time') }]} />
    </div>}
    <div className="row cfgrow" style={{ marginBottom: mode === 'time' ? 8 : 18 }}>
      {cardio ? <>
        <Stepper label={t('Intervals')} value={c.sets} step={1} decimal={false} onChange={v => setC(x => ({ ...x, sets: v }))} />
        <Stepper label={t('Minutes')} value={c.min} step={1} decimal={false} onChange={v => setC(x => ({ ...x, min: v }))} />
        <Stepper label={t('Speed (km/h)')} value={c.speed} step={0.5} onChange={v => setC(x => ({ ...x, speed: v }))} />
      </> : mode === 'time' ? <>
        <Stepper label={t('Sets')} value={c.sets} step={1} decimal={false} onChange={v => setC(x => ({ ...x, sets: v }))} />
        <Stepper label={t('Seconds')} value={c.sec} step={5} decimal={false} onChange={v => setC(x => ({ ...x, sec: v }))} />
        <Stepper label={t('Weight ({0})', st.unit)} value={c.weight} step={2.5} onChange={v => setC(x => ({ ...x, weight: v }))} />
      </> : <>
        {!perSet && <Stepper label={t('Sets')} value={c.sets} step={1} decimal={false} onChange={v => setC(x => ({ ...x, sets: v }))} />}
        <Stepper label={ranged ? t('Reps to') : t('Reps')} value={c.reps} step={perSide ? 2 : 1} decimal={false} onChange={v => setC(x => ({ ...x, reps: v }))} />
        {/* On bodyweight work the weight stepper is the click #32 is about, so it is not here
            until there is a belt to describe — see the added-weight row below. */}
        {!bw && <Stepper label={t('Weight ({0})', st.unit)} value={c.weight} step={2.5} onChange={v => setC(x => ({ ...x, weight: v }))} />}
      </>}
    </div>
    {mode === 'time' && !bw && <div className="small dim" style={{ marginBottom: 18 }}>
      {t('A timer runs while you hold the set. Leave the weight at 0 for bodyweight holds.')}
    </div>}
    {/* Most exercises are "3 × 8–12" and never open this. */}
    {mode === 'reps' && <div className="sect-b" style={{ marginBottom: perSet ? 10 : 18 }}>
      <Row icon="flame" iconTint="var(--orange)" title={t('Configure sets individually')}
        subtitle={perSet ? t('Sets you leave alone follow the numbers above.') : t('Warm-ups, a top set, back-offs.')}>
        <Switch checked={perSet} data-testid="setplan-toggle" onChange={setPerSet} />
      </Row>
    </div>}
    {perSet && <SetPlanRows c={c} setC={setC} unit={st.unit} />}
    {/* ---------- alternatives ---------- */}
    {/* Not a screen of its own: the list belongs to this exercise and is two taps from it.
        Adding one here only offers it during a workout — it never replaces the exercise. */}
    {!cardio && <>
      <h4 className="sec">{t('Alternatives')}</h4>
      <div className="muted small" style={{ marginBottom: 8 }}>{t('Offered when this one is taken. Your sets are always logged against what you actually do.')}</div>
      {alts.length > 0 && <div className="list" style={{ marginBottom: 8 }}>
        {alts.map((id, i) => {
          if (typeof id === 'object') return <div key={'p' + i} className="item" data-testid="alternative-pending" style={{ alignItems: 'flex-start' }}>
            <span className="lrow-i" style={{ color: 'var(--orange)' }}><Icon name="search" /></span>
            <div className="grow">
              <div className="tt capitalize">{id.name}</div>
              <div className="ss">{t('Not recognised')}</div>
              <ResolveRow created={!!id.create}
                onPick={alt => setAlt(i, alt.id === ex.id || alts.includes(alt.id) ? null : alt.id)}
                onCreate={v => setAlt(i, { ...id, create: v || undefined })}
                onIgnore={() => setAlt(i, null)} />
            </div>
          </div>
          const a = exOr(id)
          return <div key={id} className="item" data-testid="exercise-alternative">
            <Thumb ex={a} />
            <div className="grow"><div className="tt capitalize">{a.n}</div><div className="ss">{t(a.tg || a.bp || '')}</div></div>
            <button className="iconbtn" aria-label={t('Remove')} style={{ color: 'var(--red)' }}
              onClick={() => setAlt(i, null)}><Icon name="trash" /></button>
          </div>
        })}
      </div>}
      <Button icon="plus" data-testid="add-alternative" onClick={() => exercisePicker(alt => {
        if (alt.id !== ex.id) setC(x => ({ ...x, alternatives: [...alts.filter(v => v !== alt.id), alt.id] }))
      })}>{t('Add an alternative')}</Button>
      <div style={{ height: 14 }} />
    </>}
    {/* ---------- bodyweight + per side (issues #31/#32/#33) ---------- */}
    {!cardio && <div className="sect-b" style={{ marginBottom: 8 }}>
      <Row icon="figureStrength" iconTint="var(--acc)" title={t('Bodyweight')}
        subtitle={bw ? t('No weight to enter — just log the reps.') : t('Ask for a weight on every set.')}>
        <Switch checked={bw} onChange={v => setC(x => ({ ...x, bodyweight: v, weight: v ? 0 : x.weight }))} />
      </Row>
      {/* A rep range is the normal way hypertrophy work is written ("3 x 8-12"): you stay at the
          weight until the top of the range is clean everywhere, then add load and drop back to
          the bottom. Only the bottom is stored — `reps` is still the top, which is exactly the
          shape the double-progression policy already read, so no existing plan changes meaning
          and nothing had to be migrated. */}
      {mode === 'reps' && <Row icon="chartLine" iconTint="var(--yellow)" title={t('Rep range')}
        subtitle={ranged ? t('Work up from {0} to {1} reps.', repsFrom, c.reps || 0) : t('A single rep target.')}>
        <Switch checked={ranged} data-testid="rep-range" onChange={v => setC(x => ({ ...x, repsMin: v ? Math.max(1, (x.reps || 10) - 2) : undefined }))} />
      </Row>}
      {mode === 'reps' && ranged && <div className="row cfgrow" style={{ margin: '10px 0 4px' }}>
        <Stepper label={t('Reps from')} value={repsFrom} step={perSide ? 2 : 1} decimal={false}
          data-testid="rep-min" onChange={v => setC(x => ({ ...x, repsMin: v }))} />
        <Stepper label={t('Reps to')} value={c.reps} step={perSide ? 2 : 1} decimal={false}
          data-testid="rep-max" onChange={v => setC(x => ({ ...x, reps: v }))} />
      </div>}
      {mode === 'reps' && <Row icon="shuffle" iconTint="var(--blue)" title={t('Reps per side')}
        subtitle={perSide ? t('You still log the total: {0} is {1} per side.', c.reps || 0, fmtNum(sideReps(c.reps))) : t('For lunges, single-arm rows and the like.')}>
        {/* Turning it on rounds the target up to an even number, since half of an odd
            total is a rep one side does not get. */}
        <Switch checked={perSide} onChange={v => setC(x => ({ ...x, side: v || undefined, reps: v ? Math.ceil((x.reps || 0) / 2) * 2 : x.reps }))} />
      </Row>}
    </div>}
    {/* A stepper is too wide to sit in a list row next to a label — it squeezes the text to
        one word per line — so added weight gets the same full-width treatment as sets and
        reps, with its explanation underneath. */}
    {bw && <>
      <div className="row cfgrow" style={{ marginBottom: 8 }}>
        <Stepper label={t('Added ({0})', st.unit)} value={c.weight || 0} step={2.5}
          onChange={v => setC(x => ({ ...x, weight: v }))} />
      </div>
      <div className="small dim" style={{ marginBottom: 18 }}>
        {t('For dips or pull-ups with a belt. Progression then follows the weight.')}
      </div>
    </>}
    {/* The rep ceiling only means something when there is no load to add instead. */}
    {mode === 'reps' && bw && !(c.weight > 0) && <div className="row cfgrow" style={{ marginBottom: 18 }}>
      <Stepper label={t('Top of the range')} value={c.repsMax || 0} step={1} decimal={false}
        onChange={v => setC(x => ({ ...x, repsMax: v }))} />
    </div>}
    {mode === 'reps' && bw && !(c.weight > 0) && <div className="small dim" style={{ marginTop: -10, marginBottom: 18 }}>
      {c.repsMax > 0
        ? t('Reps climb to {0}, then a set is added and the reps start over. At {1} sets it asks you to add weight instead.', c.repsMax, MAX_BW_SETS)
        : t('Reps climb by one whenever every set was clean. Set a ceiling to add sets instead of reps forever.')}
    </div>}
    <ProgressionFields ex={ex} mode={mode} c={c} setC={setC} routine={routine} unit={st.unit} />
    <Button variant="primary" onClick={save}>{existing ? t('Save') : t('Add to routine')}</Button>
    {ex.custom && <><div style={{ height: 8 }} /><Button icon="pencil" onClick={() => { close(); customExSheet(ex) }}>{t('Edit or delete this exercise')}</Button></>}
    {onDelete && <><div style={{ height: 8 }} /><Button variant="danger" onClick={() => { close(); onDelete() }}>{t('Remove from routine')}</Button></>}
  </>
}
export const exConfigSheet = (ex, existing, onSave, onDelete, routine) => ui().openSheet(close => <ExConfig ex={ex} existing={existing} onSave={onSave} onDelete={onDelete} routine={routine} close={close} />)

/* ============================ glyph picker ============================ */
// Grouped by what the glyph means for a training day, so picking one is a scan
// of four short rows rather than a hunt through twenty loose icons.
export const glyphPicker = (current, onPick) => {
  const cur = glyphOf(current)
  return ui().openSheet(close => <>
    <h3>{t('Pick an icon')}</h3>
    {GLYPH_GROUPS.map(g => (
      <div key={g.key} style={{ marginBottom: 14 }}>
        <div className="sect-t" style={{ padding: '0 2px 7px' }}>{t(g.key)}</div>
        <div className="glyph-grid">
          {g.items.map(n => (
            <button key={n} className={'glyph-cell' + (n === cur ? ' on' : '')}
              onClick={() => { close(); onPick(n) }} aria-label={n}>
              <Icon name={n} />
            </button>
          ))}
        </div>
      </div>
    ))}
    <div style={{ height: 4 }} />
  </>)
}

/* ============================ share / print / import a plan ============================ */
export const planToolsSheet = () => ui().openSheet(close => <PlanTools close={close} />)

function PlanTools({ close }) {
  const st = useStore(s => s.S)
  const user = useStore(s => s.user)
  const fileRef = useRef(null)
  const hasRoutines = (st.routines || []).some(r => r.ex && r.ex.length)

  const exportFile = async () => {
    const bundle = buildPlanBundle(st, user?.name ? t('{0}’s plan', user.name) : '')
    const json = JSON.stringify(bundle, null, 2)
    const name = 'opengym-plan-' + todayISO() + '.json'
    if (MOBILE) { try { await shareExport(json, name) } catch (e) { /* dismissed */ } close(); return }
    const blob = new Blob([json], { type: 'application/json' })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); URL.revokeObjectURL(a.href)
    close(); toast(t('Plan file saved — send it to a friend'))
  }
  const pickFile = ev => {
    const f = ev.target.files[0]; ev.target.value = ''; if (!f) return
    const rd = new FileReader()
    rd.onload = () => {
      try { openDraft(rd.result); close() }
      catch (e) { toast(t('Import failed: {0}', e.message)) }
    }
    rd.readAsText(f)
  }

  return <>
    <h3>{t('Share your plan')}</h3>
    <div className="muted small" style={{ marginBottom: 16 }}>{t('Send your routines to a friend, or put your week on paper.')}</div>
    <Button variant="primary" icon="upload" onClick={exportFile} disabled={!hasRoutines}>{t('Export plan file')}</Button>
    <div className="dim small" style={{ margin: '7px 2px 0', lineHeight: 1.4 }}>{t('A small file a friend imports into their own openGym — routines only, none of your workouts or weigh-ins.')}</div>
    {!MOBILE && <>
      <div style={{ height: 12 }} />
      <Button variant="tinted" icon="download" onClick={() => { close(); printPlan(st, user?.name || '') }} disabled={!hasRoutines}>{t('Print / Save as PDF')}</Button>
      <div className="dim small" style={{ margin: '7px 2px 0', lineHeight: 1.4 }}>{t('A clean one-page-per-plan printout — no exercise ever splits across a page.')}</div>
    </>}
    {!hasRoutines && <div className="dim small" style={{ margin: '12px 2px 0' }}>{t('Add an exercise to a routine first — an empty plan has nothing to share.')}</div>}
    <h4 className="sec">{t('Got a plan from a friend?')}</h4>
    <Button variant="ghost" icon="folder" onClick={() => fileRef.current?.click()}>{t('Import a plan file')}</Button>
    <input ref={fileRef} type="file" accept="application/json,.json" onChange={pickFile} hidden />
    <h4 className="sec">{t('Built a plan with an AI?')}</h4>
    <Button variant="ghost" icon="sparkles" data-testid="import-routine-open" onClick={() => { close(); importRoutineSheet() }}>{t('Import a routine')}</Button>
    <div className="dim small" style={{ margin: '7px 2px 0', lineHeight: 1.4 }}>{t('Copy the instructions into any AI and paste back what it writes. You review everything before it is imported.')}</div>
  </>
}

/* ============================ day override / assign ============================ */
function DayOverride({ iso, close }) {
  const st = useStore(s => s.S)
  const wd = new Date(iso + 'T12:00:00').getDay()
  const weeklyR = st.routines.find(r => r.id === st.week[wd])
  const hasOvr = st.dayPlan[iso] !== undefined
  const effId = effectiveRoutineId(st, iso)
  const set = v => {
    update(s => { if (!v) delete s.dayPlan[iso]; else s.dayPlan[iso] = v })
    close()
    toast(v === '' ? t('Back to weekly plan') : v === 'rest' ? t('{0} set to rest', fmtDate(iso)) : t('{0} planned for {1}', (st.routines.find(r => r.id === v) || {}).name, fmtDate(iso)))
  }
  return <>
    <h3>{fmtDate(iso, true)}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>{t('Weekly plan:')} {weeklyR ? weeklyR.name : t('Rest')}{hasOvr && <span style={{ color: 'var(--orange)' }}> · {t('changed for this day')}</span>}<br />{t('Sick, missed a day or want a different session? Pick what to train instead.')}</div>
    <div className="list">
      <RoutinePickList routines={st.routines} selectedId={effId} onPick={set} />
      <div className="item" onClick={() => set('rest')}><span className="lrow-i" style={{ background: 'var(--surface-3)' }}><Icon name="moon" /></span><div className="grow"><div className="tt">{t('Rest / skip this day')}</div></div>{effId === null && <Icon name="check" className="accent" />}</div>
      {hasOvr && <div className="item" onClick={() => set('')}><span className="lrow-i" style={{ background: 'var(--surface-3)' }}><Icon name="reset" /></span><div className="grow"><div className="tt">{t('Back to weekly plan')}</div></div></div>}
    </div>
  </>
}
export const dayOverrideSheet = iso => ui().openSheet(close => <DayOverride iso={iso} close={close} />)

function DayAssign({ day, close }) {
  const st = useStore(s => s.S)
  const set = v => { update(s => { const wk = weekOf(s); if (v) wk[day] = v; else delete wk[day] }); close() }
  return <>
    <h3>{t(DAYN[day])}</h3>
    <div className="list">
      <div className="item" onClick={() => set('')}><span className="lrow-i" style={{ background: 'var(--surface-3)' }}><Icon name="moon" /></span><div className="grow"><div className="tt">{t('Rest day')}</div></div>{!st.week[day] && <Icon name="check" className="accent" />}</div>
      <RoutinePickList routines={st.routines} selectedId={st.week[day]} onPick={set} />
    </div>
  </>
}
export const dayAssignSheet = day => ui().openSheet(close => <DayAssign day={day} close={close} />)

/* ============================ workout detail ============================ */
// Reps people actually did, not the number they meant to do: the most common completed count,
// breaking ties toward the heavier set.
const mostCommonReps = xs => {
  const seen = new Map()
  xs.filter(v => v > 0).forEach(v => seen.set(v, (seen.get(v) || 0) + 1))
  let best = 0, top = 0
  seen.forEach((count, v) => { if (count > top || (count === top && v > best)) { best = v; top = count } })
  return best
}

/** One finished exercise -> the routine entry that would reproduce it. */
export function cfgFromEntry(e) {
  const done = e.sets.filter(x => x.done)
  const src = done.length ? done : e.sets
  const mode = (e.target && e.target.mode)
    || (src.some(x => x.min > 0) ? 'cardio' : src.some(x => x.sec > 0) ? 'time' : 'reps')
  const cfg = {
    id: e.id, mode, sets: src.length || 1,
    reps: mostCommonReps(src.map(x => x.r)) || 10,
    weight: Math.max(0, ...src.map(x => x.w || 0)),
  }
  // A session planned set by set, or one with warm-ups, is reproduced set by set: flattened, a
  // ramp and a top set become three sets at the top weight.
  if (mode === 'reps' && (hasSetPlan(e.target) || src.some(x => setTypeOf(x) === 'warmup'))) {
    cfg.setPlan = src.map(x => ({ ...(setTypeOf(x) === 'warmup' ? { setType: 'warmup' } : {}), reps: x.r || cfg.reps, weight: x.w || 0 }))
    const work = src.filter(x => setTypeOf(x) !== 'warmup')
    if (work.length) {
      cfg.reps = mostCommonReps(work.map(x => x.r)) || cfg.reps
      cfg.weight = Math.max(0, ...work.map(x => x.w || 0))
    }
  }
  if (e.sg) cfg.sg = e.sg
  if (e.target && e.target.bodyweight) cfg.bodyweight = true
  if (e.target && e.target.side) cfg.side = true
  if (mode === 'time') cfg.sec = Math.max(0, ...src.map(x => x.sec || 0)) || 45
  if (mode === 'cardio') {
    cfg.min = Math.max(0, ...src.map(x => x.min || 0)) || 20
    cfg.speed = Math.max(0, ...src.map(x => x.speed || 0)) || 8
  }
  return cfg
}

/* An imported history arrives as workouts and *no* routines, so the weekly plan reads as
   seven rest days while the log says otherwise — and training "LUNES TORSO A" again meant
   re-adding its six exercises by hand every single time. The session already describes the
   routine it came from; this just reads it back. The prescribed reps and weight barely
   matter (buildSets prefers real history over both), so nothing here has to be clever. */
export function saveWorkoutAsRoutine(w, close) {
  const name = String(w.name || t('Workout')).trim()
  const dup = (S().routines || []).find(r => String(r.name).trim().toLowerCase() === name.toLowerCase())
  if (dup) { close(); nav('/plan/r/' + dup.id); toast(t('You already have a routine called {0}', name)); return }
  const r = { id: uid(), name, emoji: DEFAULT_GLYPH, ex: w.entries.map(cfgFromEntry) }
  update(s => { s.routines.push(r) })
  close(); nav('/plan/r/' + r.id)
  toast(t('Saved as a routine — now pick the days it runs on'))
}

function WorkoutDetail({ w, close }) {
  const st = useStore(s => s.S)
  return <>
    <h3>{w.name}</h3>
    <div className="muted small" style={{ marginBottom: 12 }}>{[fmtDate(w.d, true), ...durPart(w.end - w.start), fmtVol(w.vol, st.unit), ...(w.bw ? [fmtNum(w.bw) + ' ' + st.unit] : [])].join(' · ')}</div>
    {w.entries.map((e, i) => {
      const ex = EXIDX[e.id]
      return <div key={i} className="row" style={{ marginBottom: 12, alignItems: 'flex-start' }}>
        {ex && <Thumb ex={ex} />}
        <div className="grow"><div className="tt capitalize" style={{ fontWeight: 600 }}>{ex ? exName(ex) : (e.n || e.id)} {w.prs && w.prs.includes(e.id) && <span className="pr"><Icon name="trophy" />PR</span>}</div>
          <div className="ss">{e.sets.filter(s => s.done).map(s => setLabel(e.id, s, e.target)).join('  ·  ') || t('no sets')}</div></div>
      </div>
    })}
    <Button variant="primary" icon="play" onClick={() => { close(); beginWorkout(null, null, { ex: w.entries.map(cfgFromEntry), name: w.name }) }}>{t('Repeat this workout')}</Button>
    <div style={{ height: 8 }} />
    <Button onClick={() => saveWorkoutAsRoutine(w, close)}>{t('Save as a routine')}</Button>
    <div style={{ height: 14 }} />
    <Button variant="danger" onClick={() => confirmSheet({ title: t('Delete workout?'), message: t('This removes it from your history for good.'), confirmText: t('Delete'), danger: true, onConfirm: () => { update(s => { s.workouts = s.workouts.filter(x => x.id !== w.id) }); close(); toast(t('Workout deleted')) } })}>{t('Delete workout')}</Button>
  </>
}
export const workoutDetailSheet = w => ui().openSheet(close => <WorkoutDetail w={w} close={close} />)

/* ============================ calendar ============================ */
function Calendar({ start, close }) {
  const st = useStore(s => s.S)
  const [cur, setCur] = useState(() => { const d = start ? new Date(start) : new Date(); d.setDate(1); return d })
  const y = cur.getFullYear(), mo = cur.getMonth()
  const byDay = {}
  st.workouts.forEach(w => (byDay[w.d] = byDay[w.d] || []).push(w))
  const startOffset = (new Date(y, mo, 1).getDay() + 6) % 7
  const daysIn = new Date(y, mo + 1, 0).getDate()
  const monthWs = st.workouts.filter(w => w.d.startsWith(y + '-' + String(mo + 1).padStart(2, '0')))
  const monthVol = monthWs.reduce((a, w) => a + (w.vol || 0), 0)
  const monthMs = monthWs.reduce((a, w) => a + Math.max(0, (w.end || w.start) - w.start), 0)
  const cells = []
  for (let i = 0; i < startOffset; i++) cells.push(<div key={'e' + i} />)
  for (let d = 1; d <= daysIn; d++) {
    const iso = y + '-' + String(mo + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0')
    const ws = byDay[iso], effId = effectiveRoutineId(st, iso), ovr = st.dayPlan[iso] !== undefined
    const dotCls = ws ? 'done' : ovr && effId ? 'ovr' : effId ? 'plan' : ''
    cells.push(<button key={d} className={'cal-d' + (ws ? ' has' : '') + (iso === todayISO() ? ' today' : '')} onClick={() => {
      if (!ws) { close(); dayOverrideSheet(iso); return }
      if (ws.length === 1) { close(); workoutDetailSheet(ws[0]); return }
      close(); ui().openSheet(c2 => <><h3>{fmtDate(iso, true)}</h3><div className="list">{ws.map(w => <WorkoutRow key={w.id} w={w} onClick={() => { c2(); workoutDetailSheet(w) }} />)}</div></>)
    }}><span>{d}</span><i className={dotCls} /></button>)
  }
  return <>
    <div className="row between" style={{ marginBottom: 2 }}>
      <button className="iconbtn" onClick={() => setCur(new Date(y, mo - 1, 1))} aria-label={t('Previous month')}><Icon name="chevronLeft" /></button>
      <h3 style={{ margin: 0 }}>{t(MONTHS_LONG[mo])} {y}</h3>
      <button className="iconbtn" onClick={() => setCur(new Date(y, mo + 1, 1))} aria-label={t('Next month')}><Icon name="chevronRight" /></button>
    </div>
    <div className="small muted" style={{ textAlign: 'center' }}>{monthWs.length ? `${t(monthWs.length === 1 ? '{0} workout' : '{0} workouts', monthWs.length)} · ${fmtDur(monthMs)} · ${fmtVol(monthVol, st.unit)}` : t('No workouts this month')}</div>
    <div className="cal-grid">{['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(l => <div key={l} className="cal-h">{t(l)}</div>)}{cells}</div>
    <div className="cal-legend">
      <span><i style={{ background: 'var(--acc)' }} />{t('Trained')}</span>
      <span><i style={{ background: 'var(--label-3)' }} />{t('Planned')}</span>
      <span><i style={{ background: 'var(--orange)' }} />{t('Rescheduled')}</span>
    </div>
    <div className="small dim" style={{ textAlign: 'center', marginTop: 10 }}>{t('Tap a trained day for details · tap any other day to plan a session')}</div>
  </>
}
export const calendarSheet = start => ui().openSheet(close => <Calendar start={start} close={close} />)

/* shared small workout row (used in lists) */
export function WorkoutRow({ w, onClick }) {
  const st = useStore(s => s.S)
  const glyph = glyphOf((st.routines.find(r => r.id === w.routineId) || {}).emoji)
  return <div className="item" onClick={onClick}>
    <span className="lrow-i" style={{ width: 34, height: 34, borderRadius: 8, fontSize: 19 }}><Icon name={glyph} /></span>
    <div className="grow"><div className="tt">{w.name}</div>
      <div className="ss">{[fmtDate(w.d, true), ...durPart(w.end - w.start), t('{0} sets', setsDone(w)), fmtVol(w.vol, st.unit)].join(' · ')}</div></div>
    {w.prs && w.prs.length > 0 && <span className="pr"><Icon name="trophy" />{w.prs.length} PR</span>}
    <Icon name="chevronRight" className="chev" />
  </div>
}

/* ============================ export history ============================ */
// Your training log, in a form something else can read: a spreadsheet, a script, or an LLM you
// paste it into. No account details, no ids, no settings — just what you lifted and when.
//
// There is no AI here and there is no upload. "Copy for AI" puts text on the clipboard; where
// it goes next is entirely your decision.
const PERIODS = [
  ['month', 'This month'],
  ['30d', 'Last 30 days'],
  ['3m', 'Last 3 months'],
  ['custom', 'Custom'],
]
function ExportHistory({ close }) {
  const st = useStore(s => s.S)
  const [period, setPeriod] = useState('30d')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState(todayISO())
  const range = periodRange(period, { from, to })
  const picked = selectWorkouts(st, range)
  const sets = picked.reduce((n, w) => n + w.entries.reduce((m, e) => m + e.sets.filter(x => x.done).length, 0), 0)

  const save = async (text, ext, mime) => {
    const name = 'opengym-history-' + range.from + '-to-' + range.to + '.' + ext
    // Same split the plan export already uses: WKWebView cannot do a blob-URL download, so on
    // mobile it goes out through the OS share sheet instead.
    if (MOBILE) { try { await shareExport(text, name) } catch (e) { /* dismissed */ } return }
    const blob = new Blob([text], { type: mime })
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); URL.revokeObjectURL(a.href)
    toast(t('Saved {0}', name))
  }
  const copyMd = async () => {
    const ok = await copyText(toMarkdown(st, picked, range))
    toast(ok ? t('Copied — paste it into any AI') : t('Could not copy — select the text manually'))
  }

  return <>
    <h3>{t('Export training history')}</h3>
    <div className="muted small">{t('Nothing is uploaded. What you do with the file is up to you.')}</div>
    <h4 className="sec">{t('Period')}</h4>
    <div className="sect-b" style={{ marginBottom: 8 }}>
      <SelectRow title={t('Range')} sheetTitle={t('Period')} value={period} onChange={setPeriod}
        options={PERIODS.map(([v, l]) => ({ value: v, label: t(l) }))} />
    </div>
    {period === 'custom' && <div className="row cfgrow" style={{ marginBottom: 10, gap: 8 }}>
      <label className="grow"><div className="small dim">{t('From')}</div>
        <input className="input" type="date" data-testid="export-from" value={from} max={to} onChange={e => setFrom(e.target.value)} /></label>
      <label className="grow"><div className="small dim">{t('To')}</div>
        <input className="input" type="date" data-testid="export-to" value={to} min={from} onChange={e => setTo(e.target.value)} /></label>
    </div>}
    <div className="small dim" style={{ margin: '2px 2px 14px' }}>
      {t('{0} — {1}', range.from, range.to)} · {t('{0} workouts', picked.length)} · {t('{0} sets', sets)}
    </div>

    <Button variant="primary" icon="sparkles" data-testid="export-copy" disabled={!picked.length} onClick={copyMd}>{t('Copy for AI')}</Button>
    <div className="dim small" style={{ margin: '7px 2px 0', lineHeight: 1.4 }}>{t('A compact readable summary — the format to paste into a chat.')}</div>
    <div style={{ height: 12 }} />
    <Button icon="download" data-testid="export-csv" disabled={!picked.length}
      onClick={() => save(toCSV(st, picked), 'csv', 'text/csv')}>{t('Download CSV')}</Button>
    <div style={{ height: 8 }} />
    <Button icon="download" data-testid="export-json" disabled={!picked.length}
      onClick={() => save(JSON.stringify(toJSON(st, picked, range), null, 2), 'json', 'application/json')}>{t('Download JSON')}</Button>
    {!picked.length && <div className="dim small" style={{ margin: '12px 2px 0' }}>{t('No workouts in this period.')}</div>}
  </>
}
export const exportHistorySheet = () => ui().openSheet(close => <ExportHistory close={close} />)

/* ============================ import from an LLM ============================ */
// Nothing an LLM (or a friend's plan file) produced is ever written straight into your plan.
// Every import opens as a draft in the review screen (views/ImportReview.jsx); only its
// confirm button writes, and the calendar changes only through the destination picked there.
export function openDraft(raw) {
  useUI.getState().setDraft(draftFromImport(raw, S().unit))
  nav('/import')
}

// The three answers to "this name did not resolve", for a main exercise and an alternative alike.
export function ResolveRow({ created, onPick, onCreate, onIgnore }) {
  if (created) return <div className="row between" style={{ marginTop: 6, gap: 8 }}>
    <span className="small accent">{t('Added as your own exercise')}</span>
    <Button size="sm" variant="ghost" onClick={() => onCreate(false)}>{t('Change')}</Button>
  </div>
  return <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
    <Button size="sm" icon="search" data-testid="resolve-pick" onClick={() => exercisePicker(onPick)}>{t('Pick an equivalent')}</Button>
    <Button size="sm" icon="plus" data-testid="resolve-create" onClick={() => onCreate(true)}>{t('Create as my own')}</Button>
    <Button size="sm" variant="ghost" className="dim" data-testid="resolve-ignore" onClick={onIgnore}>{t('Ignore')}</Button>
  </div>
}

function ImportRoutine({ close }) {
  const st = useStore(s => s.S)
  const [text, setText] = useState('')
  const [err, setErr] = useState('')
  const load = raw => {
    try {
      openDraft(raw)
      close()
    } catch (e) {
      setErr(e.message || t('this isn’t an openGym routine file'))
    }
  }
  const file = e => {
    const f = e.target.files && e.target.files[0]
    if (!f) return
    const rd = new FileReader()
    rd.onload = () => load(String(rd.result || ''))
    rd.onerror = () => setErr(t('Could not read that file'))
    rd.readAsText(f)
  }
  const copyInstructions = async () => {
    const ok = await copyText(llmPrompt(st.unit))
    toast(ok ? t('Instructions copied — paste them into any AI') : t('Could not copy — select the text manually'))
  }
  return <>
    <h3>{t('Import a routine')}</h3>
    <div className="muted small">{t('Paste what your AI gave you, or choose a file. Nothing is imported until you have reviewed it.')}</div>
    <div style={{ height: 10 }} />
    <Button icon="sparkles" data-testid="copy-ai-instructions" onClick={copyInstructions}>{t('Copy instructions for AI')}</Button>
    <div style={{ height: 12 }} />
    <textarea className="input" data-testid="import-routine" rows={7} value={text} spellCheck={false}
      placeholder={'{ "opengym_routine": 1, ... }'} onChange={e => { setText(e.target.value); setErr('') }} />
    {err && <div className="small" style={{ color: 'var(--red)', marginTop: 6 }}>{err}</div>}
    <div style={{ height: 10 }} />
    <Button variant="primary" disabled={!text.trim()} onClick={() => load(text)}>{t('Review import')}</Button>
    <div style={{ height: 8 }} />
    <label className="btn plain" style={{ display: 'block', textAlign: 'center', cursor: 'pointer' }}>
      {t('Choose a file')}
      <input type="file" accept=".json,application/json,text/plain" style={{ display: 'none' }} onChange={file} />
    </label>
  </>
}
export const importRoutineSheet = () => ui().openSheet(close => <ImportRoutine close={close} />)

// Edit a saved routine through any AI: copy it out, paste the reply back, review the changes.
// Same review screen and same single writer as an import (lib/draft.js).
function AiEdit({ routine, close }) {
  const st = useStore(s => s.S)
  const [text, setText] = useState('')
  const [err, setErr] = useState('')
  const copy = async () => {
    const ok = await copyText(llmPrompt(st.unit, routineToLlm(routine, st.unit)))
    toast(ok ? t('Copied — paste it into any AI and say what to change') : t('Could not copy — select the text manually'))
  }
  const review = () => {
    try {
      useUI.getState().setDraft(draftFromEdit(text, routine, st.unit))
      close()
      nav('/import')
    } catch (e) {
      setErr(e.message || t('this isn’t an openGym routine file'))
    }
  }
  return <>
    <h3>{t('Edit with AI')}</h3>
    <div className="muted small">{t('Copy this routine for your AI, tell it what to change, and paste its reply here. Nothing changes until you have reviewed it.')}</div>
    <div style={{ height: 10 }} />
    <Button icon="sparkles" data-testid="ai-edit-copy" onClick={copy}>{t('Copy routine for AI')}</Button>
    <div style={{ height: 12 }} />
    <textarea className="input" data-testid="ai-edit-reply" rows={7} value={text} spellCheck={false}
      placeholder={'{ "opengym_routine": 1, ... }'} onChange={e => { setText(e.target.value); setErr('') }} />
    {err && <div className="small" style={{ color: 'var(--red)', marginTop: 6 }}>{err}</div>}
    <div style={{ height: 10 }} />
    <Button variant="primary" data-testid="ai-edit-review" disabled={!text.trim()} onClick={review}>{t('Review changes')}</Button>
  </>
}
export const aiEditSheet = routine => ui().openSheet(close => <AiEdit routine={routine} close={close} />)

/* ============================ training plans ============================ */
// Switching programs changes which routine each weekday resolves to — and nothing else. The
// plan you leave keeps its own week, every routine stays in the library, and no history moves.
// That is the whole difference between a program and a folder.
function PlanPicker({ close }) {
  const st = useStore(s => s.S)
  const cur = activePlan(st)
  const plans = st.plans || []
  return <>
    <h3>{t('Training plans')}</h3>
    <div className="muted small">{t('Switching keeps every plan, routine and workout — only the week changes.')}</div>
    <div className="list" style={{ marginTop: 10 }}>
      {plans.map(p => {
        const days = Object.values(p.week || {}).filter(Boolean).length
        return <div key={p.id} className="item" data-testid="plan-row" onClick={() => { update(s => { switchPlan(s, p.id) }); close(); toast(t('Switched to {0}', p.name)) }}>
          <span className="lrow-i"><Icon name="calendar" /></span>
          <div className="grow"><div className="tt">{p.name}</div>
            <div className="ss">{t(days === 1 ? '{0} day a week' : '{0} days a week', days)}</div></div>
          {cur && cur.id === p.id
            ? <Icon name="check" className="accent" />
            : plans.length > 1 && <button className="iconbtn" aria-label={t('Delete')} style={{ color: 'var(--red)' }}
              onClick={e => { e.stopPropagation(); confirmSheet({ title: t('Delete {0}?', p.name), message: t('The plan is removed. Your routines and your history are not touched.'), confirmText: t('Delete'), danger: true, onConfirm: () => update(s => { removePlan(s, p.id) }) }) }}><Icon name="trash" /></button>}
        </div>
      })}
    </div>
    <div style={{ height: 10 }} />
    <Button icon="plus" data-testid="add-plan" onClick={() => { close(); renamePlanSheet(null) }}>{t('New plan')}</Button>
  </>
}
export const planPickerSheet = () => ui().openSheet(close => <PlanPicker close={close} />)

// Also the create form — a plan is just a name until you schedule something into it.
function RenamePlan({ planId, close }) {
  const st = useStore(s => s.S)
  const existing = planId ? (st.plans || []).find(p => p.id === planId) : null
  const [v, setV] = useState(existing ? existing.name : '')
  const save = () => {
    const name = v.trim()
    if (!name) { toast(t('Give it a name')); return }
    update(s => {
      if (existing) { const p = s.plans.find(x => x.id === planId); if (p) p.name = name }
      else { const p = addPlan(s, name); switchPlan(s, p.id) }
    })
    close()
  }
  return <>
    <h3>{existing ? t('Rename plan') : t('New plan')}</h3>
    <input className="input" data-testid="plan-name" autoFocus value={v} placeholder={t('Hypertrophy')}
      onChange={e => setV(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') save() }} />
    <div style={{ height: 14 }} />
    <Button variant="primary" onClick={save}>{existing ? t('Save') : t('Create plan')}</Button>
  </>
}
export const renamePlanSheet = planId => ui().openSheet(close => <RenamePlan planId={planId} close={close} />)

/* ============================ collections ============================ */
// Pick the folder a routine lives in, or type a new one.
function CollectionPicker({ current, onPick, close }) {
  const st = useStore(s => s.S)
  const [v, setV] = useState('')
  const names = collectionsOf(st.routines)
  const pick = name => { close(); onPick((name || '').trim()) }
  return <>
    <h3>{t('Collection')}</h3>
    <div className="list" style={{ marginBottom: 12 }}>
      <div className="item" onClick={() => pick('')}>
        <div className="grow"><div className="tt">{t('No collection')}</div></div>
        {!current && <Icon name="check" className="accent" />}
      </div>
      {names.map(n => <div key={n} className="item" onClick={() => pick(n)}>
        <span className="lrow-i"><Icon name="folder" /></span>
        <div className="grow"><div className="tt">{n}</div></div>
        {n === current && <Icon name="check" className="accent" />}
      </div>)}
    </div>
    <input className="input" data-testid="collection-name" value={v} placeholder={t('New collection')}
      onChange={e => setV(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && v.trim()) pick(v) }} />
    <div style={{ height: 10 }} />
    <Button variant="primary" disabled={!v.trim()} onClick={() => pick(v)}>{t('Create collection')}</Button>
  </>
}
export const collectionPicker = (current, onPick) => ui().openSheet(close => <CollectionPicker current={current} onPick={onPick} close={close} />)

// One collection: pick some or all of its routines and put them on the active plan's week.
// Scheduling reuses the routines themselves — nothing is copied.
function CollectionView({ name, close }) {
  const st = useStore(s => s.S)
  const plan = activePlan(st)
  const routines = st.routines.filter(r => (r.group || '').trim() === name)
  // Preselect the weekdays each routine already has in this plan, so the sheet shows the truth.
  const [days, setDays] = useState(() => Object.fromEntries(routines.map(r =>
    [r.id, Object.keys(plan?.week || {}).filter(d => plan.week[d] === r.id).map(Number)])))
  const [sel, setSel] = useState(() => new Set())
  const [rename, setRename] = useState(null)
  useEffect(() => { if (!routines.length) close() }, [routines.length])
  const all = routines.length > 0 && routines.every(r => sel.has(r.id))
  const toggle = id => setSel(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const toggleDay = (id, d) => setDays(x => {
    const n = {}
    Object.keys(x).forEach(k => { n[k] = (x[k] || []).filter(v => v !== d) })
    if (!(x[id] || []).includes(d)) n[id] = [...n[id], d]
    return n
  })
  const picked = routines.filter(r => sel.has(r.id))
  const schedule = () => {
    update(s => scheduleRoutines(s, plan?.id, Object.fromEntries(picked.map(r => [r.id, days[r.id] || []]))))
    close()
    toast(t('Added to {0}', plan ? plan.name : t('Your week')))
  }
  const saveName = () => {
    const nn = (rename || '').trim()
    update(s => s.routines.forEach(r => { if ((r.group || '').trim() === name) { if (nn) r.group = nn; else delete r.group } }))
    close()
  }
  return <>
    <h3>{name}</h3>
    <div className="row between" style={{ marginBottom: 8 }}>
      <span className="muted small">{t(routines.length === 1 ? '{0} routine' : '{0} routines', routines.length)}</span>
      <Button size="sm" variant="ghost" data-testid="collection-select-all"
        onClick={() => setSel(all ? new Set() : new Set(routines.map(r => r.id)))}>{all ? t('Select none') : t('Select all')}</Button>
    </div>
    <div className="list" style={{ marginBottom: 12 }}>
      {routines.map(r => <div key={r.id} data-testid="collection-routine">
        <div className="item" onClick={() => toggle(r.id)}>
          <span onClick={ev => ev.stopPropagation()}><Check checked={sel.has(r.id)} onChange={() => toggle(r.id)} /></span>
          <span className="lrow-i"><Icon name={glyphOf(r.emoji)} /></span>
          <div className="grow"><div className="tt">{r.name}</div><div className="ss">{exCount(r.ex.length)}</div></div>
          <button className="iconbtn" aria-label={t('Edit')} onClick={ev => { ev.stopPropagation(); close(); nav('/plan/r/' + r.id) }}><Icon name="pencil" /></button>
        </div>
        {sel.has(r.id) && <div style={{ padding: '4px 12px 12px' }}><DayChips days={days[r.id]} onToggle={d => toggleDay(r.id, d)} /></div>}
      </div>)}
    </div>
    <Button variant="primary" icon="calendar" data-testid="collection-schedule" disabled={!picked.length} onClick={schedule}>
      {t('Schedule in {0}', plan ? plan.name : t('Your week'))}
    </Button>
    <div className="dim small" style={{ margin: '7px 2px 14px', lineHeight: 1.4 }}>{t('Only the days you pick change. Routines are not copied.')}</div>
    {rename == null
      ? <Button variant="ghost" icon="pencil" onClick={() => setRename(name)}>{t('Rename collection')}</Button>
      : <>
        <input className="input" autoFocus value={rename} onChange={e => setRename(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') saveName() }} />
        <div className="dim small" style={{ margin: '6px 2px 10px' }}>{t('Leave it empty to take the routines out of the collection. Nothing is deleted.')}</div>
        <Button onClick={saveName}>{t('Save')}</Button>
      </>}
  </>
}
export const collectionSheet = name => ui().openSheet(close => <CollectionView name={name} close={close} />)

/* ============================ alternatives ============================ */
// The machine is taken and you do the dumbbell version instead. The one rule that matters is
// that the log says what you actually did: the entry's `id` becomes the exercise performed, so
// the weight, the history, the record and the next prescription all land on it. `plannedId`
// keeps the provenance so the session can still say what the routine had asked for.
//
// Alternatives are stored as plain exercise ids — an ordered short list owned by one routine
// exercise. A per-alternative config was considered and left out: nothing yet reads it, and a
// substitute inherits the sets/reps of the slot it fills.
export const alternativesOf = cfg => ((cfg && cfg.alternatives) || []).filter(id => typeof id === 'string')
// The routine slot an entry fills: by its slot key when it has one (an exercise can fill two
// slots of the same routine), else the first slot with that exercise, as before keys existed.
const slotFor = (routine, slotKey, exId) => (slotKey && (routine.ex || []).find(x => x.key === slotKey))
  || (routine.ex || []).find(x => x.id === exId)

function SwapExercise({ entryIdx, close }) {
  const st = useStore(s => s.S)
  const A = st.active
  const entry = A && A.entries[entryIdx]
  useEffect(() => { if (!entry) close() }, [!entry])
  if (!entry) return null
  const planned = entry.plannedId || entry.id
  const routine = st.routines.find(r => r.id === A.routineId)
  const slot = routine && slotFor(routine, entry.slotKey, planned)
  const saved = alternativesOf(slot).filter(id => id !== entry.id)
  // A few the catalogue suggests for the planned exercise, beyond the ones saved in the routine.
  const suggested = suggestAlternatives(st, exOr(planned), [entry.id, ...saved])

  const swap = ex => {
    close()
    // A hold in progress belongs to the exercise being replaced; its sets are about to move.
    useUI.getState().stopWork()
    update(s => {
      const a = s.active
      const e = a.entries[entryIdx]
      const cfg = { ...(e.target || {}), id: ex.id }
      const plan = nextPrescription(s, cfg, s.routines.find(r => r.id === a.routineId))
      const fresh = {
        id: ex.id,
        sg: e.sg,
        // Still the same slot of the routine, whatever is being done in it.
        ...(e.slotKey ? { slotKey: e.slotKey } : {}),
        plannedId: e.plannedId || e.id,
        substituted: true,
        target: { ...(e.target || {}), id: undefined },
        plan,
        // Built for the exercise you are ACTUALLY doing, so the row opens at the weight you
        // last used on IT — which is the whole reason the sets cannot simply carry over.
        sets: applyPrescription(buildSets(s, cfg), plan, cfg)
      }
      delete fresh.target.id
      // Work already logged belongs to the exercise it was logged on. If any set is checked
      // off, the original entry keeps it and the substitute becomes a new entry beside it —
      // rewriting the finished sets under a different exercise name is exactly the lie this
      // feature exists to prevent.
      if (e.sets.some(x => x.done)) {
        e.sets = e.sets.filter(x => x.done)
        a.entries.splice(entryIdx + 1, 0, fresh)
        a.cur = entryIdx + 1
      } else {
        a.entries[entryIdx] = fresh
      }
    })
    toast(t('Swapped to {0}', exName(ex)))
  }

  return <>
    <h3>{t('Change exercise')}</h3>
    <div className="muted small">{t('Your sets are logged against the exercise you actually do.')}</div>
    {saved.length > 0 && <>
      <h4 className="sec">{t('Saved alternatives')}</h4>
      <div className="list">
        {saved.map(id => { const ex = exOr(id); return <div key={id} className="item" data-testid="exercise-alternative" onClick={() => swap(ex)}>
          <Thumb ex={ex} />
          <div className="grow"><div className="tt capitalize">{exName(ex)}</div><div className="ss">{t(ex.tg || ex.bp || '')}</div></div>
          <Icon name="chevronRight" className="chev" />
        </div> })}
      </div>
    </>}
    {suggested.length > 0 && <>
      <h4 className="sec">{t('Similar')}</h4>
      <div className="list">
        {suggested.map(ex => <div key={ex.id} className="item" data-testid="exercise-suggested" onClick={() => swap(ex)}>
          <Thumb ex={ex} />
          <div className="grow"><div className="tt capitalize">{exName(ex)}</div><div className="ss capitalize">{t(ex.eq)}</div></div>
          <Icon name="chevronRight" className="chev" />
        </div>)}
      </div>
    </>}
    <div style={{ height: 10 }} />
    <Button icon="search" onClick={() => { close(); exercisePicker(ex => swap(ex)) }}>{t('Find another exercise')}</Button>
  </>
}
export const swapExerciseSheet = entryIdx => ui().openSheet(close => <SwapExercise entryIdx={entryIdx} close={close} />)

// Superset exercises that were planned apart (or split ones that were planned together) while
// the session is running. Only this session changes; the routine changes only through the
// explicit "Save to routine" on the toast that follows.
function SupersetEdit({ entryIdx, close }) {
  const st = useStore(s => s.S)
  const A = st.active
  const entry = A && A.entries[entryIdx]
  const [sel, setSel] = useState(() => new Set(A ? unitOf(supersetUnits(A.entries), entryIdx)
    .filter(i => !A.entries[i].sets.every(s => s.done) || !A.entries[i].sets.length) : []))
  useEffect(() => { if (!entry) close() }, [!entry])
  if (!entry) return null
  const finished = e => e.sets.length > 0 && e.sets.every(s => s.done)
  const toggle = i => setSel(s => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n })
  const routine = st.routines.find(r => r.id === A.routineId)
  const offerSave = msg => ui().toast(msg, routine && A.entries.some(e => e.slotKey) ? { label: t('Save to routine'), onClick: saveToRoutine } : null)
  const group = () => {
    close()
    let ok = false
    update(s => { ok = regroupEntries(s.active, [...sel]) })
    if (ok) offerSave(t('Superset for this session'))
    else toast(t('Finished exercises cannot join a superset'))
  }
  const split = () => {
    close()
    update(s => { ungroupEntry(s.active, entryIdx) })
    offerSave(t('Removed from the superset for this session'))
  }
  return <>
    <h3>{t('Superset')}</h3>
    <div className="muted small">{t('Pick the exercises to do back-to-back. Only this session changes.')}</div>
    <div className="list" style={{ margin: '12px 0' }}>
      {A.entries.map((e, i) => {
        const done = finished(e)
        return <div key={i} className="item" data-testid="superset-pick" style={done ? { opacity: .5 } : null} onClick={() => { if (!done) toggle(i) }}>
          <span onClick={ev => ev.stopPropagation()}><Check checked={sel.has(i)} onChange={() => { if (!done) toggle(i) }} /></span>
          <div className="grow">
            <div className="tt capitalize">{exName(exOr(e.id))}</div>
            {done && <div className="ss">{t('Finished')}</div>}
          </div>
          {e.sg && <Icon name="link" className="dim" />}
        </div>
      })}
    </div>
    <Button variant="primary" icon="link" data-testid="superset-group" disabled={sel.size < 2} onClick={group}>{t('Do these back-to-back')}</Button>
    {entry.sg && <><div style={{ height: 8 }} /><Button data-testid="superset-ungroup" onClick={split}>{t('Take this one out of the superset')}</Button></>}
  </>
}
export const supersetSheet = entryIdx => ui().openSheet(close => <SupersetEdit entryIdx={entryIdx} close={close} />)

function saveToRoutine() {
  const A = S().active
  if (!A) return
  let res = null
  update(s => {
    const r = s.routines.find(x => x.id === A.routineId)
    if (r) res = saveStructure(r, s.active.entries)
  })
  if (!res) return
  toast(res.missing.length
    ? t('Saved to the routine — {0} not in it were left out', res.missing.map(e => exName(exOr(e.id))).join(', '))
    : t('Saved to the routine'))
}

// Offered once the session is over, for a substitute that was not already on the slot's list.
// "Just for today" is the default-shaped answer: the history already records what happened, and
// a routine should only change because you said so.
function KeepAlternative({ subs, close }) {
  const [done, setDone] = useState({})
  const keep = (sub, i) => {
    update(s => {
      const r = s.routines.find(x => x.id === sub.routineId)
      const slot = r && slotFor(r, sub.slotKey, sub.plannedId)
      if (!slot) return
      slot.alternatives = [...alternativesOf(slot).filter(id => id !== sub.id), sub.id]
    })
    setDone(d => ({ ...d, [i]: true }))
    toast(t('Saved as an alternative'))
  }
  return <>
    <h3>{t('Keep these for next time?')}</h3>
    {subs.map((sub, i) => <div key={i} className="sect-b" style={{ marginBottom: 10, padding: 12 }}>
      <div className="small" style={{ marginBottom: 10 }}>
        {t('You did {0} instead of {1}.', exName(exOr(sub.id)), exName(exOr(sub.plannedId)))}
      </div>
      {done[i]
        ? <div className="small accent row" style={{ gap: 6 }}><Icon name="checkCircle" />{t('Saved as an alternative')}</div>
        : <Button icon="plus" data-testid="save-alternative" onClick={() => keep(sub, i)}>{t('Save as an alternative')}</Button>}
    </div>)}
    <Button variant="primary" onClick={close}>{done && Object.keys(done).length ? t('Done') : t('Just for today')}</Button>
  </>
}
export const keepAlternativeSheet = subs => ui().openSheet(close => <KeepAlternative subs={subs} close={close} />)

/* ============================ set classification ============================ */
// Two axes, not one list: a set can be a warm-up *and* have gone wrong. Both are stored only
// when they differ from the default (working / completed), so a plain set stays the same three
// keys it always was and nothing in history needed migrating.
export const SET_TYPES = [
  ['working', 'Working', 'Counts as training: volume, records and progression.'],
  ['warmup', 'Warm-up', 'Logged, but kept out of volume, records and progression.'],
]
export const SET_RESULTS = [
  ['completed', 'Completed', 'Went as prescribed.'],
  ['failed', 'Failed', 'Performed, but short of the target — progression reads it as a miss.'],
  ['invalid', 'Invalid', 'It happened, but it does not count: bad form, wrong load, wrong machine.'],
]
// One choice per axis, as radio rows: switches read as independent on/off toggles, which these
// are not. Labels only — what each one does to volume and records is one line at the bottom.
function ClassChoice({ group, value, label, icon, tint, checked, onPick }) {
  return <button className="lrow tap" role="radio" aria-checked={checked} data-testid={'set-' + group + '-' + value} onClick={onPick}>
    <span className="lrow-i" style={{ '--tint': tint }}><Icon name={icon} /></span>
    <span className="lrow-m"><span className="lrow-t">{label}</span></span>
    {checked && <Icon name="check" className="lrow-k" />}
  </button>
}
function SetClass({ set, onPick, onDrop, close }) {
  const type = setTypeOf(set)
  const result = setResultOf(set)
  const pick = (k, v) => { onPick(k, v); close() }
  return <>
    <h3>{t('How did this set go?')}</h3>
    <h4 className="sec">{t('Type')}</h4>
    <div className="sect-b" role="radiogroup" aria-label={t('Type')} style={{ marginBottom: 8 }}>
      {SET_TYPES.map(([v, label]) => <ClassChoice key={v} group="type" value={v} label={t(label)} checked={type === v}
        icon={v === 'warmup' ? 'flame' : 'dumbbell'} tint={v === 'warmup' ? 'var(--orange)' : 'var(--acc)'}
        onPick={() => pick('setType', v)} />)}
    </div>
    <h4 className="sec">{t('Result')}</h4>
    <div className="sect-b" role="radiogroup" aria-label={t('Result')}>
      {SET_RESULTS.map(([v, label]) => <ClassChoice key={v} group="result" value={v} label={t(label)} checked={result === v}
        icon={v === 'completed' ? 'checkCircle' : v === 'failed' ? 'arrowDown' : 'xmark'}
        tint={v === 'completed' ? 'var(--acc)' : v === 'failed' ? 'var(--yellow)' : 'var(--red)'}
        onPick={() => pick('result', v)} />)}
    </div>
    {onDrop && <div className="sect-b" style={{ marginTop: 8 }}>
      <button className="lrow tap" data-testid="set-add-drop" onClick={() => { onDrop(); close() }}>
        <span className="lrow-i" style={{ '--tint': 'var(--teal)' }}><Icon name="arrowDown" /></span>
        <span className="lrow-m"><span className="lrow-t">{t('Add drop')}</span></span>
      </button>
    </div>}
    <div className="small muted" style={{ marginTop: 10 }}>{t('Warm-up and invalid sets do not count for volume, records or progression.')}</div>
  </>
}
// Plates for the weight in front of you, two ways: the plates for that weight are already on
// the bar, and tapping a plate size adds a pair (one per side) — or, on a weight stack, the
// count goes up and down — until "Use" writes the total into the set. How this exercise is
// loaded (bar, no bar, stack) and the gym's sizes are set once, at the bottom.
function Plates({ exId, w, onUse, close }) {
  const S = useStore(s => s.S)
  const unit = S.unit === 'lb' ? 'lb' : 'kg'
  const kind = loadKindFor(S, exId)
  const bar = barFor(S, exId)
  const step = stackStepFor(S, exId)
  const have = sizesFor(S)
  const [picked, setPicked] = useState(() => { const l = loadFor(S, exId, w); return l && l.plates ? l.plates : [] })
  const [count, setCount] = useState(() => { const l = loadFor(S, exId, w); return l && l.kind === 'stack' ? l.count : 0 })
  const [gym, setGym] = useState(false)
  const total = kind === 'stack' ? totalFor(S, exId, count) : totalFor(S, exId, picked)
  const list = [...picked].sort((a, b) => b - a)
  const setEq = patch => update(s => {
    s.equipment = s.equipment || {}
    s.equipment[exId] = { kind: loadKindFor(s, exId), ...(s.equipment[exId] || {}), ...patch }
  })
  const toggle = size => update(s => {
    const cur = sizesFor(s)
    s.plates = { ...(s.plates || {}), [unit]: cur.includes(size) ? cur.filter(x => x !== size) : [...cur, size].sort((a, b) => b - a) }
  })
  // Functional updates: quick taps land before a re-render, and none may be lost.
  const drop = i => setPicked(p => [...p].sort((a, b) => b - a).filter((_, k) => k !== i))
  const how = kind === 'stack' ? `${count} × ${fmtPlate(step)}`
    : kind === 'bar' ? (list.length ? list.map(fmtPlate).join(' + ') + ' ' + t('per side') + ' · ' : '') + t('bar {0}', fmtPlate(bar))
      : list.map(fmtPlate).join(' + ')
  return <>
    <h3>{kind === 'stack' ? t('Stack') : t('Plates')}</h3>
    <div className="small muted">{exName(exOr(exId))}</div>
    {kind !== 'none' && <>
      <div className="platestotal" data-testid="plates-total"><b>{fmtPlate(total)}</b> {S.unit}<span className="small muted">{how}</span></div>
      {kind === 'stack'
        ? <Stepper value={count} step={1} decimal={false} unit={count === 1 ? t('plate') : t('plates')} onChange={v => setCount(Math.max(0, Math.round(v)))} data-testid="stack-count" />
        : <>
          <div className="platesviz" data-testid="plates-stack">
            {list.length ? list.map((p, i) => <button key={i} className="plate" aria-label={t('Remove {0}', fmtPlate(p))} onClick={() => drop(i)}
              style={{ '--h': Math.max(28, Math.min(64, 18 + p * 1.8)) + 'px' }}>{fmtPlate(p)}</button>)
              : <span className="small muted">{kind === 'bar' ? t('Bar only') : t('No plates')}</span>}
          </div>
          <div className="small muted" style={{ marginBottom: 6 }}>{kind === 'bar' ? t('Tap to add, per side') : t('Tap to add')}</div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }} data-testid="plates-add">
            {have.map(size => <button key={size} className="chip nocap" onClick={() => setPicked(p => [...p, size])}>{fmtPlate(size)}</button>)}
          </div>
        </>}
      <div className="row" style={{ marginTop: 14, alignItems: 'center' }}>
        {(kind === 'stack' ? count > 0 : list.length > 0) && <button className="link" onClick={() => (kind === 'stack' ? setCount(0) : setPicked([]))}>{t('Clear')}</button>}
        <div style={{ flex: 1 }} />
        {onUse && <Button variant="primary" data-testid="plates-use" disabled={total === w}
          onClick={() => { onUse(total); close() }}>{t('Use {0}', fmtPlate(total) + ' ' + S.unit)}</Button>}
      </div>
    </>}
    <h4 className="sec">{t('Loading')}</h4>
    <Segmented options={[{ value: 'bar', label: t('Bar') }, { value: 'single', label: t('One stack') }, { value: 'stack', label: t('Stack') }, { value: 'none', label: t('Off') }]}
      value={kind} onChange={v => setEq({ kind: v })} />
    {kind === 'bar' && <div style={{ marginTop: 12 }}>
      <Stepper label={t('Bar ({0})', S.unit)} value={bar} step={unit === 'lb' ? 5 : 2.5} onChange={v => setEq({ bar: v })} />
    </div>}
    {kind === 'stack' && <div style={{ marginTop: 12 }}>
      <Stepper label={t('Plate ({0})', S.unit)} value={step} step={unit === 'lb' ? 2.5 : 0.5} onChange={v => v > 0 && setEq({ step: v })} />
    </div>}
    {kind !== 'stack' && kind !== 'none' && <>
      <button className="lrow tap" style={{ marginTop: 8 }} aria-expanded={gym} onClick={() => setGym(!gym)}>
        <span className="lrow-m"><span className="lrow-t">{t('Plates in your gym')}</span></span>
        <Icon name={gym ? 'chevronDown' : 'chevronRight'} />
      </button>
      {gym && <div className="row" style={{ gap: 6, flexWrap: 'wrap' }} data-testid="plates-gym">
        {PLATE_SIZES[unit].map(size => <button key={size} className={'chip nocap' + (have.includes(size) ? ' on' : '')}
          aria-pressed={have.includes(size)} onClick={() => toggle(size)}>{fmtPlate(size)}</button>)}
      </div>}
    </>}
  </>
}
// A countdown for anything — a longer break, a phone call — that touches no set or exercise.
// It is the rest timer, so it keeps going (and rings) with the app in the background.
function TimerPick({ close }) {
  const running = useUI(s => s.timer)
  const go = min => { ui().startRest(min * 60, t('Timer'), '', t('Time is up')); close() }
  return <>
    <h3>{t('Timer')}</h3>
    <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
      {[1, 2, 3, 5, 10, 15].map(m => <button key={m} className="chip nocap" data-testid={'timer-' + m} onClick={() => go(m)}>{t('{0} min', m)}</button>)}
    </div>
    {running && <button className="link" style={{ marginTop: 12 }} onClick={() => { ui().stopRest(); close() }}>{t('Stop timer')}</button>}
  </>
}
export const timerSheet = () => ui().openSheet(close => <TimerPick close={close} />)
export const platesSheet = (exId, w, onUse) => ui().openSheet(close => <Plates exId={exId} w={w} onUse={onUse} close={close} />)
// The two less common answers to a short set, one tap each. Shown only when they apply.
export const missMoreSheet = (onDrop, onEnd) => ui().openSheet(close => <>
  <div className="sect-b">
    {onDrop && <button className="lrow tap" data-testid="advice-drop" onClick={() => { onDrop(); close() }}>
      <span className="lrow-i" style={{ '--tint': 'var(--teal)' }}><Icon name="arrowDown" /></span>
      <span className="lrow-m"><span className="lrow-t">{t('Finish with a drop')}</span></span>
    </button>}
    {onEnd && <button className="lrow tap" data-testid="advice-end" onClick={() => { onEnd(); close() }}>
      <span className="lrow-i" style={{ '--tint': 'var(--orange)' }}><Icon name="flag" /></span>
      <span className="lrow-m"><span className="lrow-t">{t('End this exercise')}</span></span>
    </button>}
  </div>
</>)
export const setClassSheet = (set, onPick, onDrop) => ui().openSheet(close => <SetClass set={set} onPick={onPick} onDrop={onDrop} close={close} />)

/* ============================ workout lifecycle ============================ */
export function startFlow(routineId) {
  bwSheet({ required: true, onDone: bw => beginWorkout(routineId, bw) })
}
export function beginWorkout(routineId, bw, opts) {
  const st = S()
  const r = routineId ? st.routines.find(x => x.id === routineId) : null
  const list = (opts && opts.ex) || (r ? r.ex : [])
  // The prescription is applied as the session is built, so you walk up to the bar with the
  // right weight already on the screen instead of being told about it afterwards. `plan` is
  // kept on the entry purely so the workout can explain the number it chose.
  const entries = list.map(cfg => {
    const plan = nextPrescription(st, cfg, r)
    const { key, ...target } = cfg
    return { id: cfg.id, sg: cfg.sg, ...(key ? { slotKey: key } : {}), target, plan, sets: applyPrescription(buildSets(st, cfg), plan, cfg) }
  })
  update(s => {
    s.active = { id: uid(), d: todayISO(), start: Date.now(), routineId, name: (opts && opts.name) || (r ? r.name : t('Freestyle')), bw: bw || null, cur: 0, entries }
  })
  useUI.getState().stopRest()
  askNotificationPermission()
  nav('/workout')
}
function TopWeight({ entryIdx, close }) {
  const st = useStore(s => s.S)
  const A = st.active
  // The workout can end underneath this sheet: finishing from the last exercise clears
  // `active`, and this re-renders before the sheet is torn down. Everything below is
  // read defensively and the sheet dismisses itself — reading A.entries straight took
  // the whole app down with it. Hooks still run unconditionally, so the bail-out has
  // to sit after every one of them.
  const entry = A ? A.entries[entryIdx] : null
  const ex = entry && EXIDX[entry.id]
  const maxSet = entry ? Math.max(0, ...entry.sets.filter(s => s.done && countsForPR(s)).map(s => s.w || 0)) : 0
  const prevBest = entry ? Math.max((st.exWeights[entry.id] || {}).w || 0, bestWeightFor(st, entry.id)) : 0
  const [v, setV] = useState(entry ? (Math.max(maxSet, prevBest) || entry.target.weight || 0) : 0)
  useEffect(() => { if (!entry) close() }, [!entry])

  const units = supersetUnits(A ? A.entries : [])
  const unit = entry ? unitOf(units, entryIdx) : []
  const unitDone = !!entry && unit.every(i => A.entries[i].sets.every(s => s.done))
  const unitIdx = units.findIndex(u => u === unit)
  const isLastUnit = unitIdx === units.length - 1
  if (!entry || !ex) return null

  const commit = advance => {
    const n = Math.round((v || 0) * 10) / 10
    if (!isFinite(n) || n < 0) { toast(t('Enter a valid weight')); return }
    update(s => {
      s.active.entries[entryIdx].topW = n
      const cur = s.exWeights[entry.id]
      s.exWeights[entry.id] = { w: Math.max(n, cur ? cur.w : 0), d: todayISO() }
    })
    close()
    if (advance && unitDone) {
      if (isLastUnit) workoutCompleteSheet()               // whole workout done → finish/continue prompt
      else update(s => { s.active.cur = units[unitIdx + 1][0] })
    } else toast(t('Tracked — next time starts at {0}', fmtNum(S().exWeights[entry.id].w) + ' ' + st.unit))
  }
  return <>
    <h3 className="capitalize row" style={{ gap: 8 }}><Icon name="checkCircle" style={{ color: 'var(--acc)' }} />{t('{0} done', exName(ex))}</h3>
    <div className="muted small">{t('Confirm the weight you worked with — your highest becomes the default next time.')}{!unitDone && unit.length > 1 ? ' ' + t('Then finish the superset partner.') : ''}</div>
    <WeightInput value={v} setValue={setV} unit={st.unit} />
    <div style={{ height: 10 }} />
    {prevBest > 0 ? <div className="small dim" style={{ textAlign: 'center', marginBottom: 12 }}>{t('Previous best:')} {fmtNum(prevBest)} {st.unit}{maxSet > prevBest && <span style={{ color: 'var(--yellow)' }}> — {t('new record!')}</span>}</div> : <div style={{ height: 4 }} />}
    {unitDone ? <>
      <Button variant="primary" trailingIcon={isLastUnit ? null : 'chevronRight'} onClick={() => commit(true)}>{isLastUnit ? t('Save') : t('Save & next exercise')}</Button>
      <div style={{ height: 8 }} /><Button variant="ghost" className="dim" onClick={() => commit(false)}>{t('Just close')}</Button>
    </> : <Button variant="primary" onClick={() => commit(false)}>{t('Save weight')}</Button>}
  </>
}
export const topWeightSheet = entryIdx => ui().openSheet(close => <TopWeight entryIdx={entryIdx} close={close} />)

/** Record what an exercise was actually worked at, the moment its last set is checked.
 *  This was a sheet the user had to confirm on every single exercise, and the number it
 *  offered was already the highest completed set — the same value `doFinishWorkout` writes
 *  on its own at the end of the session. So it is written straight away and announced; the
 *  sheet stays as the correction path behind the toast's action, instead of a gate. */
export function saveTopWeight(entryIdx) {
  const st = S()
  const entry = st.active && st.active.entries[entryIdx]
  const ex = entry && EXIDX[entry.id]
  if (!entry || !ex) return
  const worked = Math.max(0, ...entry.sets.filter(x => x.done && countsForPR(x)).map(x => x.w || 0))
  if (!(worked > 0)) return              // nothing loaded to remember (bodyweight-only work)
  update(s => {
    s.active.entries[entryIdx].topW = worked
    const cur = s.exWeights[entry.id]
    s.exWeights[entry.id] = { w: Math.max(worked, cur ? cur.w : 0), d: todayISO() }
  })
  toast(t('{0} · {1} saved', exName(ex), fmtNum(worked) + ' ' + st.unit),
    { label: t('Change'), onClick: () => topWeightSheet(entryIdx) })
}

// Shown when the last exercise's last set is checked — finish, or keep going.
function WorkoutComplete({ close }) {
  return <div style={{ textAlign: 'center', padding: '8px 0' }}>
    <div style={{ fontSize: 44, display: 'flex', justifyContent: 'center', color: 'var(--acc)' }}><Icon name="checkCircle" /></div>
    <h3 style={{ margin: '8px 0' }}>{t("That's the whole workout!")}</h3>
    <div className="muted small" style={{ marginBottom: 16 }}>{t('Every exercise done — great work. Finish up, or keep going and add another exercise.')}</div>
    <Button variant="primary" icon="flag" onClick={() => { close(); finishWorkout() }}>{t('Finish workout')}</Button>
    <div style={{ height: 8 }} />
    <Button onClick={() => { close(); useUI.getState().toast(t('Keep going — tap “+ Add exercise” below')) }}>{t('Continue workout')}</Button>
  </div>
}
export const workoutCompleteSheet = () => ui().openSheet(close => <WorkoutComplete close={close} />, { kind: 'center' })

function FinishSummary({ w, prs, e1prs = [], close }) {
  const st = useStore(s => s.S)
  return <div style={{ textAlign: 'center', padding: '8px 0' }}>
    <div style={{ fontSize: 44, display: 'flex', justifyContent: 'center', color: 'var(--acc)' }}><Icon name="trophy" /></div>
    <h3 style={{ margin: '8px 0' }}>{t('Workout complete!')}</h3>
    <div className="tiles" style={{ textAlign: 'left' }}>
      <div className="tile"><div className="l">{t('Duration')}</div><div className="v" style={{ fontSize: '1.1rem' }}>{fmtDur(w.end - w.start)}</div></div>
      <div className="tile"><div className="l">{t('Volume')}</div><div className="v" style={{ fontSize: '1.1rem' }}>{fmtVol(w.vol, st.unit)}</div></div>
      <div className="tile"><div className="l">{t('Sets')}</div><div className="v" style={{ fontSize: '1.1rem' }}>{setsDone(w)}</div></div>
      <div className="tile"><div className="l">{t('PRs')}</div><div className="v" style={{ fontSize: 20 }}>{prs.length || '—'}</div></div>
    </div>
    {(prs.length > 0 || e1prs.length > 0) && <div style={{ textAlign: 'left', marginBottom: 12 }}>
      {prs.map(id => <div key={id} className="small accent capitalize row" style={{ gap: 5 }}><Icon name="trophy" style={{ fontSize: 13 }} />{t('New PR:')} {(EXIDX[id] || {}).n || id}</div>)}
      {e1prs.map(p => <div key={p.id} className="small accent capitalize row" style={{ gap: 5 }}><Icon name="chartLine" style={{ fontSize: 13 }} />{t('Best estimated 1RM:')} {(EXIDX[p.id] || {}).n || p.id} · {fmtNum(p.est)} {st.unit}</div>)}
    </div>}
    <h4 className="sec" style={{ textAlign: 'left' }}>{t('What you just trained')}</h4>
    <BodyMap load={loadOfWorkouts([w])} body={st.body} />
    <div style={{ height: 14 }} />
    <Button variant="primary" onClick={() => { close(); nav('/home') }}>{t('Nice!')}</Button>
  </div>
}
export function finishWorkout() {
  const A = S().active
  if (!A) return
  const done = setsDoneActive(A)
  const total = A.entries.reduce((n, e) => n + e.sets.length, 0)
  if (!done) { confirmSheet({ title: t('Nothing logged yet'), message: t('You haven’t checked off any sets. Finish the workout anyway?'), confirmText: t('Finish anyway'), onConfirm: doFinishWorkout }); return }
  if (done < total) { confirmSheet({ title: t('Finish early?'), message: t(total - done === 1 ? '{0} set still unchecked. Finish the workout now?' : '{0} sets still unchecked. Finish the workout now?', total - done), confirmText: t('Finish workout'), onConfirm: doFinishWorkout }); return }
  doFinishWorkout()
}
function doFinishWorkout() {
  const st = S()
  const A = st.active
  if (!A) return
  const prs = []
  const e1prs = []
  A.entries.forEach(e => {
    // Same helper the live workout uses to put the trophy on a row, so the summary can never
    // disagree with what you were shown mid-session.
    const rec = prsForEntry(st, e)
    if (rec.weight) prs.push(e.id)
    else if (rec.e1rm) e1prs.push({ id: e.id, ...rec.e1rm })
  })
  const w = {
    id: A.id, d: A.d, start: A.start, end: Date.now(), routineId: A.routineId, name: A.name, bw: A.bw,
    // `target` (what the session prescribed) is kept alongside the sets: without it a
    // finished workout cannot say whether it hit its reps, and a timed session reads back
    // as "0 reps". It is what the progression engine works from.
    entries: A.entries.map(e => ({
      id: e.id, sets: e.sets, topW: e.topW || null, target: e.target || null,
      // Provenance only. `id` stays the exercise actually performed, so nothing downstream has
      // to know about substitution to attribute the work correctly.
      ...(e.substituted && e.plannedId ? { plannedId: e.plannedId, substituted: true, ...(e.slotKey ? { slotKey: e.slotKey } : {}) } : {})
    })).filter(e => e.sets.some(s => s.done)),
    prs
  }
  w.vol = workoutVolume(w)
  update(s => {
    w.entries.forEach(e => {
      const mx = Math.max(0, ...e.sets.filter(x => x.done && countsForPR(x)).map(x => x.w || 0), e.topW || 0)
      if (mx > 0) { const cur = s.exWeights[e.id]; if (!cur || mx > cur.w) s.exWeights[e.id] = { w: mx, d: w.d } }
    })
    s.workouts.push(w)
    s.active = null
  })
  useUI.getState().stopWork()
  useUI.getState().stopRest()
  beep(snd(), 880, 0.15); beep(snd(), 1100, 0.15, 0.18); beep(snd(), 1320, 0.3, 0.36)
  // A substitution you had not already saved is worth one question, once, after the session —
  // never during it, and never as an automatic edit to the routine.
  const routine = st.routines.find(r => r.id === A.routineId)
  const novel = routine ? w.entries.filter(e => {
    if (!e.substituted || !e.plannedId) return false
    const slot = slotFor(routine, e.slotKey, e.plannedId)
    return slot && !alternativesOf(slot).includes(e.id)
  }).map(e => ({ id: e.id, plannedId: e.plannedId, slotKey: e.slotKey, routineId: routine.id })) : []
  ui().openSheet(close => <FinishSummary w={w} prs={prs} e1prs={e1prs}
    close={() => { close(); if (novel.length) keepAlternativeSheet(novel) }} />, { kind: 'center', locked: true })
}
