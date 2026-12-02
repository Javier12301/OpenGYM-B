#!/usr/bin/env bash
# Builds a test copy of the app, installs it on the connected device/emulator beside the real
# app and, optionally, seeds it with a state snapshot so tests run against realistic data
# without touching any real account.
#   VARIANT=offline (default)  ch.duartesantos.opengym.offline -- no Supabase compiled in
#   VARIANT=local              ch.duartesantos.opengym.local   -- `supabase start` on this machine
#
#   scripts/android-test.sh                         # build + install
#   scripts/android-test.sh path/to/state.json      # build + install + seed + launch
#   SKIP_BUILD=1 scripts/android-test.sh state.json # only reseed (resets the test copy)
#
# Snapshots hold personal training data: keep them outside the repo.
# To take one from the real app (debug-signed install only):
#   adb exec-out run-as ch.duartesantos.opengym cat files/opengym-state.json > state.json
set -euo pipefail

cd "$(dirname "$0")/.."
VARIANT="${VARIANT:-offline}"
case "$VARIANT" in offline|local) ;; *) echo "VARIANT must be offline or local" >&2; exit 1;; esac
PKG="ch.duartesantos.opengym.$VARIANT"
SDK="${ANDROID_HOME:-${LOCALAPPDATA:-$HOME/AppData/Local}/Android/Sdk}"
ADB="$SDK/platform-tools/adb"
[ -x "$ADB" ] || [ -x "$ADB.exe" ] || ADB=adb
STATE="${1:-}"

if [ -z "${SKIP_BUILD:-}" ]; then
  npm run "build:$VARIANT"
  if [ -z "${JAVA_HOME:-}" ] && [ -d "/c/Program Files/Android/Android Studio/jbr" ]; then
    export JAVA_HOME="/c/Program Files/Android/Android Studio/jbr"   # Gradle 8 needs JDK 17-21
  fi
  (cd android && ANDROID_HOME="$SDK" ./gradlew assembleDebug -Pvariant="$VARIANT" --console=plain -q)
  "$ADB" install -r android/app/build/outputs/apk/debug/app-debug.apk
fi
if [ "$VARIANT" = local ]; then
  # The local variant talks to `supabase start` on 127.0.0.1:54321 of THIS machine.
  "$ADB" reverse tcp:54321 tcp:54321 >/dev/null
fi

if [ -n "$STATE" ]; then
  # Git Bash rewrites /data/... arguments into Windows paths; stop that, and hand adb a
  # native path for the local file instead.
  export MSYS_NO_PATHCONV=1
  command -v cygpath >/dev/null && STATE="$(cygpath -w "$STATE")"
  node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$STATE"
  "$ADB" shell am force-stop "$PKG"
  "$ADB" shell pm clear "$PKG" >/dev/null          # drop WebView localStorage so the file wins
  "$ADB" push "$STATE" /data/local/tmp/opengym-seed.json >/dev/null
  "$ADB" shell run-as "$PKG" mkdir -p files
  "$ADB" shell run-as "$PKG" cp /data/local/tmp/opengym-seed.json files/opengym-state.json
  "$ADB" shell rm /data/local/tmp/opengym-seed.json
  "$ADB" shell monkey -p "$PKG" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
  echo "Seeded $PKG from $STATE"
fi
