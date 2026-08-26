# Building the mobile app (Android / iOS)

openGym operates as a hybrid **Offline-First mobile application** (Capacitor 7):

| Feature | Behavior in Mobile (`VITE_MOBILE=1`) |
|---|---|
| **Execution** | Natively on Android (APK) / iOS (Capacitor shell) |
| **Accounts** | Instant offline guest mode; optional Google OAuth (PKCE) for cloud backup |
| **Local Data** | Private app storage (`opengym-state.json`) + SQLite queue (`@capacitor-community/sqlite`) |
| **Cloud Sync** | Delta push/pull to Supabase PostgreSQL when internet is available |
| **Reminders** | Native local notifications (`@capacitor/local-notifications`), no server involved |
| **Media** | Loaded on-demand from jsDelivr CDN (~140MB images & videos) |

State is mirrored into `opengym-state.json` and buffered in SQLite `sync_queue`. The app works 100% offline without network dependencies.

For the complete architectural and operational guide, see **[docs/SERVERLESS_GUIDE.md](SERVERLESS_GUIDE.md)**.

---

## Prerequisites

- Node 20+
- **Android:** Android Studio (bundles SDK Platform 34/35 & Build Tools). Java JDK 17/21 for Gradle.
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
