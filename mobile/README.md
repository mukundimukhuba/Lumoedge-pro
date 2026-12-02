# Lumo Edge Pro (Expo — web + Android)

Same Expo/React Native app that powers [lumoedgepro.vercel.app](https://lumoedgepro.vercel.app).
Android uses the production Vercel `/api/*` endpoints by default (auth, brokers/MT5, auto trade, chart scanner, licenses, mentors, email hooks).

`https://github.com/mukundimukhuba/Lumoedgeapp` is an empty placeholder — do **not** fork a second native stack; extend this `mobile/` app.

## Prerequisites

- Node 22+ (matches Expo SDK 58)
- From repo root or `mobile/`: `npm install` inside `mobile/`
- Optional local API: root `npm run brokers:dev` → `http://127.0.0.1:8787`
- Android: Expo Go **or** Android Studio emulator / device + JDK for `expo run:android` / EAS

## Run (Expo)

```bash
cd mobile
npm install
npx expo start
```

| Target | How |
|--------|-----|
| Web | Press `w` (or `npx expo start --web`) |
| Android (Expo Go) | Press `a`, or scan QR with Expo Go |
| Android emulator | Start an AVD, then press `a` |

### Point Android at local APIs (optional)

By default native apps call **https://lumoedgepro.vercel.app**. For local brokers-dev:

```bash
# Emulator → host loopback
EXPO_PUBLIC_API_ROOT=http://10.0.2.2:8787 npx expo start --android

# Physical device on same LAN — use your machine LAN IP
EXPO_PUBLIC_API_ROOT=http://192.168.x.x:8787 npx expo start --android
```

Also run `npm run brokers:dev` from the repo root.

### Supabase (optional for portal)

Build-time: set `SUPABASE_URL` + `SUPABASE_ANON_KEY` (or `EXPO_PUBLIC_*`) before `expo start` / EAS.
If missing, the app hydrates anon config from `GET /api/public-config` on the API root (same as web).

Never put service-role keys in the client.

## Android Studio / local native build

Generate the `android/` project (Continuous Native Generation — do not hand-edit it long-term):

```bash
cd mobile
npx expo prebuild --platform android
npx expo run:android
```

Or open `mobile/android` in Android Studio after `prebuild` and Run ▶.

Package id: `com.lumoedge.pro` (see `app.json`).

## EAS Build (APK / Play Store bundle)

```bash
cd mobile
npx eas-cli@latest login          # once
npx eas-cli@latest build:configure  # if eas.json missing (already present)
npx eas-cli@latest build --platform android --profile preview     # installable APK
npx eas-cli@latest build --platform android --profile production  # AAB for Play Store
```

Profiles live in `eas.json` (`development` / `preview` APK / `production` AAB).

Play Store upload still needs a Google Play Developer account + signing credentials (EAS can generate a keystore). That is outside this repo.

## Screens (website parity)

| Flow | Route / UI |
|------|------------|
| Access gate + Cape Pulse checkout | Home before license |
| License activate | After payment approved |
| EA Control (Start / Stop / Remove) | `/` |
| Quotes + Auto Trade | `/quotes` |
| Chart Scanner | `/chart-scanner` |
| Connect broker (MT5) | `/connect-broker` |
| Mentors Portal | Triple-tap logo → `/portal` |

## Proofs

```bash
# from repo root
node scripts/test-android-api-root.js
node scripts/test-autotrade-limit-android-scan.js
```
