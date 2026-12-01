#!/usr/bin/env bash
# Build a sanitised copy of the repo for secondary agents (Codex, Orca, ...).
# No .git (no history, no old commits with personal data), only tracked files at HEAD,
# minus env files, keystores and personal data. Fails if anything forbidden slips through.
#
#   bash scripts/agent-snapshot.sh [dest]      # default: $TEMP/opengym-agent-snapshot
#
# Optional: AGENT_DIFF=<rev-range> also writes <dest>/REVIEW.diff (e.g. next..HEAD).
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
DEST="${1:-${TEMP:-/tmp}/opengym-agent-snapshot}"
rm -rf "$DEST"; mkdir -p "$DEST"

# media/ is 2.6k images the agents never need.
git archive HEAD -- . ':(exclude)media' | tar -x -C "$DEST"

# Belt and braces: drop anything that looks private even if it were tracked.
find "$DEST" \( -name '.env*' -o -name '*.jks' -o -name '*.keystore' -o -name 'keystore.properties' \
  -o -name 'workout_data.csv' -o -name 'plan-javier.json' -o -name '*.hevy.csv' \
  -o -name 'opengym-state*.json' -o -name 'google-services.json' \) -print -exec rm -rf {} +

if [ -n "${AGENT_DIFF:-}" ]; then git diff "$AGENT_DIFF" -- . ':(exclude)media' ':(exclude)scripts/agent-snapshot.sh' > "$DEST/REVIEW.diff"; fi

fail=0
check() { if [ -n "$1" ]; then echo "FORBIDDEN ($2):"; echo "$1" | head -5; fail=1; fi; }
check "$(find "$DEST" -name .git -o -name '_private-fixtures' -o -name '.env*')" "path"
# Real Supabase project ref / JWTs that are not the public local demo keys.
check "$(grep -rIlE '[a-z]{20}\.supabase\.co' "$DEST" --exclude-dir=node_modules || true)" "hosted Supabase URL"
check "$(grep -rIoE 'eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}' "$DEST" \
  | grep -vE 'supabase-demo|eyJpc3MiOiJzdXBhYmFzZS1kZW1v' || true)" "JWT"
check "$(grep -rIlE 'service_role_ke[y]|SUPABASE_SERVICE_ROLE_KE[Y]=[^ ]+|s[k]-[A-Za-z0-9]{20,}|BEGIN (RSA |EC )?PRIVATE KE[Y]' "$DEST" || true)" "secret"
OWNER_EMAIL="$(git config user.email || true)"
[ -n "$OWNER_EMAIL" ] && check "$(grep -rIl -F "$OWNER_EMAIL" "$DEST" || true)" "owner e-mail"

if [ "$fail" = 1 ]; then rm -rf "$DEST"; echo "snapshot refused"; exit 1; fi
echo "snapshot ok: $DEST ($(find "$DEST" -type f | wc -l) files)"
