// The mirroring session as a pure state machine: (state, event) -> (state, actions).
// The same code decides, on both phones, what goes to the TV page and when.
//
// The TV's browser starts playing only with more than 3 s buffered (and again after a
// stall). So the stream starts with a 4 s black filler; when the page reports that the
// filler is about to run out (`golive`), the live stream is spliced in with timestamps
// that continue exactly where the filler ends. The delay is then about the lead (1 s).

import { bytesFromBase64, emptyBytes, type Bytes } from 'uni'
import { filler1080, filler720, FILLER_FRAMES, SILENT_AAC_ASC, SILENT_AAC_FRAME, type FillerVideo } from './filler'
import { audioInit, fragment, videoInit, VIDEO_TIMESCALE, AUDIO_TIMESCALE, type Sample } from './fmp4'

export const START_LEAD = 1.0
export const MAX_LEAD = 2.0
export const START_BITRATE = 3000000
export const MIN_BITRATE = 2000000
export const MAX_BITRATE = 8000000
/** AAC frames per audio fragment (about 107 ms). */
const AUDIO_PER_FRAGMENT = 5
/** Frames in the first live fragment after a splice, so the TV gets live data quickly. */
const FIRST_GOP = 5
const AAC_FRAME = 1024

export interface Frame {
  data: Bytes
  /** Host clock, seconds. */
  host: number
  key: boolean
}

export interface Session {
  /** 'wait' (no page) | 'filler' (filler playing, waiting for golive) | 'live' | 'done' */
  phase: string
  width: number
  height: number
  /** Next video sample position on the TV timeline, in 1/90000 s. */
  videoPos: number
  /** Next audio sample position on the TV timeline, in 1/48000 s. */
  audioPos: number
  videoSeq: number
  audioSeq: number
  /** hostTime - tvTime, set by the first live keyframe after a splice; -1 until then. */
  offset: number
  hasOffset: boolean
  lead: number
  bitrate: number
  gop: Frame[]
  framesSinceSplice: number
  liveInitSent: boolean
  sps: Bytes
  pps: Bytes
  audioPending: Bytes[]
  audioPendingPos: number
  stuckInARow: number
  lastTrouble: number
  lastRamp: number
}

export interface Action {
  /** 'video' | 'audio' (binary for that track) | 'text' (JSON for the page) | 'keyframe' | 'bitrate' | 'reopen' | 'finish' | 'log' */
  kind: string
  data: Bytes
  value: number
  text: string
}

export interface Step {
  state: Session
  actions: Action[]
}

function act(kind: string, data: Bytes, value: number, text: string): Action {
  const a: Action = { kind: kind, data: data, value: value, text: text }
  return a
}

export function videoAction(data: Bytes): Action {
  return act('video', data, 0, '')
}

export function audioAction(data: Bytes): Action {
  return act('audio', data, 0, '')
}

export function textAction(text: string): Action {
  return act('text', emptyBytes(), 0, text)
}

export function simpleAction(kind: string, value: number, text: string): Action {
  return act(kind, emptyBytes(), value, text)
}

export function newSession(width: number, height: number, now: number): Session {
  const s: Session = {
    phase: 'wait', width: width, height: height, videoPos: 0, audioPos: 0, videoSeq: 0, audioSeq: 0, offset: 0,
    hasOffset: false, lead: START_LEAD, bitrate: START_BITRATE, gop: [], framesSinceSplice: 0, liveInitSent: false,
    sps: emptyBytes(), pps: emptyBytes(), audioPending: [], audioPendingPos: 0, stuckInARow: 0,
    lastTrouble: now, lastRamp: now,
  }
  return s
}

function fillerFor(height: number): FillerVideo {
  return height <= 720 ? filler720() : filler1080()
}

function configText(s: Session): string {
  return `{"type":"config","lead":${s.lead}}`
}

