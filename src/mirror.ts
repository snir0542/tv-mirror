// The mirroring runner: the one module with state. The native hosts (the iOS broadcast
// extension, the Android capture service, the Node stand-in) call mirrorStart, then feed
// encoded frames into mirrorVideo / mirrorAudio, all on the main thread.
//
// It finds the TV, serves the TV page on port 8090, pairs with the TV over SSAP and opens
// the page in the TV's browser, then runs the session (session.ts) and carries out its
// actions over the page's WebSocket.

import { ascii, byteLength, concatBytes, emptyBytes, jsonNumber, jsonText, randomBytes, sliceBytes, textOf, u8, utf8, type Bytes } from 'uni'
import { findTvs, pickTv, type TvInfo } from './discovery'
import { headLength, parseRequestHead, responseHead } from './http'
import { PAGE_HTML } from './page'
import {
  after, finishMirroring, loadText, localIp, logLine, nowSeconds, requestKeyframe, saveText, setBitrate, stopListening,
  tcpBacklog, tcpClose, tcpConnect, tcpListen, tcpSend,
} from './platform'
import {
  newSession, onAudio, onBacklog, onGolive, onHello, onIdle, onPageClosed, onStuck, onTick, onUnderrun, onVideo,
  type Action, type Frame, type Session, type Step,
} from './session'
import { clickText, openUrlMessage, parseSsap, pointerSocketMessage, registerMessage, wsTarget } from './ssap'
import {
  clientHandshake, frame, handshakeAccepted, newKey, parseFrame, serverHandshake, OP_BINARY, OP_CLOSE, OP_PING, OP_PONG,
  OP_TEXT, type WsFrame,
} from './websocket'

export const PAGE_PORT = 8090

/** A connection to the page server: plain HTTP until it upgrades to the page's WebSocket. */
interface PageConn {
  id: number
  buf: Bytes
  ws: boolean
}

let session: Session = newSession(1920, 1080, 0)
let running = false
let withTv = true
let phoneIp = '127.0.0.1'
let conns: PageConn[] = []
let pageConn = -1
let ssapConn = -1
let ssapBuf: Bytes = emptyBytes()
let ssapKey = ''
let ssapReady = false
let registered = false
let pointerConn = -1
let pointerBuf: Bytes = emptyBytes()
let pointerKey = ''
let pointerReady = false
let clicks = 0
let fullscreen = false
let tvHost = ''
let generation = 0

// ---------------------------------------------------------------- entry points for the native hosts

/**
 * Starts mirroring at width x height. withTv false skips finding and controlling the TV
 * (the Node stand-in opens the page itself).
 */
export function mirrorStart(width: number, height: number, tv: boolean): void {
  if (running) {
    mirrorStop()
  }
  running = true
  generation = generation + 1
  withTv = tv
  session = newSession(width, height, nowSeconds())
  conns = []
  pageConn = -1
  ssapConn = -1
  ssapBuf = emptyBytes()
  ssapReady = false
  registered = false
  pointerConn = -1
  pointerBuf = emptyBytes()
  pointerReady = false
  clicks = 0
  fullscreen = false
  tvHost = ''
  const ip = localIp()
  phoneIp = ip !== null ? ip : '127.0.0.1'
  logLine(`start ${width}x${height}, page at http://${phoneIp}:${PAGE_PORT}/`)
  if (!tcpListen(PAGE_PORT, onAccept, onPageData, onPageClose)) {
    finish(`פורט ${PAGE_PORT} בטלפון תפוס`)
    return
  }
  const gen = generation
  after(1, () => tick(gen))
  after(0.2, () => idle(gen))
  if (!withTv) {
    return
  }
  const last = loadText('tvHost')
  if (last === null) {
    searchAll(gen, null)
    return
  }
  // The TV used last time, alone: quick. If it does not answer, search the whole network.
  findTvs([last], 1.5, (tvs) => {
    if (!running || gen !== generation) {
      return
    }
    const chosen = pickTv(tvs, last)
    if (chosen !== null) {
      connectTv(chosen)
    } else {
      searchAll(gen, last)
    }
  })
}

