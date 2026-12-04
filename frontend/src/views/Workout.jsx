import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../store/useStore.js'
import { useUI } from '../store/useUI.js'
import { exOr } from '../lib/exercises.js'
import { fmtSec, setNumbers, missingWorkingSets, effectiveRoutine, lastEntryFor, bestWeightFor, buildSets, setsDoneActive, supersetUnits, unitOf, setLabel, modeOf, isBw, isPerSide, sideReps, repStep, EFFORT, effortOf, stepEffort, capEffort, setTypeOf, setResultOf, isPRSet, repRange, dropsOf, shortfall, missAdvice } from '../lib/history.js'
import { fmtNum, fmtDate, todayISO, exCount, DAYN } from '../lib/format.js'
import { beep, vibrate } from '../lib/sound.js'
import { t, exName } from '../lib/i18n.js'
import Media from '../components/Media.jsx'
import { startFlow, exercisePicker, exConfigSheet, exerciseDetailSheet, saveTopWeight, finishWorkout, workoutCompleteSheet, confirmSheet, setClassSheet, swapExerciseSheet, supersetSheet, platesSheet, missMoreSheet, timerSheet } from '../sheets.jsx'
import { loadFor, applyLoad, fmtPlate } from '../lib/plates.js'
import Icon from '../components/Icon.jsx'
import { Button, Check, NumberField } from '../components/ui.jsx'
import { nextPrescription, applyPrescription } from '../lib/progression.js'
import { glyphOf } from '../lib/glyphs.js'
import RoutinePickList from '../components/RoutinePickList.jsx'
import { planWeek } from '../lib/plans.js'

/* ---------- start chooser (no active workout) ---------- */
function StartChooser() {
  const nav = useNavigate()
  const S = useStore(s => s.S)
  const todayR = effectiveRoutine(S, todayISO())
  const todayOvr = S.dayPlan[todayISO()] !== undefined
  const others = S.routines.filter(r => r !== todayR)
  // The folder of the plan you follow starts open; the other plans stay closed folders.
  const weekIds = Object.values(planWeek(S)).filter(Boolean)
  const planGroup = (S.routines.find(r => weekIds.includes(r.id)) || {}).group
  return <div className="narrow">
    <div className="hdr"><div><h1>{t('Start workout')}</h1><div className="sub">{t(DAYN[new Date().getDay()])} — {todayR ? t('today is {0}', todayR.name) : t('rest day, but no one’s stopping you')}</div></div></div>
    {todayR && <div className="card" style={{ borderColor: 'var(--acc)' }}>
      <h2 className="accent">{t("Today's plan")}{todayOvr ? ' · ' + t('rescheduled') : ''}</h2>
      <div className="row between" style={{ marginBottom: 12 }}>
        <div><div className="big">{todayR.name}</div><div className="muted small">{exCount(todayR.ex.length)}</div></div>
        <span className="lrow-i" style={{ width: 38, height: 38, borderRadius: 9, fontSize: 22 }}><Icon name={glyphOf(todayR.emoji)} /></span>
      </div>
      <Button variant="primary" icon="play" onClick={() => startFlow(todayR.id)}>{t('Start {0}', todayR.name)}</Button>
    </div>}
    {others.length > 0 && <><h4 className="sec">{t('Other routines')}</h4>
      <div className="list"><RoutinePickList routines={others} openGroup={planGroup} onPick={id => startFlow(id)}
        trailing={() => <span className="tag acc">{t('Start')}</span>} /></div></>}
    <div style={{ height: 14 }} />
    <Button icon="shuffle" onClick={() => startFlow(null)}>{t('Freestyle workout (pick as you go)')}</Button>
    {!S.routines.length && <><div style={{ height: 10 }} /><Button variant="primary" onClick={() => nav('/plan')}>{t('Build a plan first')}</Button></>}
  </div>
}

/* ---------- elapsed clock (isolated so the workout tree doesn't re-render every second) ---------- */
function Elapsed({ start }) {
  const [t, setT] = useState('0:00')
  useEffect(() => {
    const tick = () => { const s = Math.floor((Date.now() - start) / 1000); setT(fmtSec(s)) }
    tick(); const iv = setInterval(tick, 1000); return () => clearInterval(iv)
  }, [start])
  return <span>{t}</span>
}

