// WebSocket (RFC 6455), both ends: the phone is the server for the TV page and the
// client for the TV's control socket. Payloads that need masking are small (JSON).

import {
  byteAt, byteLength, bytesOf, concatBytes, randomBytes, base64Of, sha1Base64, sliceBytes, u16, u64, xorBytes, type Bytes,
} from 'uni'
import { headerValue } from './http'

export const OP_TEXT = 1
export const OP_BINARY = 2
export const OP_CLOSE = 8
export const OP_PING = 9
export const OP_PONG = 10

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

export interface WsFrame {
  opcode: number
  fin: boolean
  payload: Bytes
  /** Bytes of the buffer this frame used. */
  size: number
}

export function acceptKey(key: string): string {
  return sha1Base64(key + GUID)
}

export function serverHandshake(key: string): string {
  return `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`
}

/** A fresh Sec-WebSocket-Key. */
export function newKey(): string {
  return base64Of(randomBytes(16))
}

/** The client's opening request. No Origin header: the TV's control socket refuses some origins. */
export function clientHandshake(host: string, port: number, path: string, key: string): string {
  return `GET ${path} HTTP/1.1\r\nHost: ${host}:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
}

/** True when the server's reply accepts our key. */
export function handshakeAccepted(reply: string, key: string): boolean {
  const accept = headerValue(reply, 'sec-websocket-accept')
  return reply.startsWith('HTTP/1.1 101') && accept !== null && accept === acceptKey(key)
}

/** One whole frame. Servers send unmasked frames (mask null); clients must mask. */
export function frame(opcode: number, payload: Bytes, mask: Bytes | null): Bytes {
  const len = byteLength(payload)
  const maskBit = mask !== null ? 128 : 0
  let head: Bytes
  if (len < 126) {
    head = bytesOf([128 | opcode, maskBit | len])
  } else if (len < 65536) {
    head = concatBytes([bytesOf([128 | opcode, maskBit | 126]), u16(len)])
  } else {
    head = concatBytes([bytesOf([128 | opcode, maskBit | 127]), u64(len)])
  }
  if (mask === null) {
    return concatBytes([head, payload])
  }
  return concatBytes([head, mask, xorBytes(payload, mask)])
}

/** The first frame in `buf`, or null while it is incomplete. */
export function parseFrame(buf: Bytes): WsFrame | null {
  const n = byteLength(buf)
  if (n < 2) {
    return null
  }
  const b0 = byteAt(buf, 0)
  const b1 = byteAt(buf, 1)
  const masked = (b1 & 128) !== 0
  let len = b1 & 127
  let at = 2
  if (len === 126) {
    if (n < 4) {
      return null
    }
    len = byteAt(buf, 2) * 256 + byteAt(buf, 3)
    at = 4
  } else if (len === 127) {
    if (n < 10) {
      return null
    }
    len = 0
    for (let i = 2; i < 10; i++) {
      len = len * 256 + byteAt(buf, i)
    }
    at = 10
  }
  const maskAt = at
  if (masked) {
    at = at + 4
  }
  if (n < at + len) {
    return null
  }
  let payload = sliceBytes(buf, at, at + len)
  if (masked) {
    payload = xorBytes(payload, sliceBytes(buf, maskAt, maskAt + 4))
  }
  const f: WsFrame = { opcode: b0 & 15, fin: (b0 & 128) !== 0, payload: payload, size: at + len }
  return f
}