function searchAll(gen: number, last: string | null): void {
  findTvs([], 2.5, (all) => {
    if (!running || gen !== generation) {
      return
    }
    const chosen = pickTv(all, last)
    if (chosen === null) {
      finish('לא נמצאה טלוויזיה ברשת')
    } else {
      connectTv(chosen)
    }
  })
}

/** An encoded video frame (AVCC). Keyframes carry the encoder's SPS and PPS. */
export function mirrorVideo(data: Bytes, host: number, key: boolean, sps: Bytes, pps: Bytes): void {
  if (!running) {
    return
  }
  const f: Frame = { data: data, host: host, key: key }
  apply(onVideo(session, f, sps, pps))
}

/** An encoded AAC frame (raw, 1024 samples at 48 kHz) captured at `host`. */
export function mirrorAudio(data: Bytes, host: number): void {
  if (!running) {
    return
  }
  apply(onAudio(session, data, host))
}

export function mirrorStop(): void {
  if (!running) {
    return
  }
  running = false
  sendPageText('{"type":"bye"}')
  if (ssapConn >= 0) {
    tcpClose(ssapConn)
  }
  if (pointerConn >= 0) {
    tcpClose(pointerConn)
  }
  stopListening()
  conns = []
  pageConn = -1
  logLine('stopped')
}

export function mirrorRunning(): boolean {
  return running
}

// ---------------------------------------------------------------- session actions

function finish(message: string): void {
  logLine(`finish: ${message}`)
  mirrorStop()
  finishMirroring(message)
}

function apply(step: Step): void {
  session = step.state
  for (const a of step.actions) {
    run(a)
  }
}

function run(a: Action): void {
  if (a.kind === 'video' || a.kind === 'audio') {
    if (pageConn >= 0) {
      tcpSend(pageConn, frame(OP_BINARY, concatBytes([u8(a.kind === 'video' ? 0 : 1), a.data]), null))
    }
  } else if (a.kind === 'text') {
    sendPageText(a.text)
  } else if (a.kind === 'keyframe') {
    requestKeyframe()
  } else if (a.kind === 'bitrate') {
    setBitrate(a.value)
  } else if (a.kind === 'reopen') {
    openPage()
  } else if (a.kind === 'finish') {
    finish(a.text)
  } else if (a.kind === 'log') {
    logLine(a.text)
  }
}

function tick(gen: number): void {
  if (!running || gen !== generation) {
    return
  }
  const now = nowSeconds()
  apply(onTick(session, now))
  if (pageConn >= 0) {
    apply(onBacklog(session, tcpBacklog(pageConn) / (session.bitrate / 8), now))
  }
  after(1, () => tick(gen))
}

/** Five times a second: keep the TV fed while the encoder sends nothing (a still screen). */
function idle(gen: number): void {
  if (!running || gen !== generation) {
    return
  }
  apply(onIdle(session, nowSeconds()))
  after(0.2, () => idle(gen))
}

function sendPageText(text: string): void {
  if (pageConn >= 0) {
    tcpSend(pageConn, frame(OP_TEXT, utf8(text), null))
  }
}

// ---------------------------------------------------------------- the page server

function findConn(id: number): PageConn | null {
  for (const c of conns) {
    if (c.id === id) {
      return c
    }
  }
  return null
}

function storeConn(updated: PageConn): void {
  let next: PageConn[] = []
  for (const c of conns) {
    next = [...next, c.id === updated.id ? updated : c]
  }
  conns = next
}

function dropConn(id: number): void {
  conns = conns.filter((c) => c.id !== id)
}

function onAccept(conn: number): void {
  const c: PageConn = { id: conn, buf: emptyBytes(), ws: false }
  conns = [...conns, c]
}

