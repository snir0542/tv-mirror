import { describe, expect, it } from 'vitest'
import {
  findTvs, hostOf, hostsAround, isLg, locationOf, parseDescription, pickTv, searchMessage, tvsText, xmlText,
  type TvInfo,
} from '../src/discovery'
import { headerValue } from '../src/http'
import { PREVIEW_DESCRIPTION, PREVIEW_REPLY, PREVIEW_TV_IP, PREVIEW_TV_LOCATION } from '../src/platform.web'

const lg: TvInfo = { name: '[LG] webOS TV OLED55B7V', host: '192.168.1.122', location: 'http://192.168.1.122:1990/x.xml', manufacturer: 'LG Electronics.' }
const other: TvInfo = { name: 'Living Room', host: '192.168.1.40', location: 'http://192.168.1.40:8080/d.xml', manufacturer: 'Samsung Electronics' }

describe('discovery: SSDP', () => {
  it('builds an M-SEARCH with CRLF line endings', () => {
    expect(searchMessage('urn:x:1')).toBe('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: urn:x:1\r\n\r\n')
  })

  it('reads LOCATION from a 200 reply, any header case', () => {
    expect(locationOf(PREVIEW_REPLY)).toBe(PREVIEW_TV_LOCATION)
    expect(locationOf(PREVIEW_REPLY.replace('LOCATION:', 'Location:'))).toBe(PREVIEW_TV_LOCATION)
    expect(locationOf('HTTP/1.1 404 Not Found\r\nLOCATION: http://x/\r\n\r\n')).toBeNull()
    expect(locationOf('NOTIFY * HTTP/1.1\r\n\r\n')).toBeNull()
    expect(headerValue('A: 1\r\nST:  two words \r\n', 'st')).toBe('two words')
  })

  it('parses a device description', () => {
    expect(xmlText('<a><b> x &amp; y </b></a>', 'b')).toBe('x & y')
    expect(parseDescription(PREVIEW_DESCRIPTION, PREVIEW_TV_LOCATION)).toEqual({
      name: '[LG] webOS TV (preview)', host: PREVIEW_TV_IP, location: PREVIEW_TV_LOCATION, manufacturer: 'LG Electronics.',
    })
    expect(parseDescription('<html>no</html>', PREVIEW_TV_LOCATION)).toBeNull()
    expect(hostOf('http://10.0.0.7/desc.xml')).toBe('10.0.0.7')
  })
})

describe('discovery: hosts and choice', () => {
  it('lists the other 253 addresses of the /24', () => {
    const hosts = hostsAround('192.168.1.10')
    expect(hosts.length).toBe(253)
    expect(hosts[0]).toBe('192.168.1.1')
    expect(hosts).not.toContain('192.168.1.10')
    expect(hosts[hosts.length - 1]).toBe('192.168.1.254')
    expect(hostsAround('bad')).toEqual([])
  })

  it('prefers the last TV, then an LG TV, then any TV', () => {
    expect(isLg(lg)).toBe(true)
    expect(isLg(other)).toBe(false)
    expect(pickTv([other, lg], null)).toBe(lg)
    expect(pickTv([other, lg], '192.168.1.40')).toBe(other)
    expect(pickTv([other], '10.0.0.1')).toBe(other)
    expect(pickTv([], null)).toBeNull()
  })

  it('describes the result in one line per TV', () => {
    expect(tvsText([lg, other])).toBe('[LG] webOS TV OLED55B7V (192.168.1.122)\nLiving Room (192.168.1.40)')
    expect(tvsText([])).toContain('לא נמצאה טלוויזיה')
  })

  it('finds the preview TV through the platform functions', async () => {
    const tvs = await new Promise<TvInfo[]>((resolve) => findTvs([], 1, resolve))
    expect(tvs.map((t) => t.host)).toEqual([PREVIEW_TV_IP])
  })
})
