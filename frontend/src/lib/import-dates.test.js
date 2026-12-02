import { describe, it, expect } from 'vitest'
import { parseWhen, parseWorkoutCSV } from './import-csv.js'

// Hevy writes the month name in the phone's language. A Spanish export skipped every row
// silently, so the whole file imported as zero workouts with no error to explain it.
describe('parseWhen across export locales', () => {
  it('reads the English months Hevy and Strong write', () => {
    expect(parseWhen('22 Dec 2025, 08:00').d).toBe('2025-12-22')
    expect(parseWhen('Aug 28, 2026').d).toBe('2026-08-28')
  })

  it('reads the Spanish months a Spanish-language Hevy export writes', () => {
    expect(parseWhen('28 ago 2026, 18:46').d).toBe('2026-08-28')
    expect(parseWhen('7 ene 2026, 09:00').d).toBe('2026-01-07')
    expect(parseWhen('20 abr 2026, 16:14').d).toBe('2026-04-20')
    expect(parseWhen('31 dic 2025').d).toBe('2025-12-31')
  })

  it('keeps the shared abbreviations pointing at the same month in both languages', () => {
    for (const m of ['feb', 'mar', 'may', 'jun', 'jul', 'sep', 'oct', 'nov'])
      expect(parseWhen(`5 ${m} 2026`).d).toBe(parseWhen(`5 ${m.toUpperCase()} 2026`).d)
  })

  it('still refuses a date it genuinely cannot read', () => {
    expect(parseWhen('vendredi dernier')).toBe(null)
    expect(parseWhen('')).toBe(null)
  })
})

const HEVY = 'title,start_time,end_time,exercise_title,set_index,set_type,weight_kg,reps,rpe'

describe('importing a Spanish Hevy export', () => {
  it('builds the workout instead of skipping every row', () => {
    const p = parseWorkoutCSV([HEVY,
      'Viernes - FULL,"28 ago 2026, 18:46","28 ago 2026, 19:33",Jalón al Pecho - Agarre Cerrado (Cable),0,warmup,20,12,',
      'Viernes - FULL,"28 ago 2026, 18:46","28 ago 2026, 19:33",Jalón al Pecho - Agarre Cerrado (Cable),1,normal,50,6,',
    ].join('\n'), { unit: 'kg' })
    expect(p.error).toBeUndefined()
    expect(p.workouts).toHaveLength(1)
    expect(p.workouts[0].d).toBe('2026-08-28')
    expect(p.skipped).toBe(0)
    expect(p.badDates).toBe(0)
  })

  it('reports unreadable dates so the caller can say why nothing imported', () => {
    const p = parseWorkoutCSV([HEVY,
      'Push,"le 28 août 2026","le 28 août 2026",Bench Press (Barbell),0,normal,60,10,',
    ].join('\n'), { unit: 'kg' })
    expect(p.workouts).toHaveLength(0)
    expect(p.badDates).toBe(1)
  })
})

describe('warm-ups in imported files (Fase 1.6)', () => {
  it('stay warm-ups: no volume, no top weight, numbered W', () => {
    const p = parseWorkoutCSV([HEVY,
      'Push,"28 ago 2026, 18:46","28 ago 2026, 19:33",Bench Press (Barbell),0,warmup,100,5,',
      'Push,"28 ago 2026, 18:46","28 ago 2026, 19:33",Bench Press (Barbell),1,normal,60,10,',
    ].join('\n'), { unit: 'kg' })
    const e = p.workouts[0].entries[0]
    expect(e.sets.map(s => s.setType || 'working')).toEqual(['warmup', 'working'])
    expect(p.workouts[0].vol).toBe(600)
    expect(e.topW).toBe(60)
  })
})
