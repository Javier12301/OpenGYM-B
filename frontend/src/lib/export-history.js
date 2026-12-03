import { fmtNum, isoOf } from './format.js'
import { exOr } from './exercises.js'
import { fmtSec, isBw, modeOf, setResultOf, setTypeOf, setNumbers, dropsOf } from './history.js'

const listOf = value => Array.isArray(value) ? value : []
const unitOf = S => S && S.unit === 'lb' ? 'lb' : 'kg'
const dateOK = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T12:00:00')
  return !Number.isNaN(date.getTime()) && isoOf(date) === value
}
const rangeOK = range => !!range && dateOK(range.from) && dateOK(range.to) && range.from <= range.to
const currentDate = today => today instanceof Date && !Number.isNaN(today.getTime()) ? new Date(today) : new Date()
const fallbackRange = today => {
  const end = currentDate(today)
  const start = new Date(end)
  start.setDate(start.getDate() - 29)
  return { from: isoOf(start), to: isoOf(end) }
}
const tailOf = set => {
  const result = setResultOf(set)
  return result !== 'completed' ? ` [${result}]` : (setTypeOf(set) === 'warmup' ? ' [warmup]' : '')
}
const valueOf = (set, key) => set && set[key] != null ? fmtNum(set[key]) : ''
const csvField = value => {
  const text = String(value ?? '')
  return /[",\n\r]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text
}

export const periodRange = (period, custom = {}, today = new Date()) => {
  if (period === 'custom' && rangeOK(custom)) return { from: custom.from, to: custom.to }
  const fallback = fallbackRange(today)
  if (period !== 'month' && period !== '3m') return fallback
  const end = currentDate(today)
  const start = new Date(end.getFullYear(), end.getMonth(), 1, 12)
  if (period === '3m') start.setMonth(start.getMonth() - 2)
  return { from: isoOf(start), to: isoOf(end) }
}

export const selectWorkouts = (S, range) => {
  if (!rangeOK(range)) return []
  return listOf(S && S.workouts)
    .filter(workout => workout && typeof workout.d === 'string' && workout.d >= range.from && workout.d <= range.to)
    .sort((a, b) => a.d.localeCompare(b.d))
}

const cfgOf = entry => ({ ...((entry && entry.target) || {}), id: entry && entry.id })

const setValues = (entry, set, unit) => {
  const mode = modeOf(cfgOf(entry))
  const type = setTypeOf(set)
  const result = setResultOf(set)
  const base = [type, result]
  if (mode === 'cardio') return [...base, '', unit, '', '', '', '', valueOf(set, 'min'), valueOf(set, 'speed'), '']
  if (mode === 'time') return [...base, valueOf(set, 'w'), unit, '', valueOf(set, 'rir'), valueOf(set, 'rpe'), valueOf(set, 'sec'), '', '', '']
  return [...base, valueOf(set, 'w'), unit, valueOf(set, 'r'), valueOf(set, 'rir'), valueOf(set, 'rpe'), '', '', '', dropsCell(set)]
}
// Drops go in one trailing column ("80x4;70x4") rather than rows of their own, so a re-import
// never reads a drop as a working set.
const dropsCell = set => dropsOf(set).map(d => `${valueOf(d, 'w') || 0}x${valueOf(d, 'r') || 0}`).join(';')

export const toCSV = (S, workouts) => {
  const unit = unitOf(S)
  const rows = [['date', 'workout', 'exercise', 'set', 'setType', 'result', 'weight', 'unit', 'reps', 'rir', 'rpe', 'seconds', 'minutes', 'speed', 'drops']]
  listOf(workouts).forEach(workout => {
    listOf(workout && workout.entries).forEach(entry => {
      // Numbered as on screen: warm-ups are "W", working sets count 1, 2, 3 on their own.
      const done = listOf(entry && entry.sets).filter(set => set && set.done)
      const nums = setNumbers(done)
      done.forEach((set, index) => {
        rows.push([workout && workout.d, workout && workout.name, exOr(entry && entry.id).n, nums[index], ...setValues(entry, set, unit)])
      })
    })
  })
  return rows.map(row => row.map(csvField).join(',')).join('\r\n')
}

const jsonSet = (entry, set, index, label) => {
  const mode = modeOf(cfgOf(entry))
  // `set` stays the numeric position (format v1 consumers); `label` is what the screen shows:
  // working sets numbered on their own (1, 2, 3), a warm-up "W".
  const out = { set: index + 1, label, setType: setTypeOf(set), result: setResultOf(set) }
  if (mode === 'cardio') {
    if (set && set.min != null) out.minutes = set.min
    if (set && set.speed != null) out.speed = set.speed
  } else if (mode === 'time') {
    if (set && set.w != null) out.weight = set.w
    if (set && set.sec != null) out.seconds = set.sec
  } else {
    if (set && set.w != null) out.weight = set.w
    if (set && set.r != null) out.reps = set.r
    const drops = dropsOf(set)
    if (drops.length) out.drops = drops.map(d => ({ weight: d.w || 0, reps: d.r || 0 }))
  }
  if (set && set.rir != null) out.rir = set.rir
  if (set && set.rpe != null) out.rpe = set.rpe
  return out
}

export const toJSON = (S, workouts, range) => ({
  opengym_history: 1,
  unit: unitOf(S),
  period: rangeOK(range) ? { from: range.from, to: range.to } : null,
  workouts: listOf(workouts).filter(Boolean).map(workout => {
    const out = {
      date: workout.d || '',
      name: workout.name || '',
      exercises: listOf(workout.entries).filter(Boolean).map(entry => ({
        exerciseId: entry.id || '',
        name: exOr(entry.id).n,
        sets: (done => setNumbers(done).map((label, i) => jsonSet(entry, done[i], i, label)))(listOf(entry.sets).filter(set => set && set.done))
      }))
    }
    const duration = Number(workout.end) - Number(workout.start)
    if (Number.isFinite(duration) && duration >= 0) out.durationSec = Math.round(duration / 1000)
    return out
  })
})

const dropsMd = (set, unit, sign) => dropsOf(set).map(d => ` ↓ ${sign}${valueOf(d, 'w')}${unit} × ${valueOf(d, 'r')}`).join('')
const markdownSet = (entry, set, unit) => {
  const mode = modeOf(cfgOf(entry))
  if (mode === 'cardio') return `${valueOf(set, 'min')} min @ ${valueOf(set, 'speed')} km/h` + tailOf(set)
  if (mode === 'time') return fmtSec(set && set.sec) + tailOf(set)
  const reps = valueOf(set, 'r')
  if (isBw(cfgOf(entry))) {
    const added = set && Number(set.w) > 0 ? '+' + valueOf(set, 'w') + unit + ' × ' : ''
    return added + reps + dropsMd(set, unit, '+') + tailOf(set)
  }
  return `${valueOf(set, 'w')}${unit} × ${reps}` + dropsMd(set, unit, '') + tailOf(set)
}

export const toMarkdown = (S, workouts, range) => {
  const lines = ['# OpenGYM training history', '', 'Unit: ' + unitOf(S), 'Period: ' + (rangeOK(range) ? range.from + ' to ' + range.to : '')]
  listOf(workouts).forEach(workout => {
    const exercises = listOf(workout && workout.entries).map(entry => ({
      name: exOr(entry && entry.id).n,
      sets: listOf(entry && entry.sets).filter(set => set && set.done).map(set => markdownSet(entry, set, unitOf(S)))
    })).filter(entry => entry.sets.length)
    if (!exercises.length) return
    lines.push('', '## ' + (workout.d || '') + ' — ' + (workout.name || ''))
    exercises.forEach(entry => {
      lines.push('', entry.name)
      entry.sets.forEach(set => lines.push('- ' + set))
    })
  })
  return lines.join('\n')
}
