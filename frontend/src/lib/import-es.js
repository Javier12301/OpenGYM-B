// Spanish exercise names -> the dataset's English vocabulary.
//
// Hevy, Strong and FitNotes all export exercise names in the phone's language, and the
// bundled exercise dataset is English-only. A Spanish export therefore matched *nothing*:
// all 49 lifts in a real year of training landed as custom exercises with no muscle group
// and no animation, which in turn made the muscle-balance chart claim everything was legs.
//
// This translates the vocabulary rather than listing whole exercise names, so every one of
// the ~1400 dataset entries stays reachable instead of only the ones somebody aliased by
// hand. Order matters: the longest phrase has to win, so "press de banca inclinado" is
// listed above "press de banca". The connective is optional throughout — people type
// "press banca" and "extension triceps" as often as the full phrase.
const ES = [
  [/\bpeso muerto rumano\b/g, 'romanian deadlift'], [/\bpeso muerto\b/g, 'deadlift'],
  [/\bpress (?:de )?banca inclinado\b/g, 'incline bench press'],
  [/\bpress (?:de )?banca declinado\b/g, 'decline bench press'],
  [/\bpress (?:de )?banca\b/g, 'bench press'],
  [/\bpress (?:de )?hombros?\b/g, 'shoulder press'], [/\bpress militar\b/g, 'military press'],
  [/\bpress (?:de )?piernas?\b/g, 'leg press'], [/\bpress (?:de )?pecho\b/g, 'chest press'],
  [/\bpress frances\b/g, 'skull crusher'],
  [/\bjalon (?:al |de )?pecho\b/g, 'lat pulldown'], [/\bjalon\b/g, 'pulldown'],
  [/\bcurl (?:de )?biceps\b/g, 'biceps curl'], [/\bcurl martillo\b/g, 'hammer curl'],
  [/\bcurl predicador\b/g, 'preacher curl'], [/\bcurl (?:de )?piernas?\b/g, 'leg curl'],
  [/\bextension (?:de )?triceps\b/g, 'triceps extension'],
  [/\bextension (?:de )?piernas?\b/g, 'leg extension'],
  [/\belevacion(?:es)? lateral(?:es)?\b/g, 'lateral raise'],
  [/\belevacion (?:de )?gemelos\b/g, 'calf raise'],
  [/\bremo sentado\b/g, 'seated row'], [/\bremo inclinado\b/g, 'bent over row'],
  [/\bremo\b/g, 'row'],
  [/\bsentadilla bulgara\b/g, 'bulgarian split squat'], [/\bsentadillas?\b/g, 'squat'],
  [/\bzancadas?\b/g, 'lunge'], [/\bdominadas?\b/g, 'pull up'],
  [/\bfondos? (?:de )?triceps\b/g, 'triceps dip'], [/\bfondos?\b/g, 'dip'],
  [/\bflexiones?\b/g, 'push up'], [/\bplancha\b/g, 'plank'],
  [/\bpuente (?:de )?gluteos\b/g, 'glute bridge'],
  [/\b(?:empuje|impulso) (?:de )?cadera\b/g, 'hip thrust'],
  [/\baduccion (?:de )?caderas?\b/g, 'hip adduction'],
  [/\babduccion (?:de )?caderas?\b/g, 'hip abduction'],
  [/\btiron (?:a la )?cara\b/g, 'face pull'],
  [/\bcables? cruzados?\b/g, 'cable crossover'],
  [/\bsalto (?:a la )?cuerda\b/g, 'rope jump'], [/\bbicicleta (?:de )?aire\b/g, 'air bike'],
  [/\bencogimiento (?:de )?hombros\b/g, 'shrug'], [/\baperturas?\b/g, 'fly'],
  [/\babdominal(?:es)? cort[oa]s?\b/g, 'crunch'], [/\babdominal(?:es)?\b/g, 'abs'],
  [/\bpor encima de la cabeza\b/g, 'overhead'], [/\ba un brazo\b/g, 'one arm'],
  [/\bagarre cerrado\b/g, 'close grip'], [/\bagarre en v\b/g, 'v bar'], [/\bagarre\b/g, 'grip'],
  [/\bpeso corporal\b/g, 'body weight'], [/\bde pie\b/g, 'standing'],
  [/\bsentad[oa]s?\b/g, 'seated'], [/\b(?:acostad|tumbad)[oa]s?\b/g, 'lying'],
  [/\binclinad[oa]s?\b/g, 'incline'], [/\bdeclinad[oa]s?\b/g, 'decline'],
  [/\bmancuernas?\b/g, 'dumbbell'], [/\bbarras?\b/g, 'barbell'], [/\bpesa rusa\b/g, 'kettlebell'],
  [/\bpoleas?\b/g, 'cable'], [/\bmaquina\b/g, 'machine'], [/\bbanda\b/g, 'band'],
  [/\bcuerda\b/g, 'rope'],
  [/\bpiernas?\b/g, 'leg'], [/\bbrazos?\b/g, 'arm'], [/\bhombros?\b/g, 'shoulder'],
  [/\bpecho\b/g, 'chest'], [/\bespalda\b/g, 'back'], [/\bgluteos?\b/g, 'glute'],
  [/\bgemelos?\b/g, 'calf'], [/\bpantorrillas?\b/g, 'calf'], [/\bcaderas?\b/g, 'hip'],
  [/\bcuadriceps\b/g, 'quadriceps'], [/\bfemorales?\b/g, 'hamstring'],
  [/\bdorsales?\b/g, 'lat'], [/\bbiceps\b/g, 'biceps'], [/\btriceps\b/g, 'triceps'],
]

