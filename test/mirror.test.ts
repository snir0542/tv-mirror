// The runner's TV-control path, with a scripted TV: search (two devices), SSAP handshake,
// pairing prompt, registration, opening the page, the page's hello, the pointer socket and
// the full-screen click retries. The platform module is replaced by a fake.
import { ascii, byteLength, bytesOf, concatBytes, emptyBytes, jsonText, sliceBytes, textOf, utf8, type Bytes } from 'uni'
import { describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => ({
  udpHosts: [] as string[],
  conns: new Map<number, { host: string; port: number; onData: (conn: number, data: unknown) => void }>(),
  sent: new Map<number, unknown[]>(),
  listen: null as null | { onAccept: (c: number) => void; onData: (c: number, d: unknown) => void; onClose: (c: number) => void },
  timers: [] as { seconds: number; run: () => void }[],
  store: new Map<string, string>(),
  finished: [] as string[],
  nextId: 100,
}))

const SAMSUNG = '<root><device><friendlyName>Soundbar</friendlyName><manufacturer>Samsung Electronics</manufacturer></device></root>'
const LG = '<root><device><friendlyName>[LG] webOS TV</friendlyName><manufacturer>LG Electronics.</manufacturer></device></root>'
const reply = (location: string) => `HTTP/1.1 200 OK\r\nLOCATION: ${location}\r\nST: x\r\n\r\n`

vi.mock('../src/platform', () => ({
  localIp: () => '10.0.0.10',
  udpSearch: (hosts: string[], _m: string[], _s: number, onReply: (from: string, text: string) => void, onDone: () => void) => {
    fake.udpHosts = hosts
    // The soundbar answers first: the LG TV must still be chosen.
    onReply('10.0.0.40', reply('http://10.0.0.40:8080/d.xml'))
    onReply('10.0.0.50', reply('http://10.0.0.50:1990/d.xml'))
    onDone()
  },
  httpGet: (url: string, _s: number, onDone: (status: number, body: string) => void) => onDone(200, url.includes('10.0.0.40') ? SAMSUNG : LG),
  logLine: () => {},
  tcpListen: (_p: number, onAccept: (c: number) => void, onData: (c: number, d: unknown) => void, onClose: (c: number) => void) => {
    fake.listen = { onAccept, onData, onClose }
    return true
  },
  stopListening: () => {},
  tcpConnect: (host: string, port: number, _s: number, onOpen: (c: number) => void, onData: (c: number, d: unknown) => void) => {
    const id = fake.nextId++
    fake.conns.set(id, { host, port, onData })
    onOpen(id)
  },
  tcpSend: (conn: number, data: unknown) => {
    if (!fake.sent.has(conn)) fake.sent.set(conn, [])
    fake.sent.get(conn)!.push(data)
  },
  tcpBacklog: () => 0,
  tcpClose: () => {},
  after: (seconds: number, run: () => void) => {
    fake.timers.push({ seconds, run })
  },
  nowSeconds: () => 1000,
  loadText: (key: string) => fake.store.get(key) ?? null,
  saveText: (key: string, value: string) => {
    fake.store.set(key, value)
  },
  requestKeyframe: () => {},
  setBitrate: () => {},
  finishMirroring: (message: string) => {
    fake.finished.push(message)
  },
}))

import { mirrorStart, mirrorStop } from '../src/mirror'
import { acceptKey, frame, parseFrame, OP_TEXT } from '../src/websocket'

const sentTo = (conn: number): Bytes => concatBytes((fake.sent.get(conn) ?? []) as Bytes[])

/** The text after the HTTP head the client sent first, then its WebSocket text frames. */
function clientMessages(conn: number): { head: string; texts: string[] } {
  const all = sentTo(conn)
  const raw = textOf(all)
  const headEnd = raw.indexOf('\r\n\r\n') + 4
  let rest = sliceBytes(all, headEnd, byteLength(all))
  const texts: string[] = []
  let f = parseFrame(rest)
  while (f !== null) {
    if (f.opcode === OP_TEXT) texts.push(textOf(f.payload))
    rest = sliceBytes(rest, f.size, byteLength(rest))
    f = parseFrame(rest)
  }
  return { head: raw.slice(0, headEnd), texts }
}