/* ---------- one exercise block (reps: weight×reps · time: a held duration · cardio: duration+speed) ---------- */
// The set's classification as a class name and a one-glyph marker. Working + completed is the
// default and shows nothing at all — the row keeps its number, and only a set worth a second
// look announces itself.
const setClassOf = s => {
  const r = setResultOf(s)
  if (r !== 'completed') return r
  return setTypeOf(s) === 'warmup' ? 'warmup' : ''
}
const setClassMark = s => {
  const c = setClassOf(s)
  return c === 'warmup' ? 'W' : c === 'failed' ? '✗' : c === 'invalid' ? '!' : ''
}

function ExerciseBlock({ entryIdx, compact, onToggle, onField, onLoad, onAddSet, onRemoveSet, onStartTimed }) {
  const S = useStore(s => s.S)
  const working = useUI(s => s.work)
  const entry = S.active.entries[entryIdx]
  const nums = setNumbers(entry.sets)
  const missing = missingWorkingSets(entry)
  const ex = exOr(entry.id)
  const mode = modeOf({ ...(entry.target || {}), id: entry.id })
  const cardio = mode === 'cardio'
  const timed = mode === 'time'
  const last = lastEntryFor(S, entry.id)
  // The same number the "confirm your working weight" sheet calls your best, so the two
  // never disagree inside one session: heaviest logged set, or the working weight you kept.
  const best = cardio ? 0 : Math.max(bestWeightFor(S, entry.id), (S.exWeights[entry.id] || {}).w || 0)
  // What the progression policy decided for this session, and why (issue #17). Computed when
  // the session was built so the reason matches the numbers already in the rows.
  const plan = entry.plan
  // A bodyweight set has no weight to type, so the column is not there (issue #32) — one
  // stepper instead of two, which is the whole point of the flag. Adding a belt weight in the
  // config brings it back, now labelled as the addition it is.
  const cfg = { ...(entry.target || {}), id: entry.id }
  // `bestWeightFor` reads finished workouts only — the session in progress is not in
  // `S.workouts` yet — so the entry can be handed over as-is.
  const prBase = entry
  const bw = !cardio && isBw(cfg)
  const added = bw && entry.sets.some(s => s.w > 0)
  const loadCol = { f: 'w', step: 2.5, dec: true, hd: bw ? t('Added ({0})', S.unit) : t('Weight ({0})', S.unit) }
  // The reps column is the total in every mode, unilateral included — the stepper walks in
  // twos there so the number you land on is one you can actually split evenly.
  // A rep range has to be readable from the set you are typing into. The editor is where you
  // set "8 to 10"; the rack is where you need to be told, and the prefilled number alone only
  // ever shows one end of it. A single target needs nothing — the number in the cell IS the
  // target — so the hint appears only when there is genuinely a range.
  const rr = repRange(cfg)
  const ranged = rr.min > 0 && rr.max > 0 && rr.min !== rr.max
  const repCol = { f: 'r', step: repStep(cfg), dec: false, hd: ranged ? `${t('Reps')} ${rr.min}–${rr.max}` : t('Reps') }
  const col1 = cardio ? { f: 'min', step: 1, dec: false, hd: t('Duration (min)') }
    : timed ? { f: 'sec', step: 5, dec: false, hd: t('Seconds') }
      : (bw && !added) ? repCol : loadCol
  const col2 = cardio ? { f: 'speed', step: 0.5, dec: true, hd: t('Speed (km/h)') }
    : timed ? ((bw && !added) ? null : loadCol)
      : (bw && !added) ? null : repCol
  // Effort (RIR or RPE, whichever the profile logs) only makes sense for weighted rep sets,
  // not cardio/timed holds, and is opt-in since it adds a third stepper to every row. `opt`
  // because an unlogged effort is not the same as 0 — RIR 0 says the set went to failure.
  const kind = effortOf(S)
  const eff = EFFORT[kind]
  const col3 = mode === 'reps' && eff ? { ...eff, eff: kind, dec: true, opt: true, hd: t(eff.hd) } : null
  // The effort column walks its own scale — see stepEffort. Weight and reps step up from 0
  // with no ceiling, as they always did.
  const bump = (s, i, col, dir) => {
    if (col.eff) return onField(i, col.f, stepEffort(col.eff, s[col.f], dir))
    onField(i, col.f, Math.max(0, Math.round(((s[col.f] || 0) + dir * col.step) * 100) / 100))
  }
  // Uses the shared stepper markup so a set row picks up the same control styling
  // as every other +/- field in the app.
  const cell = (s, i, col, cls) => (
    <div className={'stp ' + cls}>
      <button aria-label={t('Decrease')} onClick={() => bump(s, i, col, -1)}><Icon name="minus" /></button>
      {/* a typed effort is capped — there is no RPE 12, and 12 reps in reserve is a warm-up */}
      <span className="val"><NumberField decimal={col.dec} nullable={col.opt} value={s[col.f] ?? ''}
        onChange={v => onField(i, col.f, col.eff ? capEffort(col.eff, v) : v)} /></span>
      <button aria-label={t('Increase')} onClick={() => bump(s, i, col, 1)}><Icon name="plus" /></button>
    </div>
  )
  // Plates for the set you are about to do: one quiet line under it, and only for equipment
  // that takes plates. Tapping it is where the bar and the gym's plates are set.
  const nextIdx = entry.sets.findIndex(s => !s.done)
  const nextLoad = mode === 'reps' && nextIdx >= 0 ? loadFor(S, entry.id, entry.sets[nextIdx].w) : null
  const platesText = nextLoad && (nextLoad.kind === 'stack'
    ? (nextLoad.count === 1 ? t('1 plate') : t('{0} plates', nextLoad.count))
    : nextLoad.plates.length
      ? nextLoad.plates.map(fmtPlate).join(' + ') + (nextLoad.perSide ? ' ' + t('per side') : '')
      : t('Bar only')) + (nextLoad && nextLoad.missing > 0 ? ` (−${fmtPlate(nextLoad.missing)})` : '')
  // Drops live on their set as [{ w, r }]; every edit writes the whole list back through the
  // same onField the set's own cells use, so undo/persist/sync see one ordinary field change.
  const setDrops = (i, list) => onField(i, 'drops', list.length ? list : null)
  const dropAt = (i, j, patch) => setDrops(i, dropsOf(entry.sets[i]).map((d, k) => (k === j ? { ...d, ...patch } : d)))
  // A drop starts about a fifth lighter, on a step you can load; the reps are yours to type.
  const step = S.unit === 'lb' ? 5 : 2.5
  const addDrop = i => {
    const s = entry.sets[i], prev = dropsOf(s)
    const from = prev.length ? prev[prev.length - 1].w : s.w
    setDrops(i, [...prev, { w: Math.max(0, Math.round((from || 0) * 0.8 / step) * step) }])
  }
  const dropCell = (i, j, d, f, dec) => (
    <div className={'stp ' + (f === 'w' ? 'w' : 'r')}>
      <button aria-label={t('Decrease')} onClick={() => dropAt(i, j, { [f]: Math.max(0, Math.round(((d[f] || 0) - (f === 'w' ? step : 1)) * 100) / 100) })}><Icon name="minus" /></button>
      <span className="val"><NumberField decimal={dec} value={d[f] ?? ''} onChange={v => dropAt(i, j, { [f]: v })} /></span>
      <button aria-label={t('Increase')} onClick={() => dropAt(i, j, { [f]: Math.round(((d[f] || 0) + (f === 'w' ? step : 1)) * 100) / 100 })}><Icon name="plus" /></button>
    </div>
  )
  // After a short set: one muted line under the most recent checked set, gone as soon as the
  // next one is checked. A suggestion, never applied on its own.
  // The short set the line belongs to: the last checked set whose next set is still open, so a
  // set checked out of order (3 first, then a short 1) still gets its say.
  let lastDone = -1, advice = null
  if (mode === 'reps') for (let j = entry.sets.length - 1; j >= 0; j--) {
    if (!entry.sets[j].done || (j + 1 < entry.sets.length && entry.sets[j + 1].done)) continue
    const a = missAdvice(entry, j, S.unit)
    if (a) { lastDone = j; advice = a; break }
  }
  const ahead = advice ? entry.sets.map((x, j) => j).filter(j => j > lastDone && !entry.sets[j].done) : []
  // Lowering only ever brings a heavier working set down to the suggestion — a planned back-off
  // already lighter than that, or a warm-up, is left as it is.
  const toLower = advice && advice.kind === 'lower'
    ? ahead.filter(j => setTypeOf(entry.sets[j]) === 'working' && (entry.sets[j].w || 0) > advice.w) : []
  const lowerAhead = w => toLower.forEach(j => onField(j, 'w', w))
  const trailing = () => { let n = 0; for (let j = entry.sets.length - 1; j > lastDone && !entry.sets[j].done; j--) n++; return n }
  const adviceLine = advice && <div className="setadvice" data-testid="set-advice" key="advice">
    <span>{t('−{0} reps', advice.miss)}</span>
    {ahead.length > 0 && advice.kind === 'keep' && <span>· {t('keep the weight')}</span>}
    {toLower.length > 0 && <button className="link" data-testid="advice-lower" onClick={() => lowerAhead(advice.w)}>{t('Lower to {0} {1}', fmtPlate(advice.w), S.unit)}</button>}
    <button className="more" aria-label={t('More')} data-testid="advice-more"
      onClick={() => missMoreSheet(
        !(bw && !added) ? () => setDrops(lastDone, [...dropsOf(entry.sets[lastDone]), { w: Math.max(0, Math.round((entry.sets[lastDone].w || 0) * 0.8 / step) * step), r: advice.miss }]) : null,
        trailing() > 0 ? () => { for (let n = trailing(); n > 0; n--) onRemoveSet() } : null)}>⋯</button>
  </div>
  return <>
    <Media ex={ex} key={entry.id} compact={compact} minimizable />
    <div className="row between" style={{ marginBottom: 6 }}>
      <div style={{ fontSize: compact ? 17 : 20, fontWeight: 600, letterSpacing: '-.02em', lineHeight: 1.2 }}>{exName(ex)}</div>
      <div className="row" style={{ gap: 2 }}>
        {/* The machine is taken far more often than the routine is wrong, so swapping is one
            tap from the exercise itself rather than buried in the routine editor. */}
        <button className="iconbtn" aria-label={t('Change exercise')} data-testid="swap-exercise"
          onClick={() => swapExerciseSheet(entryIdx)}><Icon name="shuffle" /></button>
        <button className="iconbtn" aria-label={t('Superset')} data-testid="superset-edit"
          onClick={() => supersetSheet(entryIdx)}><Icon name="link" /></button>
        <button className="iconbtn" aria-label={t('Details')} onClick={() => exerciseDetailSheet(ex)}><Icon name="info" /></button>
      </div>
    </div>
    <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
      {entry.substituted && entry.plannedId && <span className="tag acc nocap"><Icon name="shuffle" />{t('instead of {0}', exName(exOr(entry.plannedId)))}</span>}
      {cardio && <span className="tag acc"><Icon name="figureRun" />{t('Cardio')}</span>}
      {/* You log the total; this is the split, so the set in front of you is unambiguous
          without the rep count having to mean two different things (issue #31). */}
      {!cardio && !timed && isPerSide(cfg) && <span className="tag acc nocap"><Icon name="shuffle" />{t('{0} per side', fmtNum(sideReps(entry.sets.find(s => !s.done)?.r ?? entry.sets[0]?.r)))}</span>}
      {(ex.tg || ex.bp) && <span className="tag">{t(ex.tg || ex.bp)}</span>}
      {ex.eq && <span className="tag">{t(ex.eq)}</span>}
      {best > 0 && <span className="tag nocap">{t('Best:')} {fmtNum(best)} {S.unit}</span>}
    </div>
    {last && <div className="small muted" style={{ marginBottom: 4 }}>{t('Last time')} ({fmtDate(last.d)}): {last.sets.map(s => setLabel(entry.id, s, last.target)).join(', ')}</div>}
    {plan && plan.why && plan.kind !== 'off' && <div className={'progline' + (plan.kind === 'deload' ? ' warn' : '')}>
      <Icon name={plan.kind === 'up' ? 'arrowUp' : plan.kind === 'deload' ? 'arrowDown' : 'lightbulb'} />
      <span>{t(...plan.why)}</span>
    </div>}
    <div className="card" style={{ marginTop: 10, marginBottom: 0 }}>
      {/* the header carries the same eff3 sizing as the rows, or the labels drift off their columns */}
      <div className={'sethead' + (col3 ? ' eff3' : '')}><span className="n-sp" /><span className="w-sp">{col1.hd}</span>{col2 && <span className="r-sp">{col2.hd}</span>}{col3 && <span className="eff-sp">{col3.hd}</span>}{timed && <span className="ck-sp" />}<span className="ck-sp" /></div>
      {entry.sets.map((s, i) => [<div key={i} className={'setrow' + (s.done ? ' done' : '') + (col3 ? ' eff3' : '')}>
        {/* The set number doubles as the classification control: a warm-up or a set that went
            wrong is the exception, so it costs a tap to say so and nothing at all not to. The
            marker replaces the number only when there is something to say. */}
        <button className={'n n-cls ' + setClassOf(s)} data-testid="set-class"
          aria-label={t('How did this set go?')}
          onClick={() => setClassSheet(s, (k, v) => { if (k === 'result') onField(i, 'autoFail', null); onField(i, k, v === 'working' || v === 'completed' ? null : v) },
            mode === 'reps' && !(bw && !added) ? () => addDrop(i) : null)}>
          {setClassMark(s) || nums[i]}
        </button>
        {cell(s, i, col1, 'w')}
        {col2 && cell(s, i, col2, 'r')}
        {col3 && cell(s, i, col3, 'eff')}
        {/* A timed set is started, not typed: the timer counts the hold down and checks the
            set off itself. The checkbox stays for anyone who timed it on their own watch. */}
        {timed && <button className="setgo" aria-label={t('Start set')} disabled={s.done || !!working}
          onClick={() => onStartTimed(i)}><Icon name="play" /></button>}
        {/* The record is announced on the row that earned it, the moment it is checked off —
            not twenty minutes later in the summary. It reads the same helper the summary does,
            and only a *completed working* set can show it, so a heavy warm-up stays quiet. */}
        {isPRSet(S, prBase, i) && <span className="setpr" data-testid="set-pr" title={t('New PR:')}><Icon name="trophy" /></span>}
        <Check checked={s.done} onChange={() => onToggle(i)} />
      </div>, ...dropsOf(s).map((d, j) => <div key={i + '-d' + j} className={'setrow drop' + (col3 ? ' eff3' : '')} data-testid="drop-row">
        <span className="n">↓</span>
        {dropCell(i, j, d, 'w', true)}
        {dropCell(i, j, d, 'r', false)}
        {col3 && <span className="eff-sp" />}
        {timed && <span className="ck-sp" />}
        <button className="iconbtn dropx" aria-label={t('Remove drop')} onClick={() => setDrops(i, dropsOf(s).filter((_, k) => k !== j))}><Icon name="xmark" /></button>
      </div>), i === lastDone && adviceLine, i === nextIdx && platesText && <button key={'pl' + i} className="platesline" data-testid="plates-line"
        onClick={() => platesSheet(entry.id, s.w, w => onLoad(i, w))}><Icon name="disc" /><span>{platesText}</span><Icon name="chevronRight" /></button>])}
      {missing > 0 && <div className="setmiss" data-testid="sets-missing">
        <span>{missing === 1 ? t('1 working set missing') : t('{0} working sets missing', missing)}</span>
        <button className="link" onClick={onAddSet}>+ {t('Add set')}</button>
      </div>}
      <div style={{ height: 8 }} />
      <div className="row">
        <Button size="sm" icon="minus" disabled={entry.sets.length <= 1} onClick={onRemoveSet}>{t('Remove set')}</Button>
        <Button size="sm" icon="plus" onClick={onAddSet}>{t('Add set')}</Button>
      </div>
    </div>
  </>
}

