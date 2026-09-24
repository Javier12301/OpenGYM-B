// The prompt a user copies into any LLM so it can write them a plan OpenGYM can import.
//
// Deliberately self-contained and deliberately offline: no API is called, no key is asked for
// and nothing leaves the device. The whole integration is copy out, paste back — which also
// means it works with whatever model the user already pays for.
//
// The catalogue embedded here is the curated ~150 (see llm-catalog.js), never the ~1300-entry
// dataset: the point of a prompt is that it fits in one. Names outside the list still work —
// the importer resolves them, and whatever it cannot resolve is asked about in the preview
// rather than guessed at.
import { catalogText } from './llm-catalog.js'

export function llmPrompt(unit = 'kg') {
  return `You are writing a strength-training plan for the OpenGYM app.

Reply with ONE JSON object and nothing else - no explanation, no markdown fence.

FORMAT
{
  "opengym_routine": 1,
  "unit": "${unit}",
  "routines": [
    {
      "name": "Monday - Chest & Triceps",
      "days": [1],
      "exercises": [
        { "name": "barbell bench press", "sets": 4, "repsMin": 8, "repsMax": 12, "weight": 60 }
      ]
    }
  ]
}

RULES
- "unit" is "${unit}". Every weight you write is in ${unit}.
- "days" is optional: 0=Sunday, 1=Monday ... 6=Saturday. Leave it out if the user did not ask
  for a specific weekly split.
- Exercise objects:
    reps work   { "name", "sets", "repsMin", "repsMax", "weight" }
                Use repsMin/repsMax for a range such as 8-12. For a single target set both to
                the same number, or send only "reps". "weight": 0 means bodyweight.
    timed hold  { "name", "mode": "time", "sets", "seconds" }
    cardio      { "name", "mode": "cardio", "minutes", "speed" }
- Never invent an "id" field. Give the exercise NAME and OpenGYM resolves it.
- Prefer names from the catalogue below - those are guaranteed to resolve. Other names usually
  work too; anything unresolved is shown to the user before anything is imported.
- Do not include personal data, notes, or any field not listed above.

CATALOGUE (english | espanol)
${catalogText()}
`
}