function onPageData(conn: number, data: Bytes): void {
  const found = findConn(conn)
  if (found === null) {
    return
  }
  let c = found
  c.buf = concatBytes([c.buf, data])
  if (!c.ws) {
    const n = headLength(c.buf)
    if (n < 0) {
      storeConn(c)
      return
    }
    const request = parseRequestHead(textOf(sliceBytes(c.buf, 0, n)))
    c.buf = sliceBytes(c.buf, n, byteLength(c.buf))
    if (request === null) {
      dropConn(conn)
      tcpClose(conn)
      return
    }
    const key = request.wsKey
    if (key !== null && request.path === '/ws') {
      tcpSend(conn, utf8(serverHandshake(key)))
      c.ws = true
      if (pageConn >= 0 && pageConn !== conn) {
        tcpClose(pageConn)
      }
      pageConn = conn
      logLine('page connected')
    } else if (request.path === '/' || request.path.startsWith('/?')) {
      const body = utf8(PAGE_HTML)
      tcpSend(conn, concatBytes([ascii(responseHead(200, 'OK', 'text/html; charset=utf-8', byteLength(body))), body]))
      dropConn(conn)
      tcpClose(conn)
      return
    } else {
      tcpSend(conn, ascii(responseHead(404, 'Not Found', 'text/plain', 0)))
      dropConn(conn)
      tcpClose(conn)
      return
    }
  }
  storeConn(c)
  let f = parseFrame(c.buf)
  while (f !== null) {
    const used = f.size
    onPageFrame(conn, f)
    const now = findConn(conn)
    if (now === null) {
      return
    }
    let rest = now
    rest.buf = sliceBytes(rest.buf, used, byteLength(rest.buf))
    storeConn(rest)
    f = parseFrame(rest.buf)
  }
}

function onPageFrame(conn: number, f: WsFrame): void {
  if (f.opcode === OP_TEXT) {
    onPageText(textOf(f.payload))
  } else if (f.opcode === OP_PING) {
    tcpSend(conn, frame(OP_PONG, f.payload, null))
  } else if (f.opcode === OP_CLOSE) {
    tcpClose(conn)
  }
}

function onPageText(text: string): void {
  const type = jsonText(text, 'type')
  const now = nowSeconds()
  if (type === 'hello') {
    logLine(`page hello: ${text}`)
    apply(onHello(session, jsonText(text, 'mse') === 'true'))
    if (withTv && registered) {
      after(1, () => sendSsap(pointerSocketMessage('pointer_1')))
    }
  } else if (type === 'golive') {
    apply(onGolive(session))
  } else if (type === 'underrun') {
    logLine(`page underrun: ${text}`)
    const pos = jsonNumber(text, 'pos')
    apply(onUnderrun(session, now, pos !== null ? pos : -1))
  } else if (type === 'stuck') {
    logLine('page stuck')
    apply(onStuck(session, now))
  } else if (type === 'fullscreen') {
    fullscreen = jsonText(text, 'on') === 'true'
    logLine(`page fullscreen: ${fullscreen}`)
  } else if (type === 'error') {
    logLine(`page error: ${text}`)
  } else if (type === 'stats') {
    const lag = jsonText(text, 'lag')
    if (lag !== null) {
      logLine(`page lag ${lag}`)
    }
  }
}

function onPageClose(conn: number): void {
  dropConn(conn)
  if (conn !== pageConn) {
    return
  }
  pageConn = -1
  apply(onPageClosed(session))
  logLine('page closed')
  const gen = generation
  after(10, () => {
    if (running && gen === generation && pageConn < 0) {
      finish('דפדפן הטלוויזיה נסגר')
    }
  })
}

// ---------------------------------------------------------------- the TV (SSAP on port 3000)

function connectTv(tv: TvInfo): void {
  tvHost = tv.host
  logLine(`TV: ${tv.name} (${tv.host})`)
  const gen = generation
  tcpConnect(tv.host, 3000, 5, (conn) => {
    if (!running || gen !== generation) {
      return
    }
    if (conn < 0) {
      finish('הטלוויזיה לא עונה (פורט 3000). האם זו טלוויזיית LG עם webOS?')
      return
    }
    ssapConn = conn
    ssapKey = newKey()
    tcpSend(conn, utf8(clientHandshake(tv.host, 3000, '/', ssapKey)))
  }, (conn, data) => onSsapData(data), (conn) => {
    ssapConn = -1
    if (running && gen === generation && !registered) {
      finish('החיבור לטלוויזיה נסגר')
    }
  })
  after(60, () => {
    if (running && gen === generation && !registered) {
      finish('לא אושר החיבור בטלוויזיה (חלון ההרשאה)')
    }
  })
}

