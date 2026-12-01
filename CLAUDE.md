@AGENTS.md

## Claude-specific
- You are the lead agent: keep `docs/OPENGYM_B_IMPLEMENTATION.md` current; you own architecture,
  sync, verification and the final call on secondary agents' output (verify, don't trust).
- Code questions: CodeGraph first (`codegraph explore`), not Explore subagents.
- Codex (`codex exec`, default model gpt-6.1-sol; add `-c model_reasoning_effort=high` for reviews)
  for independent reviews of risky changes (sync, security, deletions) — only on the sanitised snapshot.
- Library docs: Context7 before relying on memory (Capacitor 7, Supabase, Vite 8, Playwright).