/* ---------- active workout ---------- */
// Sticky jump-bar over the current exercise. The Prev/Next buttons below only walk one step at
// a time, which is fine until the machine you wanted is taken and the honest move is to skip
// ahead and come back. One chip per *unit*, so a superset is one target rather than two.
//
// Tapping only moves the pointer: no set is completed, no value is touched, the routine order
// is untouched and no rest is started or cancelled. Changing your mind about which exercise to
// do next is not an event worth logging.
function ExerciseNav({ entries, units, unitIdx, onPick }) {
  const ref = useRef(null)
  // Keep the active chip on screen when the pointer moves on its own (finishing a unit
  // advances `cur`), so the bar does not silently scroll out from under the current exercise.
  useEffect(() => {
    const el = ref.current && ref.current.querySelector('[data-cur="1"]')
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' })
  }, [unitIdx])
  if (units.length < 2) return null
  return <div className="exnav" ref={ref} data-testid="workout-exercise-nav">
    {units.map((u, i) => {
      const sets = u.flatMap(ix => entries[ix].sets)
      const done = sets.length > 0 && sets.every(x => x.done)
      const partial = !done && sets.some(x => x.done)
      const cur = i === unitIdx
      const cls = ['exnav-i', cur ? 'cur' : '', done ? 'done' : '', partial ? 'part' : '', u.length > 1 ? 'ss' : ''].filter(Boolean).join(' ')
      return <button key={i} className={cls} data-cur={cur ? '1' : '0'} data-testid="workout-exercise-nav-item"
        aria-current={cur ? 'true' : undefined}
        onClick={() => onPick(u[0])}>
        <span className="exnav-m">{done ? <Icon name="check" /> : cur ? '●' : u.length > 1 ? <Icon name="link" /> : null}</span>
        <span className="exnav-n">{u.map(ix => exName(exOr(entries[ix].id))).join(' + ')}</span>
      </button>
    })}
  </div>
}

