// Finding TVs on the Wi-Fi network, written once for iPhone and Android.
//
// iOS lets an app send multicast only with an entitlement a free Apple account cannot
// get, so SSDP's usual multicast M-SEARCH is out. Instead every address of the phone's
// /24 gets a unicast M-SEARCH on port 1900; UPnP devices answer those too. Each answer
// points (LOCATION) at a device description, which has the TV's name and maker.

import { headerValue } from './http'
import { httpGet, localIp, tcpClose, tcpConnect, udpSearch } from './platform'

export interface TvInfo {
  name: string
  host: string
  location: string
  manufacturer: string
}

/** What we search for: DLNA renderers (every smart TV) and LG's webOS second-screen service. */
export const SEARCH_TARGETS: string[] = ['urn:schemas-upnp-org:device:MediaRenderer:1', 'urn:lge-com:service:webos-second-screen:1']

export function searchMessage(target: string): string {
  return `M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ${target}\r\n\r\n`
}

/** The LOCATION of an SSDP search reply, or null when it is not a 200 reply with one. */
export function locationOf(reply: string): string | null {
  if (!reply.startsWith('HTTP/1.1 200')) {
    return null
  }
  const location = headerValue(reply, 'location')
  if (location === null || !location.startsWith('http://')) {
    return null
  }
  return location
}

/** The host part of an http:// URL ("http://192.168.1.5:1234/x" → "192.168.1.5"). */
export function hostOf(url: string): string {
  const start = url.indexOf('://') + 3
  let end = start
  while (end < url.length && url.slice(end, end + 1) !== ':' && url.slice(end, end + 1) !== '/') {
    end = end + 1
  }
  return url.slice(start, end)
}

function decodeEntities(text: string): string {
  return text
    .split('&lt;').join('<')
    .split('&gt;').join('>')
    .split('&quot;').join('"')
    .split('&apos;').join("'")
    .split('&amp;').join('&')
}

/** The text of the first <tag>…</tag> in an XML document, or null. */
export function xmlText(xml: string, tag: string): string | null {
  const open = xml.indexOf(`<${tag}>`)
  if (open < 0) {
    return null
  }
  const start = open + tag.length + 2
  const close = xml.indexOf(`</${tag}>`, start)
  if (close < 0) {
    return null
  }
  return decodeEntities(xml.slice(start, close).trim())
}

/** A TV from its UPnP device description, or null when it is not a device description. */
export function parseDescription(xml: string, location: string): TvInfo | null {
  const name = xmlText(xml, 'friendlyName')
  if (name === null) {
    return null
  }
  const maker = xmlText(xml, 'manufacturer')
  const tv: TvInfo = { name: name, host: hostOf(location), location: location, manufacturer: maker !== null ? maker : '' }
  return tv
}

/** Every other address of the phone's /24 network (x.y.z.1 to x.y.z.254). */
export function hostsAround(ip: string): string[] {
  const parts = ip.split('.')
  if (parts.length !== 4) {
    return []
  }
  const prefix = `${parts[0]}.${parts[1]}.${parts[2]}.`
  let hosts: string[] = []
  for (let i = 1; i < 255; i++) {
    const host = prefix + i
    if (host !== ip) {
      hosts = [...hosts, host]
    }
  }
  return hosts
}

export function isLg(tv: TvInfo): boolean {
  const text = `${tv.manufacturer} ${tv.name}`.toLowerCase()
  return text.includes('lg ') || text.includes('lg electronics') || text.includes('webos') || text.startsWith('[lg]')
}

/** The TV to mirror to: the last one used if it answered, else the first LG TV, else the first TV. */
export function pickTv(tvs: TvInfo[], lastHost: string | null): TvInfo | null {
  for (const tv of tvs) {
    if (lastHost !== null && tv.host === lastHost) {
      return tv
    }
  }
  for (const tv of tvs) {
    if (isLg(tv)) {
      return tv
    }
  }
  if (tvs.length > 0) {
    return tvs[0]
  }
  return null
}

/** The search result as one line per TV, for the screen. */
export function tvsText(tvs: TvInfo[]): string {
  if (tvs.length === 0) {
    return 'לא נמצאה טלוויזיה. בדקו שהטלוויזיה דולקת ושהטלפון באותה רשת Wi-Fi (ובאייפון: שהותרה גישה לרשת המקומית).'
  }
  return tvs.map((tv) => `${tv.name} (${tv.host})`).join('\n')
}

/** Searches `hosts` (default: the phone's /24) and describes every device that answers. */
export function findTvs(hosts: string[], seconds: number, onDone: (tvs: TvInfo[]) => void): void {
  let targets = hosts
  if (targets.length === 0) {
    const ip = localIp()
    if (ip === null) {
      onDone([])
      return
    }
    targets = hostsAround(ip)
  }
  let seen: string[] = []
  let locations: string[] = []
  udpSearch(targets, SEARCH_TARGETS.map((t) => searchMessage(t)), seconds, (from, text) => {
    const location = locationOf(text)
    if (location !== null && !seen.includes(from)) {
      seen = [...seen, from]
      locations = [...locations, location]
    }
  }, () => {
    describeAll(locations, [], (tvs) => {
      if (tvs.length > 0) {
        onDone(tvs)
      } else {
        // Nothing answered M-SEARCH: a webOS TV still accepts TCP on its control port.
        probeTvs(targets, 1.5, onDone)
      }
    })
  })
}

/** Hosts that accept a TCP connection on LG's control port (3000): webOS TVs. */
export function probeTvs(hosts: string[], seconds: number, onDone: (tvs: TvInfo[]) => void): void {
  let pending = hosts.length
  let found: TvInfo[] = []
  if (pending === 0) {
    onDone([])
    return
  }
  for (const host of hosts) {
    tcpConnect(host, 3000, seconds, (conn) => {
      if (conn >= 0) {
        tcpClose(conn)
        const tv: TvInfo = { name: 'LG webOS TV', host: host, location: '', manufacturer: 'LG' }
        found = [...found, tv]
      }
      pending = pending - 1
      if (pending === 0) {
        onDone(found)
      }
    }, (conn, data) => {}, (conn) => {})
  }
}

function describeAll(locations: string[], found: TvInfo[], onDone: (tvs: TvInfo[]) => void): void {
  if (locations.length === 0) {
    onDone(found)
    return
  }
  const location = locations[0]
  const rest = locations.slice(1)
  httpGet(location, 3, (status, body) => {
    const tv = status === 200 ? parseDescription(body, location) : null
    describeAll(rest, tv !== null ? [...found, tv] : found, onDone)
  })
}
