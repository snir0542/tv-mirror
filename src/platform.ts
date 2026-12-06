// What the shared code needs from the phone. Each platform implements these:
//   platform.ios.tsx (Swift), platform.android.tsx (Kotlin), platform.web.tsx (preview stand-ins),
//   and tools/node-platform.ts for the Node stand-in.
//
import type { Bytes } from 'uni'

// Threading: all shared code runs on the main thread. Platform functions do their I/O
// elsewhere and call back on the main thread.

/** The phone's IPv4 address on Wi-Fi, or null when there is none. */
export declare function localIp(): string | null

/**
 * Sends every message to UDP port 1900 of every host, calls onReply(fromIp, text) for each
 * answer that arrives within `seconds`, then calls onDone.
 */
export declare function udpSearch(
  hosts: string[],
  messages: string[],
  seconds: number,
  onReply: (from: string, text: string) => void,
  onDone: () => void,
): void

/** HTTP GET with a timeout. Status 0 when the request failed. */
export declare function httpGet(url: string, seconds: number, onDone: (status: number, body: string) => void): void

/** One line in the system log (Console.app / logcat), tagged tvmirror. */
export declare function logLine(text: string): void

// ---------------------------------------------------------------- TCP (connection ids are positive numbers)

/** Starts the TCP server for the TV page. False when the port is taken. */
export declare function tcpListen(
  port: number,
  onAccept: (conn: number) => void,
  onData: (conn: number, data: Bytes) => void,
  onClose: (conn: number) => void,
): boolean

/** Stops the server and closes every connection it accepted. */
export declare function stopListening(): void

/** Connects to host:port; onOpen gets -1 when that failed within `seconds`. */
export declare function tcpConnect(
  host: string,
  port: number,
  seconds: number,
  onOpen: (conn: number) => void,
  onData: (conn: number, data: Bytes) => void,
  onClose: (conn: number) => void,
): void

/** Queues bytes on a connection, in order. */
export declare function tcpSend(conn: number, data: Bytes): void

/** Bytes queued on a connection and not yet sent. */
export declare function tcpBacklog(conn: number): number

/** Closes a connection after what was queued has been sent. */
export declare function tcpClose(conn: number): void

// ---------------------------------------------------------------- time and storage

/** Runs `run` on the main thread after `seconds`. */
export declare function after(seconds: number, run: () => void): void

/** The host clock in seconds: the same clock as the capture timestamps. */
export declare function nowSeconds(): number

/** Small persistent settings (the last TV, the TV's client key). */
export declare function loadText(key: string): string | null
export declare function saveText(key: string, value: string): void

// ---------------------------------------------------------------- the capture side (broadcast extension / service)

export declare function requestKeyframe(): void
export declare function setBitrate(bitsPerSecond: number): void
/** Ends the broadcast and shows `message` to the user. */
export declare function finishMirroring(message: string): void