/** Init segments plus FILLER_FRAMES of black (and as much silence) from the current positions. */
function filler(state: Session): Step {
  let s = state
  const clip = fillerFor(s.height)
  let actions: Action[] = [
    videoAction(videoInit(bytesFromBase64(clip.sps), bytesFromBase64(clip.pps), clip.width, clip.height)),
    audioAction(audioInit(bytesFromBase64(SILENT_AAC_ASC), 2, AUDIO_TIMESCALE)),
  ]
  for (let g = 0; g < FILLER_FRAMES; g = g + 15) {
    let samples: Sample[] = []
    for (let i = g; i < g + 15; i++) {
      const sample: Sample = { data: bytesFromBase64(clip.frames[i]), duration: 3000, key: i === g }
      samples = [...samples, sample]
    }
    s.videoSeq = s.videoSeq + 1
    actions = [...actions, videoAction(fragment(s.videoSeq, s.videoPos, samples))]
    s.videoPos = s.videoPos + 15 * 3000
  }
  const silence = bytesFromBase64(SILENT_AAC_FRAME)
  const until = (s.videoPos / VIDEO_TIMESCALE) * AUDIO_TIMESCALE
  while (s.audioPos < until) {
    let samples: Sample[] = []
    for (let i = 0; i < 47; i++) {
      const sample: Sample = { data: silence, duration: AAC_FRAME, key: true }
      samples = [...samples, sample]
    }
    s.audioSeq = s.audioSeq + 1
    actions = [...actions, audioAction(fragment(s.audioSeq, s.audioPos, samples))]
    s.audioPos = s.audioPos + 47 * AAC_FRAME
  }
  s.phase = 'filler'
  s.gop = []
  s.audioPending = []
  s.hasOffset = false
  s.liveInitSent = false
  s.framesSinceSplice = 0
  return { state: s, actions: actions }
}

/** The page connected (or reconnected): a new timeline from 0. */
export function onHello(state: Session, mse: boolean): Step {
  let s = state
  if (!mse) {
    s.phase = 'done'
    return { state: s, actions: [simpleAction('finish', 0, 'דפדפן הטלוויזיה לא מנגן את הווידאו (MSE)')] }
  }
  s.videoPos = 0
  s.audioPos = 0
  const actions = [textAction(configText(s)), simpleAction('bitrate', s.bitrate, '')]
  const f = filler(s)
  return { state: f.state, actions: [...actions, ...f.actions] }
}

/** The filler is about to run out: splice live in at the next keyframe. */
export function onGolive(state: Session): Step {
  let s = state
  if (s.phase !== 'filler') {
    return { state: s, actions: [] }
  }
  s.phase = 'live'
  s.gop = []
  s.hasOffset = false
  s.framesSinceSplice = 0
  s.liveInitSent = false
  return { state: s, actions: [simpleAction('keyframe', 0, ''), simpleAction('log', 0, 'golive')] }
}

/** Sends the pending GOP as one fragment; the last frame lasts until `endHost`. */
function flushGop(state: Session, endHost: number): Step {
  let s = state
  if (s.gop.length === 0) {
    return { state: s, actions: [] }
  }
  let samples: Sample[] = []
  for (let i = 0; i < s.gop.length; i++) {
    const next = i + 1 < s.gop.length ? s.gop[i + 1].host : endHost
    let duration = Math.round((next - s.gop[i].host) * VIDEO_TIMESCALE)
    if (duration < 300) {
      duration = 300
    }
    if (duration > VIDEO_TIMESCALE) {
      duration = VIDEO_TIMESCALE
    }
    const sample: Sample = { data: s.gop[i].data, duration: duration, key: s.gop[i].key }
    samples = [...samples, sample]
  }
  s.videoSeq = s.videoSeq + 1
  const frag = fragment(s.videoSeq, s.videoPos, samples)
  for (const x of samples) {
    s.videoPos = s.videoPos + x.duration
  }
  s.gop = []
  return { state: s, actions: [videoAction(frag)] }
}

/** A frame from the encoder (AVCC). A keyframe carries the current SPS and PPS. */
export function onVideo(state: Session, frame: Frame, sps: Bytes, pps: Bytes): Step {
  let s = state
  if (frame.key) {
    s.sps = sps
    s.pps = pps
  }
  if (s.phase !== 'live') {
    return { state: s, actions: [] }
  }
  let actions: Action[] = []
  if (s.gop.length === 0 && !frame.key) {
    return { state: s, actions: [] }
  }
  if (frame.key) {
    const flushed = flushGop(s, frame.host)
    s = flushed.state
    actions = flushed.actions
    if (!s.hasOffset) {
      s.offset = frame.host - s.videoPos / VIDEO_TIMESCALE
      s.hasOffset = true
    }
    if (!s.liveInitSent) {
      actions = [...actions, videoAction(videoInit(s.sps, s.pps, s.width, s.height))]
      s.liveInitSent = true
    }
  }
  s.gop = [...s.gop, frame]
  s.framesSinceSplice = s.framesSinceSplice + 1
  if (s.framesSinceSplice === FIRST_GOP) {
    actions = [...actions, simpleAction('keyframe', 0, '')]
  }
  return { state: s, actions: actions }
}

function flushAudio(state: Session): Step {
  let s = state
  if (s.audioPending.length === 0) {
    return { state: s, actions: [] }
  }
  let samples: Sample[] = []
  for (const f of s.audioPending) {
    const sample: Sample = { data: f, duration: AAC_FRAME, key: true }
    samples = [...samples, sample]
  }
  s.audioSeq = s.audioSeq + 1
  const frag = fragment(s.audioSeq, s.audioPendingPos, samples)
  s.audioPending = []
  return { state: s, actions: [audioAction(frag)] }
}

