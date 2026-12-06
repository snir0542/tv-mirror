import type { Bytes } from 'uni'

// Preview (and vitest) stand-ins for platform.ts: one fake LG TV answers the search.
// Nothing here touches the network.

export const PREVIEW_TV_IP = '192.168.1.50'
export const PREVIEW_TV_LOCATION = `http://${PREVIEW_TV_IP}:1990/description.xml`

export const PREVIEW_REPLY =
  'HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nEXT:\r\n' +
  `LOCATION: ${PREVIEW_TV_LOCATION}\r\n` +
  'SERVER: Linux/3.10 UPnP/1.0 LGE WebOS TV/Version 0.9\r\n' +
  'ST: urn:schemas-upnp-org:device:MediaRenderer:1\r\n' +
  'USN: uuid:preview::urn:schemas-upnp-org:device:MediaRenderer:1\r\n\r\n'

export const PREVIEW_DESCRIPTION =
  '<?xml version="1.0"?>\n<root xmlns="urn:schemas-upnp-org:device-1-0">\n<device>\n' +
  '<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>\n' +
  '<friendlyName>[LG] webOS TV (preview)</friendlyName>\n<manufacturer>LG Electronics.</manufacturer>\n' +
  '<modelName>LG TV</modelName>\n</device>\n</root>\n'

export function localIp(): string | null {
  return '192.168.1.10'
}

export function udpSearch(
  hosts: string[],
  _messages: string[],
  _seconds: number,
  onReply: (from: string, text: string) => void,
  onDone: () => void,
): void {
  setTimeout(() => {
    if (hosts.includes(PREVIEW_TV_IP)) onReply(PREVIEW_TV_IP, PREVIEW_REPLY)
    onDone()
  }, 300)
}

export function httpGet(url: string, _seconds: number, onDone: (status: number, body: string) => void): void {
  setTimeout(() => (url === PREVIEW_TV_LOCATION ? onDone(200, PREVIEW_DESCRIPTION) : onDone(0, '')), 50)
}

export function logLine(text: string): void {
  console.log(`[tvmirror] ${text}`)
}

// The rest of the contract: the preview cannot open sockets or capture the screen.
// Mirroring itself is tested in Node with tools/standin.ts.

export function tcpListen(_port: number, _onAccept: (conn: number) => void, _onData: (conn: number, data: Bytes) => void, _onClose: (conn: number) => void): boolean {
  return false
}

export function stopListening(): void {}

export function tcpConnect(
  _host: string,
  _port: number,
  _seconds: number,
  onOpen: (conn: number) => void,
  _onData: (conn: number, data: Bytes) => void,
  _onClose: (conn: number) => void,
): void {
  setTimeout(() => onOpen(-1), 20)
}

export function tcpSend(_conn: number, _data: Bytes): void {}

export function tcpBacklog(_conn: number): number {
  return 0
}

export function tcpClose(_conn: number): void {}

export function after(seconds: number, run: () => void): void {
  setTimeout(run, seconds * 1000)
}

export function nowSeconds(): number {
  return performance.now() / 1000
}

const store = new Map<string, string>()

export function loadText(key: string): string | null {
  return store.get(key) ?? null
}

export function saveText(key: string, value: string): void {
  store.set(key, value)
}

export function requestKeyframe(): void {}

export function setBitrate(_bitsPerSecond: number): void {}

export function finishMirroring(message: string): void {
  console.log(`[tvmirror] finished: ${message}`)
}
