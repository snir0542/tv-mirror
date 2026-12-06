// What the shared code needs from the phone. Each platform implements these:
//   platform.ios.tsx (Swift), platform.android.tsx (Kotlin), platform.web.tsx (preview stand-ins),
//   and tools/node-platform.ts for the Node stand-in.
//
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