function pushAudio(state: Session, data: Bytes): Step {
  let s = state
  if (s.audioPending.length === 0) {
    s.audioPendingPos = s.audioPos
  }
  s.audioPending = [...s.audioPending, data]
  s.audioPos = s.audioPos + AAC_FRAME
  if (s.audioPending.length >= AUDIO_PER_FRAGMENT) {
    return flushAudio(s)
  }
  return { state: s, actions: [] }
}

/** Silence up to `tvSeconds`, so the audio track never holds playback back. */
function fillSilence(state: Session, tvSeconds: number): Step {
  let s = state
  const silence = bytesFromBase64(SILENT_AAC_FRAME)
  let actions: Action[] = []
  while (s.audioPos / AUDIO_TIMESCALE + 0.0001 < tvSeconds) {
    const pushed = pushAudio(s, silence)
    s = pushed.state
    actions = [...actions, ...pushed.actions]
  }
  return { state: s, actions: actions }
}

/** An AAC frame (raw, 1024 samples) captured at `host`, with its AudioSpecificConfig. */
export function onAudio(state: Session, data: Bytes, host: number): Step {
  let s = state
  if (s.phase !== 'live' || !s.hasOffset) {
    return { state: s, actions: [] }
  }
  let actions: Action[] = []
  if (!s.liveInitSent) {
    return { state: s, actions: [] }
  }
  const tv = host - s.offset
  const end = s.audioPos / AUDIO_TIMESCALE
  if (tv < end - 0.05) {
    return { state: s, actions: [] }
  }
  if (tv > end + 0.05) {
    const filled = fillSilence(s, tv)
    s = filled.state
    actions = filled.actions
  }
  const pushed = pushAudio(s, data)
  return { state: pushed.state, actions: [...actions, ...pushed.actions] }
}

/** The page stalled: freeze-frame filler again from where the timeline is, a longer lead, a lower bitrate. */
export function onUnderrun(state: Session, now: number): Step {
  let s = state
  if (s.phase !== 'live' && s.phase !== 'filler') {
    return { state: s, actions: [] }
  }
  s.lead = Math.min(s.lead + 0.5, MAX_LEAD)
  s.bitrate = Math.max(Math.round(s.bitrate / 2), MIN_BITRATE)
  s.lastTrouble = now
  const actions = [textAction(configText(s)), simpleAction('bitrate', s.bitrate, ''), simpleAction('log', 0, `underrun: lead ${s.lead}, bitrate ${s.bitrate}`)]
  const f = filler(s)
  return { state: f.state, actions: [...actions, ...f.actions] }
}

/** The page rebuilt its player: a new timeline. Three times in a row: reopen the page. */
export function onStuck(state: Session, now: number): Step {
  let s = state
  s.stuckInARow = s.stuckInARow + 1
  s.lastTrouble = now
  if (s.stuckInARow >= 3) {
    s.stuckInARow = 0
    s.phase = 'wait'
    return { state: s, actions: [simpleAction('reopen', 0, ''), simpleAction('log', 0, 'stuck 3 times: reopening the page')] }
  }
  return onHello(s, true)
}

/** Once a second: silence where audio is missing, and a higher bitrate after 10 s without trouble. */
export function onTick(state: Session, now: number): Step {
  let s = state
  let actions: Action[] = []
  if (s.phase === 'live' && s.hasOffset && s.liveInitSent) {
    const filled = fillSilence(s, now - s.offset - 0.3)
    const flushed = flushAudio(filled.state)
    s = flushed.state
    actions = [...filled.actions, ...flushed.actions]
    if (now - s.lastTrouble >= 10 && now - s.lastRamp >= 10 && s.bitrate < MAX_BITRATE) {
      s.bitrate = Math.min(s.bitrate + 1000000, MAX_BITRATE)
      s.lastRamp = now
      s.stuckInARow = 0
      actions = [...actions, simpleAction('bitrate', s.bitrate, '')]
    }
  }
  return { state: s, actions: actions }
}

/** The send queue to the page is `seconds` behind: halve the bitrate when it is over 1 s. */
export function onBacklog(state: Session, seconds: number, now: number): Step {
  let s = state
  if (seconds > 1 && now - s.lastTrouble > 2) {
    s.bitrate = Math.max(Math.round(s.bitrate / 2), MIN_BITRATE)
    s.lastTrouble = now
    return { state: s, actions: [simpleAction('bitrate', s.bitrate, '')] }
  }
  return { state: s, actions: [] }
}

export function onPageClosed(state: Session): Step {
  let s = state
  s.phase = 'wait'
  return { state: s, actions: [] }
}
