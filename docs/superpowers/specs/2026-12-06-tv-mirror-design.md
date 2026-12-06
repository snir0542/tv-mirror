# tv-mirror: one TypeScript codebase, phone screen to the LG TV, iPhone and Android

Date: 2026-12-06. Status: decided with the user in chat. They asked for no further review stops.

## Goal

Mirror the phone screen, with app audio, to the user's LG TV with about 1 s delay. It must work from an
iPhone and from an Android phone. Both apps come from one TypeScript (Uni) codebase in
`snir0542/tv-mirror`, and no code is taken from tv-casting.

**Deliverables:** `TVMirror.ipa`, built by GitHub Actions on macOS, and `tv-mirror.apk`, built on the
Windows PC. Both are compiled from the same `src/*.ts(x)`.

**Success criteria:**
1. Both files build from the same commit.
2. The shared logic passes its tests on the PC. The same byte-level outputs are checked in the
   generated Kotlin (on the PC) and the generated Swift (in CI).
3. The TV page plays the stream in desktop Chrome on the PC. A Node stand-in drives it with the
   same TS logic.
4. On the phones, checked by the user: the app finds the TV, the pairing prompt appears, the screen
   shows on the TV with about 1 s delay and sound, and playback recovers after a Wi-Fi hiccup.

**Out of scope:** the microphone, DRM-blanked apps, DLNA, and more than one TV at a time (the first
LG TV found wins).

## User decisions (2026-12-06)

