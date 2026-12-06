// A fake LG TV control socket (SSAP on port 3000), written independently of src/ with
// Node's crypto, to test a phone or the Android emulator end to end without a TV:
//
//   npx tsx tools/fake-tv.ts [hostThePhoneUsesForThisPc]     (emulator: 10.0.2.2, the default)
//
// It asks for pairing like the TV, registers, prints the URL the phone asks it to open,
// hands out a pointer socket and prints the clicks. Open the printed URL in Chrome
// yourself (for the emulator: adb forward tcp:8090 tcp:8090, then http://127.0.0.1:8090/).

import crypto from 'node:crypto'
import net from 'node:net'

const host = process.argv[2] ?? '10.0.2.2'
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const log = (text: string) => console.log(`[fake-tv ${new Date().toISOString().slice(11, 19)}] ${text}`)

function textFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8')
  const head = payload.length < 126 ? Buffer.from([0x81, payload.length]) : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 255])
  return Buffer.concat([head, payload])
}

const server = net.createServer((sock) => {
  let buf = Buffer.alloc(0)
  let path = ''
  let upgraded = false
  const send = (obj: unknown) => sock.write(textFrame(JSON.stringify(obj)))

  const handle = (text: string) => {
    if (path !== '/') {
      log(`pointer socket got ${JSON.stringify(text)}`)
      return
    }
    const m = JSON.parse(text)
    if (m.type === 'register') {
      log(`register (client-key: ${m.payload?.['client-key'] ?? 'none'}, ${text.length} bytes)`)
      send({ type: 'response', id: m.id, payload: { pairingType: 'PROMPT' } })
      setTimeout(() => send({ type: 'registered', id: m.id, payload: { 'client-key': 'FAKEKEY' } }), 500)
    } else if (m.uri === 'ssap://system.launcher/open') {
      log(`OPEN ${m.payload?.target}`)
      send({ type: 'response', id: m.id, payload: { returnValue: true } })
    } else if (typeof m.uri === 'string' && m.uri.endsWith('getPointerInputSocket')) {
      log('pointer socket requested')
      send({ type: 'response', id: m.id, payload: { returnValue: true, socketPath: `ws://${host}:3000/resources/fake/netinput.pointer.sock` } })
    } else {
      log(`other: ${text.slice(0, 200)}`)
    }
  }

  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d])
    if (!upgraded) {
      const end = buf.indexOf('\r\n\r\n')
      if (end < 0) return
      const head = buf.subarray(0, end).toString('latin1')
      buf = buf.subarray(end + 4)
      path = head.split(' ')[1] ?? ''
      const key = /Sec-WebSocket-Key: (\S+)/i.exec(head)?.[1]
      if (!key) {
        sock.destroy()
        return
      }
      const accept = crypto.createHash('sha1').update(key + GUID).digest('base64')
      sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
      upgraded = true
      log(`WebSocket ${path}`)
    }
    while (buf.length >= 2) {
      const masked = (buf[1] & 0x80) !== 0
      let len = buf[1] & 0x7f
      let at = 2
      if (len === 126) {
        if (buf.length < 4) return
        len = buf.readUInt16BE(2)
        at = 4
      } else if (len === 127) {
        if (buf.length < 10) return
        len = Number(buf.readBigUInt64BE(2))
        at = 10
      }
      const maskAt = at
      if (masked) at += 4
      if (buf.length < at + len) return
      const payload = Buffer.from(buf.subarray(at, at + len))
      if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= buf[maskAt + (i % 4)]
      if (!masked) log('protocol error: a client frame was not masked')
      const opcode = buf[0] & 15
      buf = buf.subarray(at + len)
      if (opcode === 1) handle(payload.toString('utf8'))
    }
  })
  sock.on('error', () => {})
})

server.listen(3000, '127.0.0.1', () => log(`listening on 127.0.0.1:3000 (the phone reaches it as ${host})`))