function sendSsap(text: string): void {
  if (ssapConn >= 0) {
    tcpSend(ssapConn, frame(OP_TEXT, utf8(text), randomBytes(4)))
  }
}

function onSsapData(data: Bytes): void {
  ssapBuf = concatBytes([ssapBuf, data])
  if (!ssapReady) {
    const n = headLength(ssapBuf)
    if (n < 0) {
      return
    }
    const head = textOf(sliceBytes(ssapBuf, 0, n))
    ssapBuf = sliceBytes(ssapBuf, n, byteLength(ssapBuf))
    if (!handshakeAccepted(head, ssapKey)) {
      finish('הטלוויזיה סירבה לחיבור')
      return
    }
    ssapReady = true
    sendSsap(registerMessage(loadText('clientKey')))
  }
  let f = parseFrame(ssapBuf)
  while (f !== null) {
    ssapBuf = sliceBytes(ssapBuf, f.size, byteLength(ssapBuf))
    if (f.opcode === OP_TEXT) {
      onSsapText(textOf(f.payload))
    }
    f = parseFrame(ssapBuf)
  }
}

function onSsapText(text: string): void {
  const r = parseSsap(text)
  if (r.kind === 'prompt') {
    logLine('the TV is asking to allow this device')
  } else if (r.kind === 'registered') {
    registered = true
    // Remember the TV only once it has accepted us.
    saveText('tvHost', tvHost)
    if (r.clientKey !== '') {
      saveText('clientKey', r.clientKey)
    }
    openPage()
  } else if (r.kind === 'response' && r.id === 'pointer_1' && r.socketPath !== '') {
    connectPointer(r.socketPath)
  } else if (r.kind === 'error') {
    logLine(`TV error: ${r.message}`)
    if (!registered) {
      finish(`הטלוויזיה סירבה: ${r.message}`)
    }
  }
}

function openPage(): void {
  sendSsap(openUrlMessage('open_1', `http://${phoneIp}:${PAGE_PORT}/`))
  const gen = generation
  after(15, () => {
    if (running && gen === generation && pageConn < 0) {
      finish('דף השיקוף לא נפתח בדפדפן הטלוויזיה')
    }
  })
}

/** The pointer socket: a second WebSocket; a click there is the user gesture full screen needs. */
function connectPointer(url: string): void {
  const target = wsTarget(url)
  pointerKey = newKey()
  pointerBuf = emptyBytes()
  pointerReady = false
  tcpConnect(target[0], parseInt(target[1], 10), 5, (conn) => {
    if (conn < 0) {
      logLine('pointer socket failed')
      return
    }
    pointerConn = conn
    tcpSend(conn, utf8(clientHandshake(target[0], parseInt(target[1], 10), target[2], pointerKey)))
  }, (conn, data) => {
    pointerBuf = concatBytes([pointerBuf, data])
    if (!pointerReady) {
      const n = headLength(pointerBuf)
      if (n >= 0 && handshakeAccepted(textOf(sliceBytes(pointerBuf, 0, n)), pointerKey)) {
        pointerReady = true
        click()
      }
    }
  }, (conn) => {
    pointerConn = -1
    pointerReady = false
  })
}

/**
 * Clicks so the page can go full screen. The page reports full screen only when it changes,
 * so a click that did nothing sends nothing back: click again every 2 s, three times at most.
 */
function click(): void {
  if (pointerConn < 0 || !pointerReady || fullscreen || clicks >= 3) {
    return
  }
  clicks = clicks + 1
  tcpSend(pointerConn, frame(OP_TEXT, utf8(clickText()), randomBytes(4)))
  logLine(`click ${clicks}`)
  const gen = generation
  after(2, () => {
    if (running && gen === generation) {
      click()
    }
  })
}
