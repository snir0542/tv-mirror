import { ascii, bytesOf, concatBytes, hexOf, jsonText, textOf, u8, utf8 } from 'uni'
import { describe, expect, it } from 'vitest'
import { headLength, parseRequestHead, responseHead } from '../src/http'
import { clickText, openUrlMessage, parseSsap, pointerSocketMessage, registerMessage, wsTarget } from '../src/ssap'
import { acceptKey, clientHandshake, frame, handshakeAccepted, parseFrame, serverHandshake, OP_BINARY, OP_TEXT } from '../src/websocket'

describe('http', () => {
  it('finds the end of a head and parses a WebSocket upgrade', () => {
    const head = 'GET /ws HTTP/1.1\r\nHost: 10.0.0.2:8090\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n'
    expect(headLength(concatBytes([ascii(head), u8(0x81)]))).toBe(head.length)
    expect(headLength(ascii('GET / HTTP/1.1\r\n'))).toBe(-1)
    expect(parseRequestHead(head)).toEqual({ method: 'GET', path: '/ws', wsKey: 'dGhlIHNhbXBsZSBub25jZQ==' })
    expect(parseRequestHead('GET / HTTP/1.1\r\nHost: x\r\n\r\n')).toEqual({ method: 'GET', path: '/', wsKey: null })
    expect(parseRequestHead('garbage')).toBeNull()
    expect(responseHead(200, 'OK', 'text/html', 12)).toBe('HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 12\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n')
  })
})

describe('websocket (RFC 6455 vectors)', () => {
  it('computes the accept key and handshakes', () => {
    expect(acceptKey('dGhlIHNhbXBsZSBub25jZQ==')).toBe('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=')
    const reply = serverHandshake('dGhlIHNhbXBsZSBub25jZQ==')
    expect(reply).toContain('Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n')
    expect(handshakeAccepted(reply, 'dGhlIHNhbXBsZSBub25jZQ==')).toBe(true)
    expect(handshakeAccepted(reply, 'other')).toBe(false)
    expect(clientHandshake('10.0.0.5', 3000, '/', 'k')).toBe('GET / HTTP/1.1\r\nHost: 10.0.0.5:3000\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: k\r\nSec-WebSocket-Version: 13\r\n\r\n')
  })

  it('builds unmasked and masked frames', () => {
    expect(hexOf(frame(OP_TEXT, utf8('Hello'), null))).toBe('810548656c6c6f')
    expect(hexOf(frame(OP_TEXT, utf8('Hello'), bytesOf([0x37, 0xfa, 0x21, 0x3d])))).toBe('818537fa213d7f9f4d5158')
    expect(hexOf(frame(OP_BINARY, bytesOf(new Array(256).fill(0)), null)).slice(0, 8)).toBe('827e0100')
    expect(hexOf(frame(OP_BINARY, bytesOf(new Array(70000).fill(0)), null)).slice(0, 20)).toBe('827f0000000000011170')
  })

  it('parses frames, masked or not, and waits for incomplete ones', () => {
    const masked = bytesOf([0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58, 0x99])
    const f = parseFrame(masked)!
    expect(f.opcode).toBe(1)
    expect(f.fin).toBe(true)
    expect(textOf(f.payload)).toBe('Hello')
    expect(f.size).toBe(11)
    expect(parseFrame(bytesOf([0x81, 0x85, 0x37]))).toBeNull()
    const big = frame(OP_BINARY, bytesOf(new Array(300).fill(7)), null)
    expect(parseFrame(big)!.size).toBe(304)
  })
})

describe('ssap', () => {
  it('builds a PROMPT register message with the PyWebOSTV manifest', () => {
    const m = registerMessage(null)
    expect(jsonText(m, 'type')).toBe('register')
    expect(jsonText(m, 'payload.pairingType')).toBe('PROMPT')
    expect(jsonText(m, 'payload.manifest.signed.appId')).toBe('com.lge.test')
    expect(jsonText(m, 'payload.manifest.signatures.0.signature')).toMatch(/^eyJhbGdv.*oa7NQnAtw==$/)
    expect(jsonText(m, 'payload.manifest.permissions.51')).toBe('CONTROL_WOL')
    expect(jsonText(m, 'payload.client-key')).toBeNull()
    expect(jsonText(registerMessage('abc'), 'payload.client-key')).toBe('abc')
    expect(() => JSON.parse(m)).not.toThrow()
  })

  it('builds requests', () => {
    const open = openUrlMessage('open_1', 'http://10.0.0.2:8090/')
    expect(JSON.parse(open)).toEqual({ type: 'request', id: 'open_1', uri: 'ssap://system.launcher/open', payload: { target: 'http://10.0.0.2:8090/' } })
    expect(JSON.parse(pointerSocketMessage('p')).uri).toBe('ssap://com.webos.service.networkinput/getPointerInputSocket')
    expect(clickText()).toBe('type:click\n\n')
  })

  it('reads the TV replies', () => {
    expect(parseSsap('{"type":"response","id":"register_0","payload":{"pairingType":"PROMPT"}}').kind).toBe('prompt')
    const reg = parseSsap('{"type":"registered","id":"register_0","payload":{"client-key":"k1"}}')
    expect([reg.kind, reg.clientKey]).toEqual(['registered', 'k1'])
    const sock = parseSsap('{"type":"response","id":"p","payload":{"returnValue":true,"socketPath":"ws://10.0.0.5:3000/resources/abc/netinput.pointer.sock"}}')
    expect([sock.kind, sock.id, sock.socketPath]).toEqual(['response', 'p', 'ws://10.0.0.5:3000/resources/abc/netinput.pointer.sock'])
    const err = parseSsap('{"type":"error","id":"x","error":"401 insufficient permissions"}')
    expect([err.kind, err.message]).toEqual(['error', '401 insufficient permissions'])
    expect(parseSsap('nonsense').kind).toBe('other')
    expect(wsTarget('ws://10.0.0.5:3000/resources/abc/netinput.pointer.sock')).toEqual(['10.0.0.5', '3000', '/resources/abc/netinput.pointer.sock'])
  })
})
