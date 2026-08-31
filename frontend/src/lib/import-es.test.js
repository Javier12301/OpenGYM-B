import { describe, it, expect } from 'vitest'
import { esToEn, guessBodyPart } from './import-es.js'
import { matchExercise } from './import-csv.js'
import { EXIDX } from './exercises.js'

// A Spanish Hevy export used to match nothing at all: the dataset is English-only, and the
// name normaliser stripped accents into spaces, so "jalón" never even survived as a word.
describe('Spanish exercise names', () => {
  it('folds accents instead of shredding the word', () => {
    expect(esToEn('jalon')).toContain('pulldown')
    expect(esToEn('jalón')).toContain('pulldown')
    expect(esToEn('tríceps')).toContain('triceps')
  })

  it('resolves the lifts a Spanish export actually writes', () => {
    const cases = {
      'Press de Banca (Barra)': 'bench press',
      'Press de Banca Inclinado (Mancuerna)': 'incline',
      'Sentadilla (Barra)': 'squat',
      'Peso Muerto Rumano (Barra)': 'deadlift',
      'Jalón al Pecho (Cable)': 'pulldown',
      'Remo Sentado con Cable': 'row',
      'Curl de Bíceps (Mancuerna)': 'curl',
      'Elevacion Laterales (Mancuerna)': 'lateral raise',
      'Elevación Lateral a un Brazo (Cable)': 'lateral raise',
      'Extensión de Tríceps (Cable)': 'triceps',
      'Dominada': 'pull',   // the dataset spells it "pull-up"
    }
    for (const [es, expected] of Object.entries(cases)) {
      const id = matchExercise(es)
      expect(id, `no match for ${es}`).toBeTruthy()
      expect(EXIDX[id].n.toLowerCase(), `wrong match for ${es}`).toContain(expected)
    }
  })

  it('leaves English imports alone', () => {
    expect(matchExercise('Bench Press (Barbell)')).toBe('0025')
    expect(matchExercise('Lat Pulldown')).toBe('2330')
  })

  it('refuses to guess when the dataset genuinely lacks the exercise', () => {
    // No face pull, bulgarian split squat or pendulum squat exists in the bundled dataset —
    // inventing a near-miss would file real training under the wrong lift.
    for (const n of ['Tirón a la Cara', 'Sentadilla Búlgara', 'ESTIRAMIENTO DEL GATO'])
      expect(matchExercise(n), n).toBe(null)
  })

  it('infers a muscle group from the name rather than defaulting everything to legs', () => {
    expect(guessBodyPart(esToEn('rotacion hombros'))).toBe('shoulders')
    expect(guessBodyPart(esToEn('puente de gluteos'))).toBe('upper legs')
    expect(guessBodyPart(esToEn('tiron a la cara'))).toBe('back')
    expect(guessBodyPart(esToEn('estiramiento del gato'))).toBe('')   // honest blank, not a guess
  })
})
