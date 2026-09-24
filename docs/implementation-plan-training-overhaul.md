# Training overhaul — implementation notes

What the codebase actually looked like before this change, what moved, and what a future
change has to know. Written against the code, not against the proposal: five of the
proposal's premises turned out not to match the implementation, and those are called out
below because each one changed the work.

---

## 1. The model as it stood

```
Routine (S.routines[])
  └── routine exercise  { id, sets, reps, weight, mode, sg, prog, inc, repsMin, repsMax }
        │
        │  beginWorkout()            sheets.jsx:880
        ▼
S.active { id, d, start, routineId, name, bw, cur, entries[] }
  └── entry { id, sg, target:{...cfg}, plan, sets[], topW, asked }
        │
        │  doFinishWorkout()         sheets.jsx:1011
        ▼
S.workouts[] { id, d, start, end, routineId, name, bw, vol, prs[], entries[] }
        │
        ├── history.js      lastEntryFor / bestWeightFor / workoutVolume
        ├── progression.js  sessionsFor -> readSession -> nextPrescription
        ├── onerm.js        estimate1RM / is1RMRecord
        │
        ├── localStorage `gym_state_v1`     (whole S, `active` included)
        ├── native file mirror on mobile    (mobile.js, whole S)
        └── Supabase
              ├── user_state.state_json  = whole S MINUS `active`   <- everything rides here
              └── normalized tables      = decomposed by sync-push  <- admin / reporting only
```

**Correction 1 — the session logic is not in the store.** `beginWorkout` and
`doFinishWorkout` live in `frontend/src/sheets.jsx`, not `useStore.js`. The store is thin:
`update(mut)`, persist, schedule sync. Anything touching the session shape is a `sheets.jsx`
plus `views/Workout.jsx` change.

**Correction 2 — `state_json` carries all of `S`.** `buildPushBody` (`lib/sync.js:41`)
destructures `active` off and sends the rest verbatim. So every field added in this change
(`plans`, `alternatives`, `setType`, `result`, `repsMin`) synced with **no** migration at all.
The SQL migrations exist so the *normalized* tables stay a faithful picture for admin and
reporting — not because the feature needs them.

---

## 2. Files changed

| Area | Files |
|---|---|
| Search | **`lib/search.js`** (new), `views/Library.jsx`, `sheets.jsx`, `lib/plan-share.js`, `lib/import-es.js` |
| Sheets / modals | `components/Modals.jsx` (Esc), `sheets.jsx` (bwSheet lock) |
| Session UX | `views/Workout.jsx` (rest, nav bar, PR trophy, swap button), `index.css` |
| Rep ranges & set class | `lib/history.js`, `lib/progression.js`, `lib/onerm.js`, `sheets.jsx` |
| Alternatives | `sheets.jsx`, `views/Workout.jsx`, `lib/plan-share.js` |
| Plans | **`lib/plans.js`** (new), `store/useStore.js`, `lib/history.js`, `views/Plan.jsx`, `views/RoutineEdit.jsx`, `sheets.jsx` |
| Export | **`lib/export-history.js`** (new), `views/Stats.jsx` |
| LLM import | `lib/plan-share.js`, **`lib/llm-prompt.js`**, **`lib/llm-catalog.js`** (both new), `sheets.jsx` |
| Persistence | `lib/sync.js`, `supabase/functions/sync-push/index.ts`, `migrations/002`, `migrations/003` |
| i18n | `lib/i18n.js`, `locales/es.js`, `scripts/check-locales.mjs`, 18 locale/instr files deleted |
| Controls | `components/ui.jsx` (Switch/Stepper now forward props) |

---

## 3. Migrations

`002_training_extensions.sql` — `workout_sets.set_type` / `result`,
`routine_exercises.reps_min` / `reps_max` / `alternatives`,
`workout_entries.planned_exercise_id` / `substituted`, plus a partial index on
non-ordinary sets. Every column is nullable or defaulted to reproduce today's meaning, so
**no backfill is required**.

`003_plans.sql` — `user_settings.plans` (JSONB) and `active_plan_id`. Stored as a document
next to `week_schedule` and `day_overrides`, which are already JSONB on the same table; a
`plans` table would have added joins to every settings read and bought nothing.

There is no migration runner in this project. `001` was applied by hand; `002` and `003` were
applied through the Supabase MCP and the files are kept in `migrations/` as the record.

**Correction 3 — the normalized layer was already broken.** Before this change,
`sync-push/index.ts` used `entry.id` (an exercise id like `"0025"`) as the UUID primary key of
`workout_entries`, and read three fields the client has never sent: `entry.exerciseId`,
`ex.policy` and `s.cardio_min` / `s.cardio_speed`. The client sends `entry.id`, `ex.prog`,
`s.min` / `s.speed`. Fixed and redeployed before the new columns were added, because adding
columns to a mapping that does not run is not worth anything.

---

## 4. Backward compatibility

Nothing about an existing install needs a manual step.

- **Set classification.** `setType`/`result` are absent on every set ever logged, and absent
  reads as `working`/`completed` (`setTypeOf`, `setResultOf`). Volume, records and progression
  produce identical numbers for legacy data — there are explicit tests for exactly that.
- **Rep ranges.** `repRange(cfg)` normalises three shapes: `{reps}` (legacy, a range of one),
  `{reps, repsMin}` (what the double-progression policy already wrote) and `{repsMin, repsMax}`
  (imports). `reps` remains the **top** of the range everywhere.
- **Plans.** `migratePlans` runs on load and on every persist. It is idempotent, never throws
  and never deletes `S.week` — that field is still written on every persist, mirroring the
  active plan, so the reminder scheduler, the sync payload, the printable plan and the home
  screen were not touched at all.
- **Substitutions.** `plannedId` is additive provenance. `entry.id` is, as before, the exercise
  actually performed, which is why history, records and progression attribute correctly with no
  changes to how they read.

---

## 5. Risks and open items

1. **`bestWeightFor` reads `topW`.** `topW` is now computed from PR-eligible sets only. Rows
   written before this change may carry a `topW` derived from a set that would now be excluded.
   Harmless (a warm-up is lighter than the working set) but worth knowing.
2. **Normalized rows written by the broken mapping are orphaned.** They were keyed by a
   malformed primary key. `state_json` is the source of truth, so nothing was lost; the stale
   rows are simply not reachable by the new keys.
3. **Live multi-device sync was not exercised end to end.** It needs a signed-in account. The
   payload shape, the conflict/dedup rules and the "never adopt a server `active`" rule are
   covered by `lib/sync.test.js`; the round trip against the real project is a manual check.
4. **Spanish names in `llm-catalog.js` are not all resolvable by `matchExercise`.** By design:
   the catalogue's job is to make the model emit the *English* canonical name, and the import
   preview catches anything unresolved. The search box handles Spanish separately, through
   `esToEn`.
5. **`llm-catalog.js` is a hand-curated 150 entries.** If the exercise dataset is ever
   regenerated, re-run the resolution check — every `n` must still resolve.

---

## 6. Order the work was done in

Investigation → search + weigh-in (P0) → session UX → rep ranges + set classification →
normalized persistence fix + `002` → alternatives + immediate PR → plans + `003` →
history export → LLM import + preview + prompt → Spanish search + i18n reduction →
builds and UI verification.

Each block was integrated and tested before the next one started. The i18n reduction was left
until last on purpose: it deletes eighteen files, and doing it earlier would have buried every
real regression in that diff.