const keyOf = (head: string) => /Sec-WebSocket-Key: (\S+)/.exec(head)![1]
const accept = (key: string) => ascii(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`)
const tvSays = (conn: number, json: string) => fake.conns.get(conn)!.onData(conn, frame(OP_TEXT, utf8(json), null))
const pageSays = (json: string) => fake.listen!.onData(500, frame(OP_TEXT, utf8(json), bytesOf([1, 2, 3, 4])))
const runTimers = (seconds: number) => {
  const due = fake.timers.filter((t) => t.seconds === seconds)
  fake.timers = fake.timers.filter((t) => t.seconds !== seconds)
  due.forEach((t) => t.run())
}

describe('mirror runner: the TV-control path', () => {
  it('chooses the LG TV, pairs, opens the page, clicks for full screen, and reconnects with the key', () => {
    mirrorStart(1920, 1080, true)

    // Search: the whole /24, then the LG TV (not the soundbar that answered first).
    expect(fake.udpHosts.length).toBe(253)
    const ssap = [...fake.conns.entries()].find(([, c]) => c.port === 3000)!
    expect(ssap[1].host).toBe('10.0.0.50')
    const ssapId = ssap[0]
    expect(fake.store.get('tvHost')).toBeUndefined()

    // Handshake to ws://10.0.0.50:3000/, then the PROMPT register message (masked, no key yet).
    const opening = clientMessages(ssapId)
    expect(opening.head.startsWith('GET / HTTP/1.1\r\nHost: 10.0.0.50:3000\r\n')).toBe(true)
    ssap[1].onData(ssapId, accept(keyOf(opening.head)))
    const afterHandshake = sentTo(ssapId)
    expect(byteLength(afterHandshake)).toBeGreaterThan(opening.head.length)
    const register = clientMessages(ssapId).texts[0]
    expect(jsonText(register, 'type')).toBe('register')
    expect(jsonText(register, 'payload.client-key')).toBeNull()
    // Client frames are masked (second byte has the 0x80 bit).
    const firstFrame = sliceBytes(afterHandshake, opening.head.length, opening.head.length + 2)
    expect(textOf(firstFrame).charCodeAt(1) & 0x80).toBe(0x80)

    // The TV asks the user, then registers us: the TV and key are saved, the page is opened.
    tvSays(ssapId, '{"type":"response","id":"register_0","payload":{"pairingType":"PROMPT"}}')
    tvSays(ssapId, '{"type":"registered","id":"register_0","payload":{"client-key":"KEY1"}}')
    expect(fake.store.get('tvHost')).toBe('10.0.0.50')
    expect(fake.store.get('clientKey')).toBe('KEY1')
    const open = clientMessages(ssapId).texts[1]
    expect(jsonText(open, 'uri')).toBe('ssap://system.launcher/open')
    expect(jsonText(open, 'payload.target')).toBe('http://10.0.0.10:8090/')

    // The TV browser connects to /ws and says hello: the filler starts.
    fake.listen!.onAccept(500)
    fake.listen!.onData(500, ascii('GET /ws HTTP/1.1\r\nHost: 10.0.0.10:8090\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n'))
    expect(textOf(sentTo(500))).toContain('Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=')
    pageSays('{"type":"hello","mse":true}')
    expect(byteLength(sentTo(500))).toBeGreaterThan(10000)
    expect(textOf(sentTo(500))).toContain('ftyp')

    // One second later: the pointer socket, then a click on it.
    runTimers(1)
    expect(jsonText(clientMessages(ssapId).texts[2], 'uri')).toBe('ssap://com.webos.service.networkinput/getPointerInputSocket')
    tvSays(ssapId, '{"type":"response","id":"pointer_1","payload":{"returnValue":true,"socketPath":"ws://10.0.0.50:3000/resources/abc/netinput.pointer.sock"}}')
    const pointer = [...fake.conns.entries()].find(([id, c]) => id !== ssapId && c.port === 3000)!
    const pointerHead = clientMessages(pointer[0]).head
    expect(pointerHead.startsWith('GET /resources/abc/netinput.pointer.sock HTTP/1.1\r\n')).toBe(true)
    pointer[1].onData(pointer[0], accept(keyOf(pointerHead)))
    expect(clientMessages(pointer[0]).texts).toEqual(['type:click\n\n'])

    // The page reports nothing when a click does not work: click again, until it is full screen.
    runTimers(2)
    expect(clientMessages(pointer[0]).texts.length).toBe(2)
    pageSays('{"type":"fullscreen","on":true}')
    runTimers(2)
    expect(clientMessages(pointer[0]).texts.length).toBe(2)
    expect(fake.finished).toEqual([])

    // Next time: the saved TV first, and the saved key, so the TV does not ask again.
    mirrorStop()
    fake.conns.clear()
    fake.sent.clear()
    fake.timers = []
    mirrorStart(1920, 1080, true)
    expect(fake.udpHosts).toEqual(['10.0.0.50'])
    const again = [...fake.conns.entries()].find(([, c]) => c.port === 3000)!
    again[1].onData(again[0], accept(keyOf(clientMessages(again[0]).head)))
    expect(jsonText(clientMessages(again[0]).texts[0], 'payload.client-key')).toBe('KEY1')
    mirrorStop()
    expect(emptyBytes()).toBeDefined()
  })
})
