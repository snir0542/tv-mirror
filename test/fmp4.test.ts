import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { byteAt, byteLength, bytesFromBase64, concatBytes, hexOf, sliceBytes, textOf, type Bytes } from 'uni'
import { describe, expect, it } from 'vitest'
import { filler1080, SILENT_AAC_ASC, SILENT_AAC_FRAME, FILLER_FRAMES } from '../src/filler'
import { audioInit, avcCodec, box, fragment, videoInit, type Sample } from '../src/fmp4'

/** Top-level boxes: [type, size] pairs, checking that the sizes add up. */
function boxes(b: Bytes, from = 0, to = byteLength(b)): [string, number][] {
  const out: [string, number][] = []
  let at = from
  while (at < to) {
    const size = ((byteAt(b, at) * 256 + byteAt(b, at + 1)) * 256 + byteAt(b, at + 2)) * 256 + byteAt(b, at + 3)
    out.push([textOf(sliceBytes(b, at + 4, at + 8)), size])
    expect(size).toBeGreaterThanOrEqual(8)
    at += size
  }
  expect(at).toBe(to)
  return out
}

const v = filler1080()
const sps = bytesFromBase64(v.sps)
const pps = bytesFromBase64(v.pps)

function fillerFragments(): Bytes[] {
  const out: Bytes[] = []
  for (let g = 0; g < FILLER_FRAMES / 15; g++) {
    const samples: Sample[] = v.frames.slice(g * 15, g * 15 + 15).map((f, i) => ({ data: bytesFromBase64(f), duration: 3000, key: i === 0 }))
    out.push(fragment(g + 1, g * 15 * 3000, samples))
  }
  return out
}

describe('fmp4', () => {
  it('builds boxes with correct sizes', () => {
    expect(hexOf(box('free', []))).toBe('0000000866726565')
    const init = videoInit(sps, pps, 1920, 1080)
    expect(boxes(init).map((x) => x[0])).toEqual(['ftyp', 'moov'])
    const audio = audioInit(bytesFromBase64(SILENT_AAC_ASC), 2, 48000)
    expect(boxes(audio).map((x) => x[0])).toEqual(['ftyp', 'moov'])
    const frag = fillerFragments()[0]
    expect(boxes(frag).map((x) => x[0])).toEqual(['moof', 'mdat'])
    expect(avcCodec(sps)).toBe('avc1.4d4028')
  })

  it('points trun data_offset at the first sample in mdat', () => {
    const frag = fillerFragments()[0]
    const moofSize = boxes(frag)[0][1]
    // moof > mfhd(16) > traf(8) > tfhd(16) > tfdt(20) > trun(8 + 4) > sample_count(4) > data_offset(4)
    const at = 8 + 16 + 8 + 16 + 20 + 12 + 4
    const offset = ((byteAt(frag, at) * 256 + byteAt(frag, at + 1)) * 256 + byteAt(frag, at + 2)) * 256 + byteAt(frag, at + 3)
    expect(offset).toBe(moofSize + 8)
    const first = bytesFromBase64(v.frames[0])
    expect(hexOf(sliceBytes(frag, offset, offset + 8))).toBe(hexOf(sliceBytes(first, 0, 8)))
  })

  it('makes a file ffprobe decodes: 120 frames of 1920x1080 H.264, and AAC', () => {
    let ffprobe = true
    try {
      execFileSync('ffprobe', ['-version'], { stdio: 'ignore' })
    } catch {
      ffprobe = false
    }
    if (!ffprobe) return
    const dir = path.join(__dirname, '.tmp')
    fs.mkdirSync(dir, { recursive: true })
    const video = concatBytes([videoInit(sps, pps, 1920, 1080), ...fillerFragments()])
    fs.writeFileSync(path.join(dir, 'video.mp4'), video as unknown as Uint8Array)
    const vOut = execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height,nb_read_frames', '-of', 'csv=p=0', path.join(dir, 'video.mp4')]).toString().trim()
    expect(vOut).toBe('h264,1920,1080,120')

    const frame = bytesFromBase64(SILENT_AAC_FRAME)
    const samples: Sample[] = Array.from({ length: 47 }, () => ({ data: frame, duration: 1024, key: true }))
    const audio = concatBytes([audioInit(bytesFromBase64(SILENT_AAC_ASC), 2, 48000), fragment(1, 0, samples)])
    fs.writeFileSync(path.join(dir, 'audio.mp4'), audio as unknown as Uint8Array)
    const aOut = execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,sample_rate,channels,nb_read_frames', '-of', 'csv=p=0', path.join(dir, 'audio.mp4')]).toString().trim()
    expect(aOut).toBe('aac,48000,2,47')
  })
})
