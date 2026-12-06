# TV Mirror (Uni)

Mirrors a phone's screen and app audio to an LG webOS TV, with about 1 s delay. The TV's own
web browser plays the stream.

One TypeScript codebase (`src/`, written in the Uni subset) produces both apps:

| App | Built where | Output |
|---|---|---|
| Android (10+) | on the Windows PC, with Gradle | `android/app/build/outputs/apk/debug/app-debug.apk` |
| iPhone (iOS 16+) | GitHub Actions (macOS), on every push | artifact `TVMirror-ipa` → `TVMirror.ipa` |

Design: `docs/superpowers/specs/2026-12-06-tv-mirror-design.md`. Plan: `docs/superpowers/plans/2026-12-06-tv-mirror.md`.

## How it works

1. **Find the TV.** The phone sends a unicast SSDP `M-SEARCH` to every address of its /24 network. iOS needs a multicast entitlement for the usual SSDP multicast, which a free account cannot get. It then reads each answering device's UPnP description and keeps the last TV used, or else the first LG TV.
2. **Serve the TV page.** The phone runs a small web server on port 8090: `GET /` returns the page (`tv/player.html`), and `GET /ws` is a WebSocket.
3. **Pair and open.** The phone pairs with the TV over LG's control protocol (SSAP, a WebSocket on port 3000). The first time, the TV asks "allow this device?". Then the phone opens `http://<phone>:8090/` in the TV browser and "clicks" through the pointer socket, so the page can go full screen.
4. **Stream.** Video is H.264 in fragmented MP4, and audio is AAC in its own track, both into the page's Media Source Extensions.
   - The TV starts playing only with more than 3 s buffered, so every start begins with 4 s of black filler.
   - When the page says the filler is running out (`golive`), the live stream is spliced in, with timestamps that continue the filler.
   - After a stall the page asks for a refill. The lead grows and the bitrate drops; the bitrate climbs back after 10 s without trouble.

| Code | Where it lives |
|---|---|
| Shared, once in TS (`src/`) | `discovery.ts`, `http.ts`, `websocket.ts`, `ssap.ts`, `fmp4.ts`, `session.ts` (pure state machine), `mirror.ts` (runner), `screen.tsx` (UI), `filler.ts` / `page.ts` (generated) |
| Platform functions (`platform.ts` contract) | `platform.ios.tsx` (Network.framework), `platform.android.tsx` (java.net), `platform.web.tsx` (preview), `tools/node-platform.ts` (PC stand-in) |
| Native capture | `ios/Broadcast/` (ReplayKit, VideoToolbox, AVAudioConverter); `android/app/src/main/java/…` (MediaProjection service, MediaCodec) |

`uni build ios` writes `build/ios/Sources/TVMirror/*.swift`, and `uni build android` writes `build/android/com/tvmirror/uni/*.kt`. Both are committed, because the Uni compiler lives outside this repo (`C:\Uni\packages\uni`).

## Build on the PC

Requirements:
- the Uni workspace at `C:\Uni` (this repo is `C:\Uni\apps\tv-mirror`), with Node 22+
- ffmpeg, for the filler and the stand-in
- a JDK 17 and the Android SDK (platform 35, build-tools 35) in `%LOCALAPPDATA%\uni-toolchain\jdk17` and `…\android-sdk`; `tools/android.ps1` uses them

```
npm test                                  # shared logic, protocols, fMP4, session, golden vectors
npx uni check apps/tv-mirror              # (from C:\Uni) type-check + Uni subset
npx uni build ios apps/tv-mirror          # regenerate build/ios     (commit it)
npx uni build android apps/tv-mirror      # regenerate build/android (commit it)
npm run android                           # Gradle: app-debug.apk
powershell -File tools/android.ps1 testDebugUnitTest   # generated Kotlin == TypeScript (golden vectors)
```

After changing `tv/player.html`, run `npx tsx tools/embed-page.ts`. After changing shared code, run `npx tsx tools/golden.ts`.

## Build the iPhone app

Push to `dev`. GitHub Actions (`.github/workflows/ios.yml`) then:
1. runs `swift test`: the generated Swift must equal the TypeScript's golden vectors
2. builds the app and its broadcast extension with XcodeGen + xcodebuild (unsigned)
3. uploads `TVMirror-ipa`

## Install

- **Android:** copy `app-debug.apk` to the phone and open it (allow "install unknown apps"), or run `adb install -r app-debug.apk` with the phone on USB.
- **iPhone:** Sideloadly (Windows): connect the phone, drag `TVMirror.ipa`, enter your Apple ID, Start. Then on the phone:
  - turn on Developer Mode (Settings › Privacy & Security), and restart when asked
  - trust your Apple ID (Settings › General › VPN & Device Management)
  - reinstall every 7 days (free signing)

  The bundle IDs are `com.tvmirror.uni` / `com.tvmirror.uni.broadcast`.

## Use

1. TV on, phone on the same Wi-Fi.
2. Tap **חיפוש טלוויזיות** (search for TVs). On iPhone, allow local network access the first time.
3. Start mirroring:
   - iPhone: the round button, then Start Broadcast.
   - Android: **התחלת שיקוף לטלוויזיה** (start mirroring), allow audio and notifications, then Start now.
4. The first time, accept "allow this device?" on the TV with the remote. The TV browser opens, plays the filler, then shows your screen.

## Test without a phone

`tools/standin.ts` runs the same `src/mirror.ts` in Node, with ffmpeg as the encoder:

```
npx tsx tools/standin.ts --local     # then open http://127.0.0.1:8090/ in Chrome
npx tsx tools/standin.ts --tv        # finds the TV, pairs, opens the page on the TV
```

## Device checklist

- [ ] The search lists the LG TV.
- [ ] The TV shows the pairing prompt the first time, and not after that.
- [ ] Mirroring starts within about 6 s (black filler first), full screen.
- [ ] The delay is about 1–1.5 s (stopwatch on the phone, next to the TV).
- [ ] Sound plays on the TV, in sync.
- [ ] YouTube full screen, sideways, fills the TV and is upright.
- [ ] Walking away from the router: a freeze, then it recovers by itself.
- [ ] 10 minutes without the stream or the app being stopped.

## Credits

The LG registration manifest in `src/ssap.ts` comes from PyWebOSTV (MIT License, Copyright (c) 2017 Srivatsan Iyer).
