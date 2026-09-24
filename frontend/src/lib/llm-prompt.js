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

// `current` is a routine in this same format (see routineToLlm): the prompt then asks for that
// routine back, changed, instead of a new plan.
export function llmPrompt(unit = 'kg', current = null) {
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
- Optional on any reps exercise:
    "superset": "A"          consecutive exercises with the same label are done back-to-back
                             (2 = superset/biserie, 3 = triserie). Use a new label per group.
    "alternatives": ["name"] exercises that can replace it when the equipment is busy.
- Per-set plans (warm-ups, top set, back-offs, pyramids): give "sets" as an ARRAY, one object per
  set in order, instead of a number. Each set may have "reps" or "repsMin"/"repsMax", "weight" and
  "warmup": true. Warm-ups are logged but never count as working volume.
    { "name": "barbell full squat", "sets": [
        { "warmup": true, "reps": 10, "weight": 40 },
        { "warmup": true, "reps": 5, "weight": 60 },
        { "repsMin": 6, "repsMax": 8, "weight": 100 },
        { "repsMin": 10, "repsMax": 12, "weight": 85 },
        { "repsMin": 10, "repsMax": 12, "weight": 85 } ] }
  Use a plain number for "sets" when every set is the same.
- Never invent an "id" field. Give the exercise NAME and OpenGYM resolves it.
- Prefer names from the catalogue below - those are guaranteed to resolve. Other names usually
  work too; anything unresolved is shown to the user before anything is imported.
- Do not include personal data, notes, or any field not listed above.

CATALOGUE (english | espanol)
${catalogText()}
${current ? editBlock(current) : ''}`
}

const editBlock = current => `
EDITING AN EXISTING ROUTINE
The user wants to change the routine below. Reply with the WHOLE routine - one entry in
"routines" - in the format above, keeping every exercise name exactly as it is written here.
- A field you leave out keeps its current value. null removes it: "alternatives": null,
  "superset": null, "sets": null (drops a per-set plan), "prog": null.
- Leave an exercise out to remove it. New exercises can go anywhere in the list.
- These optional fields may appear; keep them unless asked: "prog" (progression: "linear",
  "double", "greyskull" or "off"), "inc" (weight step), "bodyweight", "side" (reps per side).

CURRENT ROUTINE
${JSON.stringify(current, null, 1)}

What the user wants changed comes next.
`
