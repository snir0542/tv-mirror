// platform.ts for Node: lets tools/standin.ts run the shared code on the PC.
import dgram from 'node:dgram'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Bytes } from 'uni'

const raw = (b: Bytes): Uint8Array => b as unknown as Uint8Array
const wrap = (a: Uint8Array): Bytes => a as unknown as Bytes
const storeFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '.out', 'store.json')

/** Hooks the stand-in sets: what "the encoder" does with keyframe and bitrate requests, and how a finish is shown. */
export const hooks = {
  keyframe: () => {},
  bitrate: (_bps: number) => {},
  finish: (message: string) => console.log(`[finish] ${message}`),
  ip: null as string | null,
}

export function localIp(): string | null {
  if (hooks.ip) return hooks.ip
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && /^(192\.168|10\.|172\.)/.test(a.address)) return a.address
  }
  return null
}

export function udpSearch(hosts: string[], messages: string[], seconds: number, onReply: (from: string, text: string) => void, onDone: () => void): void {
  const sock = dgram.createSocket('udp4')
  sock.on('message', (msg, info) => onReply(info.address, msg.toString('utf8')))
  sock.on('error', () => {})
  sock.bind(() => {
    for (const round of [0, 300]) {
      setTimeout(() => {
        for (const h of hosts) for (const m of messages) sock.send(m, 1900, h, () => {})
      }, round)
    }
  })
  setTimeout(() => {
    sock.close()
    onDone()
  }, 300 + seconds * 1000)
}

export function httpGet(url: string, seconds: number, onDone: (status: number, body: string) => void): void {
  fetch(url, { signal: AbortSignal.timeout(seconds * 1000) })
    .then(async (r) => onDone(r.status, await r.text()))
    .catch(() => onDone(0, ''))
}

export function logLine(text: string): void {
  console.log(`[tvmirror] ${text}`)
}

let nextId = 1
const sockets = new Map<number, net.Socket>()
let server: net.Server | null = null
const accepted = new Set<number>()

function track(sock: net.Socket, onData: (conn: number, data: Bytes) => void, onClose: (conn: number) => void): number {
  const id = nextId++
  sockets.set(id, sock)
  sock.setNoDelay(true)
  sock.on('data', (d) => onData(id, wrap(new Uint8Array(d))))
  sock.on('close', () => {
    sockets.delete(id)
    accepted.delete(id)
    onClose(id)
  })
  sock.on('error', () => {})
  return id
}

export function tcpListen(port: number, onAccept: (conn: number) => void, onData: (conn: number, data: Bytes) => void, onClose: (conn: number) => void): boolean {
  server = net.createServer((sock) => {
    const id = track(sock, onData, onClose)
    accepted.add(id)
    onAccept(id)
  })
  server.on('error', (e) => console.log(`[tvmirror] server error: ${e.message}`))
  server.listen(port, '0.0.0.0')
  return true
}

export function stopListening(): void {
  server?.close()
  server = null
  for (const id of accepted) sockets.get(id)?.destroy()
}

export function tcpConnect(host: string, port: number, seconds: number, onOpen: (conn: number) => void, onData: (conn: number, data: Bytes) => void, onClose: (conn: number) => void): void {
  const sock = net.connect({ host, port })
  let opened = false
  const timer = setTimeout(() => {
    if (!opened) {
      sock.destroy()
      onOpen(-1)
    }
  }, seconds * 1000)
  sock.on('connect', () => {
    opened = true
    clearTimeout(timer)
    onOpen(track(sock, onData, onClose))
  })
  sock.on('error', () => {
    if (!opened) {
      opened = true
      clearTimeout(timer)
      onOpen(-1)
    }
  })
}

export function tcpSend(conn: number, data: Bytes): void {
  sockets.get(conn)?.write(raw(data))
}

export function tcpBacklog(conn: number): number {
  return sockets.get(conn)?.writableLength ?? 0
}

export function tcpClose(conn: number): void {
  sockets.get(conn)?.end()
}

export function after(seconds: number, run: () => void): void {
  setTimeout(run, seconds * 1000)
}

export function nowSeconds(): number {
  return performance.now() / 1000
}

function store(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(storeFile, 'utf8'))
  } catch {
    return {}
  }
}

export function loadText(key: string): string | null {
  return store()[key] ?? null
}

export function saveText(key: string, value: string): void {
  const s = store()
  s[key] = value
  fs.mkdirSync(path.dirname(storeFile), { recursive: true })
  fs.writeFileSync(storeFile, JSON.stringify(s, null, 2))
}

export function requestKeyframe(): void {
  hooks.keyframe()
}

export function setBitrate(bitsPerSecond: number): void {
  hooks.bitrate(bitsPerSecond)
}

export function finishMirroring(message: string): void {
  hooks.finish(message)
}
