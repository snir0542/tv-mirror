import { ascii, byteAt, bytesFromBase64, textOf, sliceBytes, emptyBytes, type Bytes } from 'uni'
import { describe, expect, it } from 'vitest'
import { filler1080, SILENT_AAC_FRAME } from '../src/filler'
import {
  newSession, onAudio, onGolive, onHello, onStuck, onTick, onUnderrun, onVideo, MIN_BITRATE, START_BITRATE,
  type Action, type Frame, type Session,
} from '../src/session'

const u32At = (b: Bytes, at: number) => ((byteAt(b, at) * 256 + byteAt(b, at + 1)) * 256 + byteAt(b, at + 2)) * 256 + byteAt(b, at + 3)
const typeAt = (b: Bytes, at: number) => textOf(sliceBytes(b, at + 4, at + 8))
/** baseMediaDecodeTime of a fragment (moof > mfhd > traf > tfhd > tfdt v1). */
const baseTime = (frag: Bytes) => u32At(frag, 60) * 4294967296 + u32At(frag, 64)
/** sample_count of a fragment's trun. */
const sampleCount = (frag: Bytes) => u32At(frag, 8 + 16 + 8 + 16 + 20 + 12)
const kinds = (actions: Action[]) => actions.map((a) => (a.kind === 'video' || a.kind === 'audio' ? `${a.kind}:${typeAt(a.data, 0)}` : a.kind))

const sps = bytesFromBase64(filler1080().sps)
const pps = bytesFromBase64(filler1080().pps)
const frame = (host: number, key: boolean): Frame => ({ data: ascii('frame'), host, key })

function started(): Session {
  return onHello(newSession(1920, 1080, 0), true).state
}

describe('session: start', () => {
  it('sends config, bitrate, init segments and 4 s of filler on hello', () => {
    const step = onHello(newSession(1920, 1080, 0), true)
    const k = kinds(step.actions)
    expect(k.slice(0, 4)).toEqual(['text', 'bitrate', 'video:ftyp', 'audio:ftyp'])
    expect(k.filter((x) => x === 'video:moof').length).toBe(8)
    expect(k.filter((x) => x === 'audio:moof').length).toBe(4)
    expect(step.actions[1].value).toBe(START_BITRATE)
    expect(step.state.phase).toBe('filler')
    expect(step.state.videoPos).toBe(360000)
    expect(step.state.audioPos).toBe(4 * 47 * 1024)
    const fragments = step.actions.filter((a) => a.kind === 'video' && typeAt(a.data, 0) === 'moof')
    expect(fragments.map((f) => baseTime(f.data))).toEqual([0, 45000, 90000, 135000, 180000, 225000, 270000, 315000])
  })

  it('finishes when the TV browser has no MSE', () => {
    const step = onHello(newSession(1920, 1080, 0), false)
    expect(kinds(step.actions)).toEqual(['finish'])
  })
})

describe('session: going live', () => {
  it('splices the first live keyframe exactly where the filler ends', () => {
    let s = onGolive(started()).state
    expect(s.phase).toBe('live')
    expect(onVideo(s, frame(99.9, false), emptyBytes(), emptyBytes()).actions).toEqual([])
    let step = onVideo(s, frame(100, true), sps, pps)
    expect(kinds(step.actions)).toEqual(['video:ftyp'])
    s = step.state
    expect(s.offset).toBe(96)
    let actions: Action[] = []
    for (let i = 1; i < 5; i++) {
      step = onVideo(s, frame(100 + i / 30, false), emptyBytes(), emptyBytes())
      s = step.state
      actions = [...actions, ...step.actions]
    }
    expect(kinds(actions)).toEqual(['keyframe'])
    step = onVideo(s, frame(100 + 5 / 30, true), sps, pps)
    const frag = step.actions.find((a) => a.kind === 'video')!.data
    expect(baseTime(frag)).toBe(360000)
    expect(sampleCount(frag)).toBe(5)
    expect(step.state.videoPos).toBe(375000)
  })

  it('places live audio on the same timeline and fills gaps with silence', () => {
    let s = onVideo(onGolive(started()).state, frame(100, true), sps, pps).state
    const silence = bytesFromBase64(SILENT_AAC_FRAME)
    let actions: Action[] = []
    for (let i = 0; i < 5; i++) {
      const step = onAudio(s, silence, 100 + 0.0107 + (i * 1024) / 48000)
      s = step.state
      actions = [...actions, ...step.actions]
    }
    expect(kinds(actions)).toEqual(['audio:moof'])
    expect(baseTime(actions[0].data)).toBe(4 * 47 * 1024)
    // 300 ms without audio: silence keeps the audio track up with the video.
    const gap = onAudio(s, silence, 100.5)
    expect(gap.state.audioPos / 48000).toBeGreaterThan(100.5 - 96)
  })

  it('ignores media before golive', () => {
    const s = started()
    expect(onVideo(s, frame(1, true), sps, pps).actions).toEqual([])
    expect(onAudio(s, emptyBytes(), 1).actions).toEqual([])
  })
})

describe('session: recovery', () => {
  it('refills from the current position on an underrun, with a longer lead and lower bitrate', () => {
    let s = onVideo(onGolive(started()).state, frame(100, true), sps, pps).state
    s = onVideo(s, frame(100.5, true), sps, pps).state
    const pos = s.videoPos
    const step = onUnderrun(s, 120)
    expect(step.state.lead).toBe(1.5)
    expect(step.state.bitrate).toBe(MIN_BITRATE)
    expect(step.state.phase).toBe('filler')
    const firstFragment = step.actions.find((a) => a.kind === 'video' && typeAt(a.data, 0) === 'moof')!
    expect(baseTime(firstFragment.data)).toBe(pos)
    expect(step.actions[0].text).toBe('{"type":"config","lead":1.5}')
  })

  it('restarts the timeline when the page is stuck, and reopens it the third time', () => {
    let s = onVideo(onGolive(started()).state, frame(100, true), sps, pps).state
    let step = onStuck(s, 1)
    expect(step.state.videoPos).toBe(360000)
    step = onStuck(step.state, 2)
    step = onStuck(step.state, 3)
    expect(kinds(step.actions)).toContain('reopen')
  })

  it('raises the bitrate after 10 s without trouble', () => {
    let s = onVideo(onGolive(started()).state, frame(100, true), sps, pps).state
    expect(kinds(onTick(s, 5).actions)).not.toContain('bitrate')
    const step = onTick(s, 112)
    const bitrate = step.actions.find((a) => a.kind === 'bitrate')
    expect(bitrate!.value).toBe(START_BITRATE + 1000000)
  })
})