| Topic | Decision |
|---|---|
| Repo | `snir0542/tv-mirror` (public). All app code is here. Branch `dev`, never master. |
| Uni compiler | Stays private in `C:\Uni\packages\uni`. Generated Swift and Kotlin are committed. |
| Where things run | Code, debugging and the Android build run on the Windows PC. Only the iOS build runs in GitHub Actions. |
| Platforms | iPhone (iOS 16+) and Android (10+, the first version that can capture other apps' audio). |
| TV transport | LG browser mode only: SSAP on port 3000 opens the TV browser, which plays fMP4 over a WebSocket. |
| How much is Uni | As much as possible (option A). This covers discovery, HTTP, WebSocket, SSAP, fMP4 boxes, the session logic and the screen. Native code: capture, encoders, sockets, timers, storage. |
| TV choice | Automatic. Use the last TV that answered, otherwise the first LG TV, otherwise the first TV found. |
| Discovery | Unicast `M-SEARCH` to every address of the phone's /24 on port 1900. iOS needs a multicast entitlement for SSDP multicast, which a free account cannot get. |
| tv-casting | Its design notes may be read for facts about the TV. Nothing else is used. |

**Change from the last design shown in chat:** Skip needs macOS to build apps. With Android built on
Windows, Uni gains its own Kotlin + Jetpack Compose emitter, and Skip is not used.

## Facts about the TV

Source: tv-casting's design notes, measured from a PC on 2026-11-12.

The TV is an LG from 2017 running webOS 3.5. Its browser is Chrome 38 with MSE.

1. Each fMP4 fragment must start with a keyframe.
2. The browser starts or resumes playback only with more than 3 s buffered. 3.0 s never starts; 3.5 s does.
3. Once playing, a few hundred ms of buffer is enough. `playbackRate` is ignored, and seeking triggers rule 2 again.
4. **The filler-and-splice trick gives about 1 s delay.**
   - Send more than 3 s of filler, so the TV starts at once.
   - Splice the live stream in just before the filler runs out, with timestamps that continue exactly where it ends.
   - The delay equals the lead left at the splice.
   - Audio in its own SourceBuffer gives 1.25–1.5 s.
5. Full screen needs a user gesture. A "click" sent through the TV's pointer socket arrives as `keydown` 13, after which `requestFullscreen()` works.
6. H.264 Main with CABAC, 1920×1080 at 8 Mbps, plays fine.
7. The first GOP after a splice must be short (5 frames). Otherwise the TV rebuffers.
8. Over Wi-Fi, hiccups of 1–3 s happen. The lead and bitrate must adapt.

## Architecture

```
src/*.ts(x)  (Uni, TypeScript subset)
   │  uni build ios        → build/ios/Sources/TVMirror/*.swift      (committed)
   │  uni build android    → build/android/<package path>/*.kt      (committed)
   ├── ios/      XcodeGen project: app (SwiftUI host) + broadcast extension (ReplayKit, VideoToolbox, AudioToolbox)
   ├── android/  Gradle project: activity (Compose host) + foreground service (MediaProjection, MediaCodec)
   ├── tv/player.html  (ES5 page for the TV, embedded into src/page.ts by a script)
   └── tools/standin.ts (Node: runs the same TS session against ffmpeg samples → desktop Chrome / TV)
```

### Uni compiler upgrades (`C:\Uni\packages\uni`)

1. **Kotlin emitter** (`compiler/kotlin.ts`, `uni build android`). It handles:
   - **Shared files:** functions, interfaces (as `data class`), type aliases, top-level `let`/`const`.
   - **Components:** each becomes an `@Composable` function. Column/Row/Stack/Text/Button/Spacer map to Compose, `useState` to `remember { mutableStateOf }`, and `onAppear` to `LaunchedEffect`.
   - **Platform files:** an `*.android.tsx` file holds raw Kotlin that implements its contract under the contract's own names.
   - **Output:** files under `build/android/<package path>/`, plus `UniRuntime.kt`.
2. **The Swift emitter gets the same new constructs**, and stays a superset of today's tests.
3. **Strictness:**
   - A method or global function that is not mapped is a UNI100 error, in both emitters.
   - Async functions are not allowed. Platform work reports back through callbacks.
4. **New constructs:**
   - `for (let i = …; …; i++)`, `while`, and `break` (`continue` is rejected).
   - Bitwise `& | ^ << >> >>>` on numbers, which go through 32-bit integers.
   - `%` on numbers (Swift `truncatingRemainder`).
   - String methods: `indexOf` (with optional start), `slice`, `startsWith`, `endsWith`, `includes`, `split`, `trim`, `toLowerCase`, `toUpperCase`, `charCodeAt`.
   - `parseInt(text, 10)`, `Math.floor/round/min/max/abs`, and `.length` measured in UTF-16 units on all platforms.
5. **Numbers:**
   - `number` is a 64-bit float everywhere: TS number, Swift `Double`, Kotlin `Double`.
   - Kotlin number literals are emitted as `1.0`. Integer-valued timestamps stay exact up to 2^53.
   - `int` keeps its old meaning (Swift `Int`, Kotlin `Int`). This app does not use it.
6. **Runtime additions**, in the `uni` module and implemented in TS, Swift and Kotlin:
   - **`Bytes`**, an opaque byte buffer (Swift `[UInt8]`, Kotlin `ByteArray`, TS `Uint8Array`), with:
     - builders: `bytesOf`, `u8`/`u16`/`u24`/`u32`/`u64`, `ascii`, `utf8`
     - access: `concatBytes`, `byteLength`, `byteAt`, `sliceBytes`, `textOf`, `hexOf`
     - `base64Of`, `sha1Base64`
   - **JSON reading:** `jsonText(json, path)` and `jsonNumber(json, path)` read one field by dotted path. Missing fields give `null`.
   - Generated code never loops over video payloads, which matters in the iOS extension (about 50 MB).

### Uni modules (`src/`)

| File | Purpose |
|---|---|
| `screen.tsx` | The UI. "חיפוש טלוויזיות" lists the TVs found. The mirror button is the ReplayKit picker on iOS, and asks for MediaProjection then starts the service on Android. Shows status. |
| `discovery.ts` | `M-SEARCH` text, reading `LOCATION` from replies, parsing the device description (friendlyName, manufacturer, host), /24 host list, `pickTv`. |
| `http.ts` | Parses a request head (method, path, headers) and builds response heads. |
| `websocket.ts` | Server handshake (accept key), client handshake (for SSAP), frame building (server unmasked, client masked), and an incremental frame parser over `Bytes`. |
| `ssap.ts` | LG register message with PROMPT pairing (manifest from PyWebOSTV, MIT, credited), `system.launcher/open`, pointer-socket request, click message, reply parsing. |
| `fmp4.ts` | `avcC` from SPS/PPS, `esds` from the AudioSpecificConfig, init segments (`ftyp`, `moov`, `mvex`), and fragments (`moof`: `mfhd`/`tfhd`/`tfdt`/`trun`, then `mdat`). Video timescale 90000, audio 48000. |
| `timeline.ts` | TV time ↔ host time, video slot stamping, audio stamping. |
| `session.ts` | Pure reducer `step(state, event) → { state, actions }`: start-up, filler/splice, recovery, lead and bitrate, timeouts. |
| `mirror.ts` | Runner. Holds the session state, turns native callbacks into events, and executes actions through the platform contracts. It is the only module with module-level state. |
| `filler.ts` | Generated. A pre-encoded black H.264 clip (1080p and 720p, 4.5 s at 30 fps) and silent AAC, as base64. Made with ffmpeg by `tools/make-filler.ts`. |
| `page.ts` | Generated from `tv/player.html` by `tools/embed-page.ts`. |
| `platform.ts` (contract) | Native services: `udpSearch`, `httpGet`, `tcpListen`/`tcpSend`/`tcpClose`, `tcpConnect`, `localNetwork`, `after` (timer), `nowSeconds`, `loadText`/`saveText`, `log`, `startCapture`/`stopCapture`, `requestKeyframe`, `setBitrate`, `finish`. |

Platform implementations:
- `platform.ios.tsx`: Network.framework, URLSession, UserDefaults. Capture goes through the extension.
- `platform.android.tsx`: java.net sockets, HttpURLConnection, SharedPreferences, Handler.
- `platform.web.tsx`: preview stand-ins.
- In Node, `tools/standin.ts` uses net/dgram.

All calls into `mirror.ts` happen on one serial queue: a `DispatchQueue` on iOS, one `HandlerThread` on Android.

### Native hosts

**iOS:**
- **`ios/App/App.swift`:** the `@main` app, which shows the Uni `ContentView`.
- **`ios/Broadcast/SampleHandler.swift`:** the ReplayKit handler.
  - Starts `mirror.ts`.
  - **Video:** 30 fps fixed grid that repeats the last picture, fit to 16:9 with VTPixelTransferSession, encoded with VideoToolbox. H.264 Main, keyframe every 15 frames, bitrate changeable. Output is AVCC samples plus SPS/PPS.
  - **App audio:** AudioConverter to AAC-LC, 48 kHz stereo.
- **Targets:** the app and extension targets both compile the generated logic files. Only the app compiles `screen.swift`.
- **Bundle IDs:** `com.tvmirror.uni` and `com.tvmirror.uni.broadcast`, new IDs that leave the installed TV Mirror alone.

**Android:**
- **`MainActivity.kt`:** hosts the Uni `MirrorScreen` and asks for MediaProjection consent.
- **`MirrorService.kt`:** a foreground service of type `mediaProjection`.
  - **Video:** VirtualDisplay → MediaCodec H.264 surface encoder. Keyframe every 0.5 s, `KEY_REPEAT_PREVIOUS_FRAME_AFTER`, bitrate changes via `setParameters`. Annex-B output is turned into AVCC natively.
  - **Audio:** AudioPlaybackCapture → MediaCodec AAC.
  - Runs `mirror.ts` on a HandlerThread.
- **Package:** `com.tvmirror.uni`. Debug-signed APK, min SDK 29, target 35.

## Start-up sequence (both platforms)

1. **The user starts mirroring.** That is Start Broadcast on iOS, or consent then service start on Android. The native host calls `mirrorStart(width, height)`. The size is 1080p, or 720p if the iOS extension is low on memory.
2. **Pick the TV.**
   - First try the saved TV: unicast `M-SEARCH` to it.
   - If it doesn't answer, sweep the /24.
   - None found → `finish("לא נמצאה טלוויזיה ברשת")`.
3. **Start the page server.** `tcpListen(8090)` serves `GET /` (the page) and `GET /ws` (WebSocket).
4. **Pair and open.** Connect to the TV's SSAP socket (`ws://TV:3000`) and register. The first time, the TV shows a prompt; the client-key is saved. Then `system.launcher/open` → `http://<phone>:8090/`.
5. **Page hello.** The page connects to `/ws` and sends `hello`. The phone sends the video and audio init segments of the filler clip, then about 4.5 s of filler at TV time 0.
6. **Full screen.** The phone requests the pointer socket and sends a `click`. The page goes full screen on `keydown`, and the phone retries the click twice if needed.
7. **Go live.** When the remaining filler ≤ lead (1.0 s), the page sends `golive`.
   - The phone sends the live init segments and requests a keyframe.
   - It maps the next video slot to the end of the video filler and anchors audio to the end of the audio filler.
   - Live fragments follow: video at 5 frames, then 15 frames each; audio at 5 AAC frames each.

## WebSocket protocol

**Phone → page, binary:**
- Byte 0 is the track: 0 = video, 1 = audio.
- The rest is appended to that track's SourceBuffer.
- An init segment can be sent again at a splice, and the page appends it as is.

**Phone → page, text:** `{"type":"bye"}`.

**Page → phone, text:**

| Message | Sent when |
|---|---|
| `hello` (with `mse`) | the socket opens |
| `golive` (with `v` and `a` buffered ends) | the remaining filler ≤ lead |
| `underrun` (with `pos`) | playback stalls with < 0.1 s buffered |
| `stuck` | the page has rebuilt its player |
| `stats` (with `pos` and `lag`) | every 0.5 s |
| `fullscreen` (with `on`) | full screen changes |
| `error` (with `what`) | the page hits an error |

## Recovery and bitrate

- **Underrun:**
  - Refill: black filler from the current buffered end.
  - Lead +0.5 s (up to 2.0 s), bitrate halved (min 2 Mbps).
  - Live again on the next `golive`.
- **Stuck:**
  - Start a new timeline: init segments plus filler at 0.
  - After 3 in a row, reopen the page through SSAP.
- **Page gone:** wait 10 s for a new `/ws`. Otherwise finish with "דפדפן הטלוויזיה נסגר".
- **Start-up timeouts, each finishing with a message:**
  - TV control port: 5 s
  - Pairing: 60 s
  - Page connect: 15 s
  - Playing after `hello`: 15 s
- **Bitrate:** start at 3 Mbps. Add 1 Mbps (max 8) after each 10 s with no underrun and the send backlog under 0.5 s. Halve on an underrun or a backlog over 1 s.

## Testing

1. **vitest on the PC (`test/`):**
   - discovery parsing (real reply and description samples)
   - HTTP and WebSocket (handshake vectors from RFC 6455, framing round trips)
   - SSAP messages
   - fMP4 box layout, checked with a box reader
   - timeline arithmetic, and the session reducer driven by a fake clock
2. **Golden vectors:** `test/golden/*.json` holds TS-computed outputs (bytes as hex, texts) for fixed inputs.
   - **Kotlin:** a JUnit test in `android/app/src/test` runs the generated Kotlin and compares.
   - **Swift:** `swift test` in CI runs a test target over the generated logic files and compares.
3. **Compiler tests** (`packages/uni/test`): one test per new construct for both emitters. The existing tests and Studio stay green.
4. **Stand-in end-to-end:** `tools/standin.ts` runs the same TS session in Node with ffmpeg-encoded samples. It serves the real page, which is driven in desktop Chrome with Playwright. It also drives the TV when the TV is on.
5. **Builds:**
   - `uni check` and `uni build ios|android` on the PC
   - Gradle `assembleDebug` plus unit tests on the PC
   - GitHub Actions: `swift test` plus the unsigned `xcodebuild`, giving the IPA artifact
6. **Device checklist for the user:**
   - the TV appears in the list
   - the pairing prompt
   - picture with a stopwatch delay of about 1 s
   - sound
   - YouTube sideways
   - a Wi-Fi hiccup recovers
   - 10 minutes stable

## Stages (each leaves both files building)

0. Pipeline: today's screen → IPA in CI and APK on the PC.
1. TV search on both phones.
2. Page server, SSAP pairing, and the TV browser opening the page.
3. Video: filler, splice, live.
4. Audio.
5. Recovery and adaptive bitrate.

## Risks

- **Uni's Swift has never been compiled, and its Kotlin output is new.** Mitigation: stage 0 first, strict UNI100 for unmapped calls, golden vectors.
- **Every iOS compile is a CI round trip** (minutes). Mitigation: keep Swift platform code small, and push early.
- **Phones and TV are unavailable to the developer.** Mitigation: the stand-in tests the logic and the page; the device checklist goes to the user.
- **The SPS/PPS of the filler and the live encoder differ.** Mitigation: send the init segment again at each splice, at the same resolution.
- **Android 14+ allows one VirtualDisplay per consent, and the consent is shown again on every start.** Accepted.

## As built (2026-12-06)

**Differences from the design above:**
- **Filler:** 4.0 s of black (120 frames), not 4.5 s.
- **Threading:** all shared code runs on the main thread on both phones; there is no separate serial queue.
- **Timeline:** the timeline arithmetic lives in `session.ts` (there is no `timeline.ts`).
- **Still screens:** some encoders send nothing while the screen is still (the Android emulator did). `onIdle` then:
  - starts live from the latest keyframe
  - flushes a stalled GOP
  - repeats the last GOP, at most 0.25 s ahead of real time
  - fills audio silence every 0.2 s
- **Underruns:** the page drops what it buffered past its playhead, and the phone refills from that position, so a stall cannot add delay.
- **Discovery fallback:** when nothing answers `M-SEARCH`, any host that accepts TCP 3000 counts as an LG TV.
- **TV choice:** `pickTv` is used on every path, and the TV is saved only after the pairing succeeds.

**Verified:**
- On the PC:
  - shared logic (29 tests)
  - golden vectors: TS = generated Kotlin (JUnit) = generated Swift (`swift test` in CI)
  - Node stand-in, played in desktop Chrome
- On the Android emulator (Android 15), the app:
  - runs and searches
  - goes through MediaProjection consent
  - pairs with `tools/fake-tv.ts`, opens the page and clicks
  - streams the emulator screen to desktop Chrome, 1080p with the phone letterboxed
- In CI: the IPA builds (app + broadcast extension).

**Not verified:**
- a real iPhone, a real Android phone, the LG TV
- app audio
- the iOS landscape rotation direction
- 10-minute stability

**Known issues:**
- **Delay after a stall:** in the emulator test, after a stall during a still-to-motion change, the delay settled at about 3.2 s rather than about 1.5 s.
- **Slow search on the emulator:** the TV search took about 16 s there, because the UDP sends are slow under the emulator's network.