/**
 * Lower-cased name in, English gym vocabulary out.
 *
 * Accents are folded first and deliberately: the caller strips everything outside [a-z0-9],
 * which turned "jalón" into "jal n" and "tríceps" into "tr ceps" — so no accented Spanish
 * word could ever be matched, translated, or even compared. Folding is a no-op for names
 * that were already ASCII, so English imports are unaffected.
 */
export function esToEn(name) {
  let k = String(name || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  for (const [re, to] of ES) k = k.replace(re, to)
  return k
}

// Body part for an exercise the dataset does not have, inferred from the name itself.
//
// The old fallback was a flat 'upper legs', which is how a Spanish import ended up claiming
// that a bench press, a lat pulldown and a triceps extension were all leg work — and the
// muscle-balance chart reported it as fact. Runs on the already-translated name, so it reads
// the same vocabulary for a Spanish export as for an English one. Returns '' rather than a
// guess when nothing matches: the custom-exercise editor already treats that as "unset", and
// an empty muscle group is honest where a wrong one is not.
const BP_WORDS = [
  ['cardio', ['bike', 'run', 'running', 'jump', 'rope', 'treadmill', 'elliptical', 'cardio', 'walk']],
  ['lower legs', ['calf', 'calves', 'soleus', 'gastrocnemius']],
  ['upper legs', ['leg', 'squat', 'lunge', 'glute', 'hamstring', 'quadriceps', 'thrust', 'bridge', 'hip', 'deadlift']],
  ['waist', ['abs', 'abdominal', 'crunch', 'plank', 'crunch', 'oblique', 'core', 'sit', 'raise-leg']],
  ['chest', ['chest', 'pec', 'bench', 'fly', 'crossover']],
  ['back', ['back', 'lat', 'row', 'pulldown', 'pullup', 'chin', 'shrug', 'face']],
  ['shoulders', ['shoulder', 'delt', 'lateral', 'overhead', 'press-military', 'rotacion', 'rotaciones']],
  ['upper arms', ['biceps', 'triceps', 'curl', 'arm', 'dip', 'skull']],
  ['lower arms', ['forearm', 'wrist', 'grip']],
  ['neck', ['neck']],
]

export function guessBodyPart(translatedName) {
  const words = new Set(String(translatedName || '').toLowerCase().split(/[^a-z]+/).filter(Boolean))
  for (const [bp, keys] of BP_WORDS) if (keys.some(k => words.has(k))) return bp
  return ''
}
