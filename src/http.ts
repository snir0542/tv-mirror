// The little HTTP the phone needs: read a request head, write a response head.

import { ascii, indexOfBytes, type Bytes } from 'uni'

export interface HttpRequest {
  method: string
  path: string
  /** Sec-WebSocket-Key when the request asks to upgrade to a WebSocket, else null. */
  wsKey: string | null
}

/** The value of a header in an HTTP-like message, any case, or null. */
export function headerValue(message: string, name: string): string | null {
  const wanted = name.toLowerCase()
  for (const line of message.split('\n')) {
    const colon = line.indexOf(':')
    if (colon > 0 && line.slice(0, colon).trim().toLowerCase() === wanted) {
      return line.slice(colon + 1).trim()
    }
  }
  return null
}

/** Bytes up to and including the blank line that ends a head, or -1 while it is incomplete. */
export function headLength(buf: Bytes): number {
  const at = indexOfBytes(buf, ascii('\r\n\r\n'), 0)
  if (at < 0) {
    return -1
  }
  return at + 4
}

export function parseRequestHead(head: string): HttpRequest | null {
  const firstEnd = head.indexOf('\r\n')
  const first = firstEnd < 0 ? head : head.slice(0, firstEnd)
  const parts = first.split(' ')
  if (parts.length < 3 || !parts[2].startsWith('HTTP/')) {
    return null
  }
  const upgrade = headerValue(head, 'upgrade')
  const isWs = upgrade !== null && upgrade.toLowerCase() === 'websocket'
  const request: HttpRequest = { method: parts[0], path: parts[1], wsKey: isWs ? headerValue(head, 'sec-websocket-key') : null }
  return request
}

export function responseHead(status: number, reason: string, contentType: string, length: number): string {
  return `HTTP/1.1 ${status} ${reason}\r\nContent-Type: ${contentType}\r\nContent-Length: ${length}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n`
}