function ActiveWorkout() {
  const nav = useNavigate()
  const S = useStore(s => s.S)
  const update = useStore(s => s.update)
  const { startRest, stopRest, stopWork } = useUI()
  const A = S.active
  const units = supersetUnits(A.entries)
  const cur = Math.min(A.cur, Math.max(0, A.entries.length - 1))
  const unit = A.entries.length ? unitOf(units, cur) : []
  const unitIdx = units.findIndex(u => u === unit)
  const isSuperset = unit.length > 1

  const total = A.entries.reduce((n, e) => n + e.sets.length, 0)
  const done = setsDoneActive(A)

  const mutEntry = (idx, fn) => update(s => { fn(s.active.entries[idx]) }, true)
  // Clearing an optional field drops the key rather than storing null, so a set only carries
  // what was actually logged — in the session, in history and in a backup.
  const setField = (idx, i, field, v) => mutEntry(idx, e => {
    if (v == null) delete e.sets[i][field]; else e.sets[i][field] = v
  })
  // A weight from the plates sheet: this set and the later ones still planned at the same weight.
  const setLoad = (idx, i, w) => mutEntry(idx, e => { e.sets = applyLoad(e.sets, i, w) })
  const modeAt = idx => modeOf({ ...(A.entries[idx].target || {}), id: A.entries[idx].id })
  const addSet = idx => mutEntry(idx, e => {
    const l = e.sets[e.sets.length - 1]
    const m = modeOf({ ...(e.target || {}), id: e.id })
    if (m === 'cardio') e.sets.push({ min: l ? l.min : (e.target.min || 20), speed: l ? l.speed : (e.target.speed || 8), done: false })
    else if (m === 'time') e.sets.push({ sec: l ? l.sec : (e.target.sec || 45), w: l ? (l.w || 0) : (e.target.weight || 0), done: false })
    else e.sets.push({ w: l ? l.w : 0, r: l ? l.r : e.target.reps, done: false })
  })
  const removeSet = idx => mutEntry(idx, e => { if (e.sets.length > 1) e.sets.pop() })

  // A timed set is held, not typed. The work timer records what was actually held — an early
  // finish logs 0:38 of a 0:45 target rather than crediting the full prescription — and then
  // checks the set off through the normal path, so rest, supersets and the finish prompt all
  // behave exactly as they do for a reps set.
  const startTimed = (idx, i) => {
    const e = A.entries[idx]
    useUI.getState().startWork(e.sets[i].sec || 45, exName(exOr(e.id)), elapsed => {
      // The hold is tied to this entry and set. Finish, discard and swap stop it, but if the
      // workout moved on anyway, logging into whatever now sits at that index would be wrong.
      const now = useStore.getState().S.active?.entries[idx]
      if (!now || now.id !== e.id || !now.sets[i]) return
      mutEntry(idx, en => { en.sets[i].sec = elapsed })
      if (!useStore.getState().S.active.entries[idx].sets[i].done) toggle(idx, i)
    })
  }

  const toggle = (idx, i) => {
    const m = modeAt(idx)
    const cardioEntry = m === 'cardio'
    const isLastUnit = unitIdx >= units.length - 1
    let askTop = false, exJustDone = false, workoutDone = false, unitJustDone = false
    mutEntry(idx, e => {
      e.sets[i].done = !e.sets[i].done
      // Short of the rep floor reads as Incompleta the moment it is checked off — the one thing
      // applied without asking, and undone by unchecking or from the set's menu. Unchecking a
      // short set drops the mark so a corrected rep count is judged again.
      const s = e.sets[i]
      // `autoFail` tells our own mark from one the user chose, so a mark the app made is the one
      // unchecking takes back — whatever the reps say by then — and a manual one is left alone.
      if (s.done && m === 'reps' && shortfall(e, i) > 0 && setResultOf(s) === 'completed') { s.result = 'failed'; s.autoFail = true }
      else if (!s.done && s.autoFail) { delete s.result; delete s.autoFail }
      if (e.sets[i].done) {
        beep(S.sound, 1040, 0.12); vibrate(30)
        const isLastExInUnit = idx === unit[unit.length - 1]
        const unitDone = unit.every(ui => (ui === idx ? e : A.entries[ui]).sets.every(x => x.done))
        // The Android notification says what is coming, not just that time is passing — the
        // whole point is reading it from another app. After the last exercise of a unit the
        // next set restarts the unit, so that is unit[0], superset or not.
        if (isLastExInUnit && !unitDone) startRest(S.restSec, t('Rest'), t('Next: {0}', exName(exOr(A.entries[unit[0]].id))))
        // Finishing an exercise earns the same rest as finishing a set within it — the muscle
        // does not know the set was the last one. The countdown names what is coming so it can
        // be read from the notification, and `cur` moves on underneath it. The one case with
        // no rest is the last unit of the session: there is nothing to be ready for.
        else if (unitDone && !isLastUnit) startRest(S.restSec, t('Rest'), t('Next: {0}', exName(exOr(A.entries[units[unitIdx + 1][0]].id))))
        else if (unitDone) stopRest()
        if (unitDone) unitJustDone = true
        if (unitDone && isLastUnit) workoutDone = true      // last exercise's last set → done
        // Only loaded reps training has a "working weight" worth confirming — a bodyweight
        // plank has nothing to put in that slider, and neither does a set of push-ups
        // (issue #32: the fewest taps that still record what happened).
        const loaded = m === 'reps' && !(isBw({ ...(e.target || {}), id: e.id }) && !e.sets.some(x => x.w > 0))
        if (e.sets.every(x => x.done)) { exJustDone = true; if (loaded && !e.asked) { e.asked = true; askTop = true } }
      }
    })
    // reps: the working weight is recorded and announced, not asked for. Everything else is
    // unchanged — the finish/continue prompt still follows on the last unit, it just no longer
    // waits behind a confirmation sheet.
    if (askTop) saveTopWeight(idx)
    if (workoutDone) workoutCompleteSheet()
    // The sheet this replaced offered "Save & next exercise"; dropping it left the finished
    // exercise sitting on screen waiting for a tap on Next. Same move, one tap earlier.
    else if (askTop && unitJustDone && unitIdx >= 0) update(s => { s.active.cur = units[unitIdx + 1][0] })
    else if (!askTop && exJustDone && cardioEntry) useUI.getState().toast(t('Cardio logged'))
    else if (!askTop && exJustDone && m === 'time') useUI.getState().toast(t('Hold logged'))
  }


  const exDone = A.entries.filter(e => e.sets.length && e.sets.every(s => s.done)).length
  const allDone = A.entries.length > 0 && exDone === A.entries.length
  // One way to finish (the header check, filled once everything is done) and one progress
  // indicator (the exercise chips; the header keeps the set count). The old bottom button and
  // the extra bar repeated both.
  return <div className="narrow">
    <div className="hdr">
      <button className="iconbtn" aria-label={t('Discard')} onClick={() => confirmSheet({ title: t('Discard workout?'), message: t('The sets you logged in this session will be lost.'), confirmText: t('Discard'), danger: true, onConfirm: () => { stopWork(); stopRest(); update(s => { s.active = null }); nav('/home') } })}><Icon name="xmark" /></button>
      <div style={{ textAlign: 'center' }}><div style={{ fontWeight: 600 }}>{A.name}</div><div className="sub"><button className="subtimer" data-testid="timer-open" aria-label={t('Timer')} onClick={timerSheet}><Icon name="timer" /><Elapsed start={A.start} /></button> · {t('{0} sets', done + '/' + total)}</div></div>
      <button className={'iconbtn' + (allDone ? ' primary' : '')} style={allDone ? null : { color: 'var(--acc)' }} aria-label={t('Finish')} onClick={finishWorkout}><Icon name="check" /></button>
    </div>

    <ExerciseNav entries={A.entries} units={units} unitIdx={unitIdx} onPick={i => update(s => { s.active.cur = i })} />

    {A.entries.length ? <>
      {isSuperset ? (
        <div className="ss-card">
          <div className="ss-hd"><Icon name="link" />{t('Superset · do these back-to-back, rest after both')}</div>
          {unit.map((idx, k) => <div key={idx} className="ss-ex">
            {k > 0 && <div className="ss-amp">+</div>}
            <ExerciseBlock entryIdx={idx} compact
              onToggle={i => toggle(idx, i)} onField={(i, f, v) => setField(idx, i, f, v)} onLoad={(i, w) => setLoad(idx, i, w)} onAddSet={() => addSet(idx)} onRemoveSet={() => removeSet(idx)} onStartTimed={i => startTimed(idx, i)} />
          </div>)}
        </div>
      ) : (
        <ExerciseBlock entryIdx={cur} onToggle={i => toggle(cur, i)} onField={(i, f, v) => setField(cur, i, f, v)} onLoad={(i, w) => setLoad(cur, i, w)} onAddSet={() => addSet(cur)} onRemoveSet={() => removeSet(cur)} onStartTimed={i => startTimed(cur, i)} />
      )}
    </> : <div className="empty"><div className="ico"><Icon name="shuffle" /></div>{t('Freestyle workout — add your first exercise.')}</div>}

    <div style={{ height: 12 }} />
    <div className="row">
      <Button icon="chevronLeft" disabled={unitIdx <= 0} onClick={() => update(s => { s.active.cur = units[unitIdx - 1][0] })}>{t('Prev')}</Button>
      <Button trailingIcon="chevronRight" disabled={unitIdx < 0 || unitIdx >= units.length - 1} onClick={() => update(s => { s.active.cur = units[unitIdx + 1][0] })}>{t('Next')}</Button>
    </div>
    <div style={{ height: 10 }} />
    <Button onClick={() => exercisePicker(ex => exConfigSheet(ex, null, cfg => update(s => {
      const full = { ...cfg, id: ex.id }
      const plan = nextPrescription(s, full, s.routines.find(r => r.id === s.active.routineId))
      s.active.entries.push({ id: ex.id, target: { ...cfg }, plan, sets: applyPrescription(buildSets(s, full), plan, full) })
      s.active.cur = s.active.entries.length - 1
    }), null, S.routines.find(r => r.id === A.routineId)))} icon="plus">{t('Add exercise')}</Button>
    <div style={{ height: 40 }} />
  </div>
}

export default function Workout() {
  const active = useStore(s => s.S.active)
  return active ? <ActiveWorkout /> : <StartChooser />
}
