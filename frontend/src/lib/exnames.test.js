// Fase 2.5: exercise names in the UI language; the English name stays canonical.
import { describe, it, expect, afterAll } from 'vitest'
import { setLang, exName } from './i18n.js'
import { EXIDX } from './exercises.js'
import { matchesExerciseQuery } from './search.js'

afterAll(() => setLang('en'))

describe('exName', () => {
  it('shows the Spanish name in Spanish and the English one in English', async () => {
    await setLang('es')
    expect(exName(EXIDX['0025'])).toBe('Press de banca con barra')
    await setLang('en')
    expect(exName(EXIDX['0025'])).toBe(EXIDX['0025'].n.charAt(0).toUpperCase() + EXIDX['0025'].n.slice(1))
  })

  it('keeps a custom exercise exactly as its owner named it', async () => {
    await setLang('es')
    expect(exName({ id: '0025', n: 'Mi press', custom: true })).toBe('Mi press')
  })

  it('search finds an exercise by either name, and follows a language switch', async () => {
    await setLang('es')
    const ex = EXIDX['2330']
    expect(matchesExerciseQuery(ex, 'jalón recorrido completo')).toBe(true)
    expect(matchesExerciseQuery(ex, ex.n)).toBe(true)
    await setLang('en')
    expect(matchesExerciseQuery(ex, ex.n)).toBe(true)
  })
})
