// Writes test/golden/vectors.json: outputs of the shared TypeScript for fixed inputs.
// The generated Kotlin (android/app/src/test) and Swift (ios/Tests) must produce exactly
// the same values from the same inputs: that is what "one codebase" means in bytes.
//
//   npx tsx tools/golden.ts      (vitest checks the file is up to date: test/golden.test.ts)

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export async function computeVectors(): Promise<Record<string, string>> {
  const vite = await createServer({
    root, configFile: false, logLevel: 'error', appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    resolve: { extensions: ['.web.tsx', '.web.ts', '.ts', '.tsx', '.js'] },
    ssr: { noExternal: ['uni'] }, optimizeDeps: { noDiscovery: true, include: [] },
  })
  try {
    const load = (p: string) => vite.ssrLoadModule(p)
    const uni = await load('uni')
    const ws = await load('/src/websocket.ts')
    const ssap = await load('/src/ssap.ts')
    const disc = await load('/src/discovery.ts')
    const http = await load('/src/http.ts')
    const fmp4 = await load('/src/fmp4.ts')
    const filler = await load('/src/filler.ts')
    const session = await load('/src/session.ts')

    const clip = filler.filler1080()
    const sps = uni.bytesFromBase64(clip.sps)
    const pps = uni.bytesFromBase64(clip.pps)
    const gop = [0, 1, 2].map((i: number) => ({ data: uni.bytesFromBase64(clip.frames[i]), duration: 3000, key: i === 0 }))
    const xml = '<root><device><friendlyName>[LG] webOS TV &amp; Co</friendlyName><manufacturer>LG Electronics.</manufacturer></device></root>'
    const reply = 'HTTP/1.1 200 OK\r\nLocation: http://192.168.1.50:1990/d.xml\r\nST: x\r\n\r\n'
    const hello = session.onHello(session.newSession(1920, 1080, 0), true)
    const live = session.onVideo(session.onGolive(hello.state).state, { data: uni.ascii('frame'), host: 100, key: true }, sps, pps)

    return {
      'runtime.u64': uni.hexOf(uni.u64(1099511627781)),
      'runtime.sha1': uni.sha1Base64('dGhlIHNhbXBsZSBub25jZQ==258EAFA5-E914-47DA-95CA-C5AB0DC85B11'),
      'runtime.json': `${uni.jsonText('{"a":{"b":[1,{"c":"x"}]},"n":2.5}', 'a.b.1.c')}|${uni.jsonNumber('{"n":2.5}', 'n')}`,
      'runtime.quote': uni.jsonQuote('a"b\\c\nשלום'),
      'ws.accept': ws.acceptKey('dGhlIHNhbXBsZSBub25jZQ=='),
      'ws.frame.masked': uni.hexOf(ws.frame(1, uni.utf8('Hello'), uni.bytesOf([55, 250, 33, 61]))),
      'ws.frame.long': uni.hexOf(uni.sliceBytes(ws.frame(2, uni.bytesOf(new Array(300).fill(7)), null), 0, 8)),
      'ws.parse': `${ws.parseFrame(uni.bytesOf([129, 133, 55, 250, 33, 61, 127, 159, 77, 81, 88])).size}|${uni.textOf(ws.parseFrame(uni.bytesOf([129, 133, 55, 250, 33, 61, 127, 159, 77, 81, 88])).payload)}`,
      'ssap.register': ssap.registerMessage('abc'),
      'ssap.open': ssap.openUrlMessage('open_1', 'http://192.168.1.10:8090/'),
      'ssap.parse': (() => {
        const r = ssap.parseSsap('{"type":"response","id":"p","payload":{"socketPath":"ws://10.0.0.5:3000/x"}}')
        return `${r.kind}|${r.id}|${r.socketPath}`
      })(),
      'disc.search': disc.searchMessage('urn:schemas-upnp-org:device:MediaRenderer:1'),
      'disc.location': disc.locationOf(reply) ?? 'null',
      'disc.describe': (() => {
        const tv = disc.parseDescription(xml, 'http://192.168.1.50:1990/d.xml')
        return `${tv.name}|${tv.host}|${tv.manufacturer}`
      })(),
      'disc.hosts': `${disc.hostsAround('10.0.0.7').length}|${disc.hostsAround('10.0.0.7')[252]}`,
      'http.head': http.responseHead(200, 'OK', 'text/html', 12),
      'fmp4.videoInit': uni.hexOf(fmp4.videoInit(sps, pps, 1920, 1080)),
      'fmp4.audioInit': uni.hexOf(fmp4.audioInit(uni.bytesFromBase64(filler.SILENT_AAC_ASC), 2, 48000)),
      'fmp4.fragment': uni.hexOf(fmp4.fragment(7, 4294967296 + 5, gop)),
      'fmp4.codec': fmp4.avcCodec(sps),
      'session.hello': `${hello.actions.length}|${hello.state.videoPos}|${hello.state.audioPos}|${hello.actions[0].text}|${uni.hexOf(hello.actions[4].data).length}`,
      'session.live': `${live.state.offset}|${live.actions.length}|${live.actions[0].kind}|${uni.byteLength(live.actions[0].data)}`,
    }
  } finally {
    await vite.close()
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const vectors = await computeVectors()
  const out = path.join(root, 'test', 'golden', 'vectors.json')
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, JSON.stringify(vectors, null, 2) + '\n')
  console.log(`test/golden/vectors.json: ${Object.keys(vectors).length} vectors`)
}
