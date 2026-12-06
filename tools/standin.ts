// A stand-in for the phone, on the PC: runs the same src/mirror.ts (through Vite, with
// tools/node-platform.ts as the platform) and feeds it live H.264 + AAC from ffmpeg.
//
//   npx tsx tools/standin.ts --local [--seconds 60]   serve the page on 127.0.0.1:8090; open it in Chrome
//   npx tsx tools/standin.ts --tv    [--seconds 600]  find the TV, pair, open the page on the TV
//
// ffmpeg's keyframes come every 15 frames on their own (it cannot take keyframe requests),
// which is what the phones' encoders do too.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer, type Plugin } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const withTv = args.includes('--tv')
const secondsArg = args.indexOf('--seconds')
const seconds = secondsArg >= 0 ? Number(args[secondsArg + 1]) : withTv ? 600 : 60
const width = 1920
const height = 1080

/** Imports of ./platform from src/ get the Node implementation. */
const nodePlatform: Plugin = {
  name: 'tv-mirror-node-platform',
  enforce: 'pre',
  resolveId(source, importer) {
    if (source === './platform' && importer && importer.replace(/\\/g, '/').includes('/src/')) return path.join(root, 'tools', 'node-platform.ts')
    return null
  },
}

const vite = await createServer({
  root,
  configFile: false,
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  plugins: [nodePlatform],
  resolve: { extensions: ['.ts', '.tsx', '.mjs', '.js', '.json'] },
  ssr: { noExternal: ['uni'] },
  optimizeDeps: { noDiscovery: true, include: [] },
})
const mirror = await vite.ssrLoadModule('/src/mirror.ts')
const platform = await vite.ssrLoadModule(path.join(root, 'tools', 'node-platform.ts'))

let bitrateRequests = 0
platform.hooks.bitrate = (bps: number) => {
  bitrateRequests++
  console.log(`[encoder] bitrate ${bps}`)
}
platform.hooks.keyframe = () => console.log('[encoder] keyframe requested')
platform.hooks.finish = (message: string) => {
  console.log(`[finish] ${message}`)
  stop(1)
}
if (!withTv) platform.hooks.ip = '127.0.0.1'

// ---------------------------------------------------------------- ffmpeg sources

function ffmpeg(argv: string[]): ChildProcessWithoutNullStreams {
  const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...argv])
  p.stderr.on('data', (d) => process.stderr.write(`[ffmpeg] ${d}`))
  return p
}

const video = ffmpeg([
  '-re', '-f', 'lavfi', '-i', `testsrc=size=${width}x${height}:rate=30`,
  '-c:v', 'libx264', '-profile:v', 'main', '-level', '4.0', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-tune', 'zerolatency',
  '-bf', '0', '-g', '15', '-keyint_min', '15', '-sc_threshold', '0', '-b:v', '3M', '-maxrate', '3M', '-bufsize', '1M',
  '-x264-params', 'aud=1:repeat-headers=1:sliced-threads=0', '-f', 'h264', 'pipe:1',
])
const audio = ffmpeg([
  '-re', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-ac', '2', '-c:a', 'aac', '-b:a', '128k', '-f', 'adts', 'pipe:1',
])

let sps = new Uint8Array(0)
let pps = new Uint8Array(0)
let pending = Buffer.alloc(0)
let unit: Buffer[] = []
let frames = 0

function startCode(b: Buffer, from: number): number {
  for (let i = from; i + 3 <= b.length; i++) if (b[i] === 0 && b[i + 1] === 0 && b[i + 2] === 1) return i
  return -1
}

function flushUnit(): void {
  const vcl = unit.filter((n) => (n[0] & 31) === 1 || (n[0] & 31) === 5)
  if (!vcl.length) {
    unit = []
    return
  }
  const key = vcl.some((n) => (n[0] & 31) === 5)
  const avcc = Buffer.concat(vcl.flatMap((n) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(n.length)
    return [len, n]
  }))
  frames++
  mirror.mirrorVideo(new Uint8Array(avcc), performance.now() / 1000, key, sps, pps)
  unit = []
}

video.stdout.on('data', (chunk: Buffer) => {
  pending = Buffer.concat([pending, chunk])
  let start = startCode(pending, 0)
  while (start >= 0) {
    const next = startCode(pending, start + 3)
    if (next < 0) break
    let end = next
    while (end > start + 3 && pending[end - 1] === 0) end--
    const nal = pending.subarray(start + 3, end)
    const type = nal[0] & 31
    if (type === 9) flushUnit()
    else if (type === 7) sps = new Uint8Array(nal)
    else if (type === 8) pps = new Uint8Array(nal)
    else unit.push(Buffer.from(nal))
    pending = pending.subarray(next)
    start = 0
  }
})

let adts = Buffer.alloc(0)
audio.stdout.on('data', (chunk: Buffer) => {
  adts = Buffer.concat([adts, chunk])
  while (adts.length >= 7) {
    const len = ((adts[3] & 3) << 11) | (adts[4] << 3) | (adts[5] >> 5)
    if (adts.length < len) break
    const header = (adts[1] & 1) === 1 ? 7 : 9
    mirror.mirrorAudio(new Uint8Array(adts.subarray(header, len)), performance.now() / 1000)
    adts = adts.subarray(len)
  }
})

function stop(code: number): void {
  video.kill()
  audio.kill()
  mirror.mirrorStop()
  console.log(`[standin] ${frames} video frames, ${bitrateRequests} bitrate changes`)
  setTimeout(() => process.exit(code), 300)
}

mirror.mirrorStart(width, height, withTv)
console.log(withTv ? '[standin] looking for the TV…' : '[standin] open http://127.0.0.1:8090/ in Chrome')
setTimeout(() => stop(0), seconds * 1000)
