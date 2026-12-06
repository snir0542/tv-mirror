// Fragmented MP4 for the TV's Media Source Extensions: one init segment and a stream of
// fragments per track. Video and audio go to separate SourceBuffers, so each segment
// holds a single track (track 1). Only headers are built here; sample data is copied
// once into the mdat.

import { ascii, byteAt, byteLength, bytesOf, concatBytes, emptyBytes, u16, u24, u32, u64, u8, type Bytes } from 'uni'

export const VIDEO_TIMESCALE = 90000
export const AUDIO_TIMESCALE = 48000

export interface Sample {
  data: Bytes
  /** In the track's timescale. */
  duration: number
  key: boolean
}

export function box(type: string, parts: Bytes[]): Bytes {
  const body = concatBytes(parts)
  return concatBytes([u32(8 + byteLength(body)), ascii(type), body])
}

export function fullBox(type: string, version: number, flags: number, parts: Bytes[]): Bytes {
  return box(type, [u8(version), u24(flags), concatBytes(parts)])
}

function zeros(count: number): Bytes {
  let values: number[] = []
  for (let i = 0; i < count; i++) {
    values = [...values, 0]
  }
  return bytesOf(values)
}

/** The identity matrix of mvhd/tkhd. */
function matrix(): Bytes {
  return concatBytes([u32(65536), u32(0), u32(0), u32(0), u32(65536), u32(0), u32(0), u32(0), u32(1073741824)])
}

/** avcC from an SPS and a PPS (NAL units without start codes or length prefixes). */
export function avcC(sps: Bytes, pps: Bytes): Bytes {
  return box('avcC', [
    bytesOf([1, byteAt(sps, 1), byteAt(sps, 2), byteAt(sps, 3), 255, 225]),
    u16(byteLength(sps)),
    sps,
    u8(1),
    u16(byteLength(pps)),
    pps,
  ])
}

/** The codec string for addSourceBuffer, e.g. avc1.4d4028 (from the SPS profile, flags and level). */
export function avcCodec(sps: Bytes): string {
  return `avc1.${hex2(byteAt(sps, 1))}${hex2(byteAt(sps, 2))}${hex2(byteAt(sps, 3))}`
}

function hex2(n: number): string {
  const digits = '0123456789abcdef'
  const hi = Math.floor(n / 16)
  const lo = n % 16
  return digits.slice(hi, hi + 1) + digits.slice(lo, lo + 1)
}

function descriptor(tag: number, parts: Bytes[]): Bytes {
  const body = concatBytes(parts)
  return concatBytes([bytesOf([tag, byteLength(body)]), body])
}

/** esds for AAC with its AudioSpecificConfig. */
export function esds(asc: Bytes): Bytes {
  const decoderSpecific = descriptor(5, [asc])
  const decoderConfig = descriptor(4, [bytesOf([64, 21]), u24(0), u32(128000), u32(128000), decoderSpecific])
  const sl = descriptor(6, [u8(2)])
  return fullBox('esds', 0, 0, [descriptor(3, [u16(1), u8(0), decoderConfig, sl])])
}

function ftyp(): Bytes {
  return box('ftyp', [ascii('isom'), u32(512), ascii('isom'), ascii('iso2'), ascii('avc1'), ascii('mp41')])
}

function mvhd(): Bytes {
  return fullBox('mvhd', 0, 0, [
    u32(0), u32(0), u32(1000), u32(0), u32(65536), u16(256), u16(0), zeros(8), matrix(), zeros(24), u32(2),
  ])
}

function tkhd(width: number, height: number, isAudio: boolean): Bytes {
  return fullBox('tkhd', 0, 3, [
    u32(0), u32(0), u32(1), u32(0), u32(0), zeros(8), u16(0), u16(0), u16(isAudio ? 256 : 0), u16(0), matrix(),
    u32(width * 65536), u32(height * 65536),
  ])
}

function mdhd(timescale: number): Bytes {
  // Language "und", packed as three 5-bit letters.
  return fullBox('mdhd', 0, 0, [u32(0), u32(0), u32(timescale), u32(0), u16(21956), u16(0)])
}

