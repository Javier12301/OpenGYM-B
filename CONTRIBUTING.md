# Contributing

Read `AGENTS.md` (commands, safety rules) and `docs/OPENGYM_B_IMPLEMENTATION.md` (current phase,
decisions, handoff) first.

```
frontend/   the app: React + Vite + Zustand inside Capacitor (Android)
supabase/   Edge Functions (sync-pull, sync-push for old APKs) and DB tests
migrations/ SQL applied to Supabase, each with a down script in migrations/down/
media/      exercise data
```

- Bug fix = failing test first. `cd frontend && npm test && npm run test:e2e`; sync and RLS
  changes also `npm run test:db` against `supabase start`.
- Small commits on the phase branch; nothing reaches `master` or production without the owner.
- Tests use synthetic data only.
