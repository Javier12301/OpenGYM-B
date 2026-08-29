# Building the mobile app (Android / iOS)

openGym operates as a hybrid **Offline-First mobile application** (Capacitor 7):

| Feature | Behavior in Mobile (`VITE_MOBILE=1`) |
|---|---|
| **Execution** | Natively on Android (APK) / iOS (Capacitor shell) |
| **Accounts** | Instant offline guest mode; optional Google OAuth (PKCE) for cloud backup |
| **Local Data** | Private app storage (`opengym-state.json`) + SQLite sync metadata (`@capacitor-community/sqlite`) |
| **Cloud Sync** | Snapshot push/pull to Supabase PostgreSQL when internet is available |
| **Reminders** | Native local notifications (`@capacitor/local-notifications`), no server involved |
| **Rest timer** | Native countdown notification, exact-alarm haptic cues and a floating bubble — see [Rest timer](#rest-timer) |
| **Media** | Loaded on-demand from jsDelivr CDN (~140MB images & videos) |

State is mirrored into `opengym-state.json`; SQLite (`sync_meta`) only tracks the last pull timestamp and a dirty flag. The app works 100% offline without network dependencies.

For the complete architectural and operational guide, see **[docs/SERVERLESS_GUIDE.md](SERVERLESS_GUIDE.md)**.

---

## Prerequisites

- Node 20+
- **Android:** Android Studio (bundles the SDK Platform & Build Tools). **compileSdk 36** and **AGP 8.9.1** are required by `androidx.core:core:1.17.0`, which supplies the Android 16 Live Update APIs. `targetSdk` stays at 35.
  **Java JDK 21 for Gradle.** Newer JDKs are rejected by the Gradle toolchain, so if the system default is above 21, point Gradle at the JDK bundled with Android Studio:
  ```sh
  JAVA_HOME="C:/Program Files/Android/Android Studio/jbr" ./gradlew assembleDebug
  ```
- **iOS:** a Mac with Xcode 15+ and CocoaPods (`brew install cocoapods`).

---

## Build & Run

```sh
cd frontend
npm install
npm run build:mobile        # Builds mobile bundle + runs `cap sync`

npx cap open android        # Opens Android Studio → Run on device/emulator
npx cap open ios            # Opens Xcode (Mac only)
```

`npm run build:mobile` bakes the jsDelivr CDN URLs into the bundle and copies the assets into native projects.

---

## Android APK Compilation & Signing

```sh
# 1. Build mobile bundle
cd frontend && npm run build:mobile

# 2. Build release APK
cd android && ./gradlew assembleRelease
# Output: android/app/build/outputs/apk/release/app-release-unsigned.apk

# 3. Create a keystore (one-time only - KEEP THIS FILE SAFE)
keytool -genkeypair -v -keystore opengym-release.keystore -alias opengym -keyalg RSA -keysize 2048 -validity 10000

# 4. Align & sign APK (tools in $ANDROID_HOME/build-tools/<version>/)
zipalign -v -p 4 app/build/outputs/apk/release/app-release-unsigned.apk opengym-aligned.apk
apksigner sign --ks opengym-release.keystore --ks-key-alias opengym --out openGym-v1.2.apk opengym-aligned.apk

# 5. Verify signature
apksigner verify --verbose openGym-v1.2.apk
```

---

## Rest timer

The rest countdown between sets runs natively, because the web layer cannot. The timer used to
live entirely in a `setInterval` inside the WebView, and Android freezes that WebView the moment
another app comes to the front — so the "rest is over" alert never fired in the one situation it
was written for: the phone in a pocket, or a message being answered between sets.

Four Android classes carry it, all under `frontend/android/app/src/main/java/ch/duartesantos/opengym/`:

| Class | Responsibility |
|---|---|
| `RestTimerPlugin` | The Capacitor bridge. `start` / `stop` / `get`, the overlay-permission surface, and foreground tracking. |
| `RestTimerCore` | Everything that must survive with no app process alive: stored state, the notification, the alarms, vibration. |
| `RestTimerReceiver` | The single `BroadcastReceiver` behind the three cue alarms and the three notification buttons. |
| `RestBubbleService` | The floating overlay bubble. |

### No foreground service

There is none, and none is needed. The countdown itself is rendered by Android from `endsAt`
(`setUsesChronometer` + `setChronometerCountDown`), so no process has to be alive to make the
number move. The alerts are three exact `AlarmManager` alarms — 30s left, 10s left, and the
finish — which fire whether the process is frozen, killed, or the phone is dozing. A foreground
service would add a `specialUse` type and a Play Console justification for no gain in
reliability.

The consequence is that **no state may live in a static field**. A receiver woken by an alarm can
land in a process Android created milliseconds earlier, where nothing a previous process set
still exists, so `RestTimerCore` keeps `endsAt`, `total`, `label`, `nextLabel` and `sound` in
`SharedPreferences`.

### Alerts

Cues vibrate at 30s and 10s remaining; the finish vibrates and posts a separate alert
notification on an `IMPORTANCE_HIGH` channel. The sound rides on that channel rather than a
`MediaPlayer`, so it obeys Do Not Disturb, the notification volume, and whatever is plugged in.

Vibration is emitted with an explicit `USAGE_ALARM` (`VibrationAttributes` on API 33+,
`AudioAttributes` below). Without it the platform files the effect under `USAGE_UNKNOWN`, which
rides the touch-feedback intensity slider and is suppressed outright by some OEM profiles — the
alarm fires and the phone stays still.

With the app on screen the final alert is skipped, because the web layer already beeps for that
same moment. The 30s and 10s cues have no web equivalent and always fire.

### Live Update (Android 16)

The notification requests promotion with `setRequestPromotedOngoing(true)` and
`POST_PROMOTED_NOTIFICATIONS`, which moves it to the top of the shade and puts a chip beside the
clock. Three requirements are easy to break by accident:

- **No `setColorized(true)`** — a colorized notification is disqualified from promotion.
- **No `setSilent(true)`** — `NotificationCompat` implements it by placing the notification in a
  silent notification *group*, and a group child cannot be promoted. Silence comes from the
  channel instead, which has no sound and no vibration.
- **No custom `RemoteViews`** — which is why the countdown ring in the design mockups lives in
  the bubble and not in the notification.

`setShortCriticalText` is deliberately unset: leaving it out is what makes the chip render the
ticking chronometer rather than a string frozen at post time.

There is no progress bar. Android never animates one — it shows what the last post drew — so a
bar would sit at 0% for the first minute of a 90-second rest. Keeping it truthful means
republishing every second, which is the exact cost the system-rendered chronometer exists to
avoid.

### Floating bubble

`RestBubbleService` draws a draggable pill (`TYPE_APPLICATION_OVERLAY`) with a countdown ring,
the clock, and −15s / +15s. It appears when the app is backgrounded during a rest and closes when
the app returns or the rest ends. Its buttons broadcast to `RestTimerReceiver`; `RestTimerCore.shift()`
remains the only owner of the deadline.

**The `SYSTEM_ALERT_WINDOW` permission is the setting.** Nothing is persisted in the store,
because a stored flag could only ever disagree with what the system will allow. The Settings
switch reads `overlayStatus()` and re-reads it on app resume, since Android's "display over other
apps" screen reports no result. Turning the bubble off means revoking the permission.

### Reconciliation

Tapping −15s on the notification while the WebView is frozen changes the deadline the store knows
nothing about. On resume, `useUI.syncRest()` reads the native deadline and adopts it when the two
differ by more than 1500 ms (below that it is clock jitter, not an edit).

### Permissions

| Permission | Why |
|---|---|
| `POST_NOTIFICATIONS` | The countdown notification and the finish alert |
| `VIBRATE` | The 30s / 10s cues and the finish |
| `USE_EXACT_ALARM` | Cues must land on the second; granted outright to timer apps, so it never sends the user to Settings. `SCHEDULE_EXACT_ALARM` is the pre-Android-13 fallback |
| `POST_PROMOTED_NOTIFICATIONS` | Live Update promotion on Android 16+ |
| `SYSTEM_ALERT_WINDOW` | The floating bubble. Opt-in, requested from Settings, never mid-workout |

---

## Deep Link Configuration (Google OAuth)

The Android app handles `opengym://auth/callback` defined in `android/app/src/main/AndroidManifest.xml`:

```xml
<intent-filter>
    <action android:name="android.intent.action.VIEW" />
    <category android:name="android.intent.category.DEFAULT" />
    <category android:name="android.intent.category.BROWSABLE" />
    <data android:scheme="opengym" android:host="auth" android:pathPrefix="/callback" />
</intent-filter>
```