function hdlr(isAudio: boolean): Bytes {
  return fullBox('hdlr', 0, 0, [u32(0), ascii(isAudio ? 'soun' : 'vide'), zeros(12), ascii(isAudio ? 'SoundHandler' : 'VideoHandler'), u8(0)])
}

function dinf(): Bytes {
  return box('dinf', [fullBox('dref', 0, 0, [u32(1), fullBox('url ', 0, 1, [])])])
}

function stbl(sampleEntry: Bytes): Bytes {
  return box('stbl', [
    fullBox('stsd', 0, 0, [u32(1), sampleEntry]),
    fullBox('stts', 0, 0, [u32(0)]),
    fullBox('stsc', 0, 0, [u32(0)]),
    fullBox('stsz', 0, 0, [u32(0), u32(0)]),
    fullBox('stco', 0, 0, [u32(0)]),
  ])
}

function initSegment(width: number, height: number, timescale: number, isAudio: boolean, sampleEntry: Bytes): Bytes {
  const mediaHeader = isAudio ? fullBox('smhd', 0, 0, [u16(0), u16(0)]) : fullBox('vmhd', 0, 1, [u16(0), u16(0), u16(0), u16(0)])
  const trak = box('trak', [
    tkhd(width, height, isAudio),
    box('mdia', [mdhd(timescale), hdlr(isAudio), box('minf', [mediaHeader, dinf(), stbl(sampleEntry)])]),
  ])
  const mvex = box('mvex', [fullBox('trex', 0, 0, [u32(1), u32(1), u32(0), u32(0), u32(0)])])
  return concatBytes([ftyp(), box('moov', [mvhd(), trak, mvex])])
}

export function videoInit(sps: Bytes, pps: Bytes, width: number, height: number): Bytes {
  const avc1 = box('avc1', [
    zeros(6), u16(1), u16(0), u16(0), zeros(12), u16(width), u16(height), u32(4718592), u32(4718592), u32(0), u16(1),
    zeros(32), u16(24), u16(65535), avcC(sps, pps),
  ])
  return initSegment(width, height, VIDEO_TIMESCALE, false, avc1)
}

export function audioInit(asc: Bytes, channels: number, rate: number): Bytes {
  const mp4a = box('mp4a', [zeros(6), u16(1), zeros(8), u16(channels), u16(16), u16(0), u16(0), u32(rate * 65536), esds(asc)])
  return initSegment(0, 0, AUDIO_TIMESCALE, true, mp4a)
}

/** sample_flags: a keyframe depends on nothing; other frames are non-sync and depend on others. */
const KEY_FLAGS = 33554432
const DELTA_FLAGS = 16842752

function moof(seq: number, baseTime: number, samples: Sample[], dataOffset: number): Bytes {
  let entries: Bytes[] = []
  for (const s of samples) {
    entries = [...entries, u32(s.duration), u32(byteLength(s.data)), u32(s.key ? KEY_FLAGS : DELTA_FLAGS)]
  }
  // trun flags: data-offset, sample-duration, sample-size and sample-flags present.
  const trun = fullBox('trun', 0, 1793, [u32(samples.length), u32(dataOffset), concatBytes(entries)])
  // tfhd flags: default-base-is-moof.
  const traf = box('traf', [fullBox('tfhd', 0, 131072, [u32(1)]), fullBox('tfdt', 1, 0, [u64(baseTime)]), trun])
  return box('moof', [fullBox('mfhd', 0, 0, [u32(seq)]), traf])
}

/** One fragment (moof + mdat) of consecutive samples starting at `baseTime` (timescale units). */
export function fragment(seq: number, baseTime: number, samples: Sample[]): Bytes {
  const size = byteLength(moof(seq, baseTime, samples, 0))
  let data: Bytes[] = []
  for (const s of samples) {
    data = [...data, s.data]
  }
  const payload = concatBytes(data)
  return concatBytes([moof(seq, baseTime, samples, size + 8), u32(8 + byteLength(payload)), ascii('mdat'), payload])
}

/** The empty byte string, for "nothing to send". */
export function nothing(): Bytes {
  return emptyBytes()
}
