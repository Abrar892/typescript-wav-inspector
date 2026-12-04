// WAV format parsing and sample decoding.
//
// This module turns a raw buffer into a `WavFile`: the parsed `fmt `
// chunk, the list of RIFF chunks, and the audio samples decoded to
// normalised float64 values in [-1, 1]. Supported encodings:
// PCM (1), IEEE float (3), A-law (6), mu-law (7) and WAVE_FORMAT_
// EXTENSIBLE (0xFFFE) wrapping any of those. Both RIFF (little-endian)
// and RIFX (big-endian) containers are handled.

import { findChunk, parseRiff, WavError, type RiffChunk, type RiffFile } from "./riff.js";

export { WavError } from "./riff.js";

/** WAVE format tags we know how to decode. */
export const enum FormatTag {
  PCM = 1,
  IEEE_FLOAT = 3,
  ALAW = 6,
  MULAW = 7,
  EXTENSIBLE = 0xfffe,
}

export interface WavFormat {
  /** Format tag from the file (1 = PCM, 3 = float, ...). */
  audioFormat: number;
  /** Effective format after unwrapping WAVE_FORMAT_EXTENSIBLE. */
  effectiveFormat: number;
  numChannels: number;
  sampleRate: number;
  byteRate: number;
  blockAlign: number;
  bitsPerSample: number;
  /** Valid bits per sample (EXTENSIBLE only). */
  validBitsPerSample?: number;
  /** Speaker channel mask (EXTENSIBLE only). */
  channelMask?: number;
}

export interface WavFile {
  riff: RiffFile;
  format: WavFormat;
  /** The `data` chunk header (payload holds the raw samples). */
  dataChunk: RiffChunk;
  /** Raw sample bytes, sliced from the original buffer. */
  data: Buffer;
  /** Duration in seconds, from data size / byte rate. */
  durationSeconds: number;
  /** Total number of frames (one frame = one sample per channel). */
  frameCount: number;
}

const FORMAT_NAMES: Record<number, string> = {
  [FormatTag.PCM]: "PCM",
  [FormatTag.IEEE_FLOAT]: "IEEE float",
  [FormatTag.ALAW]: "A-law",
  [FormatTag.MULAW]: "mu-law",
  [FormatTag.EXTENSIBLE]: "WAVE_FORMAT_EXTENSIBLE",
};

export function formatTagName(tag: number): string {
  return FORMAT_NAMES[tag] ?? `unknown (0x${tag.toString(16)})`;
}

function readU16(buffer: Buffer, offset: number, bigEndian: boolean): number {
  return bigEndian ? buffer.readUInt16BE(offset) : buffer.readUInt16LE(offset);
}

function readU32(buffer: Buffer, offset: number, bigEndian: boolean): number {
  return bigEndian ? buffer.readUInt32BE(offset) : buffer.readUInt32LE(offset);
}

/** Parse a `fmt ` chunk payload into a WavFormat. */
export function parseFmt(payload: Buffer, bigEndian: boolean): WavFormat {
  if (payload.length < 16) {
    throw new WavError(
      "BAD_FMT",
      `fmt chunk is ${payload.length} bytes, expected at least 16`,
    );
  }

  const audioFormat = readU16(payload, 0, bigEndian);
  const numChannels = readU16(payload, 2, bigEndian);
  const sampleRate = readU32(payload, 4, bigEndian);
  const byteRate = readU32(payload, 8, bigEndian);
  const blockAlign = readU16(payload, 12, bigEndian);
  const bitsPerSample = readU16(payload, 14, bigEndian);

  let effectiveFormat = audioFormat;
  let validBitsPerSample: number | undefined;
  let channelMask: number | undefined;

  if (audioFormat === FormatTag.EXTENSIBLE) {
    if (payload.length < 40) {
      throw new WavError(
        "BAD_FMT",
        `WAVE_FORMAT_EXTENSIBLE fmt chunk is ${payload.length} bytes, expected at least 40`,
      );
    }
    const cbSize = readU16(payload, 16, bigEndian);
    if (cbSize < 22) {
      throw new WavError(
        "BAD_FMT",
        `WAVE_FORMAT_EXTENSIBLE cbSize is ${cbSize}, expected at least 22`,
      );
    }
    validBitsPerSample = readU16(payload, 18, bigEndian);
    channelMask = readU32(payload, 20, bigEndian);
    // The SubFormat GUID starts with the real format tag as a 16-bit
    // value; the remaining bytes are the fixed KSDATAFORMAT GUID tail.
    // GUIDs are stored little-endian in the file regardless of RIFX.
    effectiveFormat = payload.readUInt16LE(24);
  }

  return {
    audioFormat,
    effectiveFormat,
    numChannels,
    sampleRate,
    byteRate,
    blockAlign,
    bitsPerSample,
    validBitsPerSample,
    channelMask,
  };
}

/**
 * Parse a whole WAV file buffer.
 *
 * @throws {WavError} on malformed structure or unsupported encoding.
 */
export function parseWav(buffer: Buffer): WavFile {
  const riff = parseRiff(buffer);

  const fmtChunk = findChunk(riff, "fmt ");
  if (!fmtChunk) {
    throw new WavError("MISSING_FMT", "no fmt chunk found");
  }
  const format = parseFmt(
    buffer.subarray(fmtChunk.dataOffset, fmtChunk.dataOffset + fmtChunk.size),
    riff.bigEndian,
  );

  if (format.numChannels === 0) {
    throw new WavError("BAD_FMT", "fmt chunk declares 0 channels");
  }
  if (format.sampleRate === 0) {
    throw new WavError("BAD_FMT", "fmt chunk declares a 0 Hz sample rate");
  }
  if (![FormatTag.PCM, FormatTag.IEEE_FLOAT, FormatTag.ALAW, FormatTag.MULAW].includes(format.effectiveFormat)) {
    throw new WavError(
      "UNSUPPORTED_FORMAT",
      `audio format ${formatTagName(format.effectiveFormat)} is not supported`,
    );
  }
  if (![8, 16, 24, 32, 64].includes(format.bitsPerSample)) {
    throw new WavError(
      "UNSUPPORTED_FORMAT",
      `bit depth ${format.bitsPerSample} is not supported (expected 8, 16, 24, 32 or 64)`,
    );
  }
  if (format.effectiveFormat === FormatTag.IEEE_FLOAT && ![32, 64].includes(format.bitsPerSample)) {
    throw new WavError(
      "UNSUPPORTED_FORMAT",
      `IEEE float with ${format.bitsPerSample} bits per sample is not supported`,
    );
  }

  const dataChunk = findChunk(riff, "data");
  if (!dataChunk) {
    throw new WavError("MISSING_DATA", "no data chunk found");
  }
  if (format.blockAlign === 0) {
    throw new WavError("BAD_FMT", "fmt chunk declares a block align of 0");
  }
  if (dataChunk.size % format.blockAlign !== 0) {
    throw new WavError(
      "BAD_DATA",
      `data chunk size ${dataChunk.size} is not a multiple of block align ${format.blockAlign}`,
    );
  }

  const data = buffer.subarray(dataChunk.dataOffset, dataChunk.dataOffset + dataChunk.size);
  const frameCount = dataChunk.size / format.blockAlign;
  const durationSeconds = format.byteRate > 0 ? dataChunk.size / format.byteRate : frameCount / format.sampleRate;

  return { riff, format, dataChunk, data, durationSeconds, frameCount };
}

export interface DecodedAudio {
  /** Interleaved samples, normalised to [-1, 1]. */
  samples: Float64Array;
  /** Frames decoded (samples.length / numChannels). */
  frameCount: number;
  /** Samples sitting exactly at full scale (likely clipped). */
  clippedSamples: number;
}

function decodeALaw(byte: number): number {
  // ITU-T G.711 A-law decoding.
  const sign = byte & 0x80 ? -1 : 1;
  let value = byte & 0x7f;
  // A-law stores the exponent inverted.
  value ^= 0x55;
  const exponent = (value >> 4) & 0x07;
  const mantissa = value & 0x0f;
  let sample: number;
  if (exponent === 0) {
    sample = (mantissa << 4) + 8;
  } else {
    sample = ((mantissa << 4) + 0x108) << (exponent - 1);
  }
  return (sign * sample) / 32768;
}

function decodeMuLaw(byte: number): number {
  // ITU-T G.711 mu-law decoding.
  const value = ~byte & 0xff;
  const sign = value & 0x80 ? -1 : 1;
  const exponent = (value >> 4) & 0x07;
  const mantissa = value & 0x0f;
  const sample = ((mantissa << 3) + 0x84) << exponent;
  return (sign * (sample - 0x84)) / 32768;
}

/**
 * Decode the data chunk of a parsed WAV file to normalised floats.
 * Samples are interleaved channel by channel, as stored in the file.
 */
export function decodeSamples(wav: WavFile): DecodedAudio {
  const { format, data, frameCount } = wav;
  const channels = format.numChannels;
  const samples = new Float64Array(frameCount * channels);
  let clippedSamples = 0;

  const bytesPerSample = format.bitsPerSample / 8;
  const readInt = (offset: number): number => {
    switch (format.bitsPerSample) {
      case 8:
        return data[offset];
      case 16:
        return wav.riff.bigEndian ? data.readInt16BE(offset) : data.readInt16LE(offset);
      case 24: {
        const b0 = data[offset];
        const b1 = data[offset + 1];
        const b2 = data[offset + 2];
        const unsigned = wav.riff.bigEndian
          ? (b0 << 16) | (b1 << 8) | b2
          : (b2 << 16) | (b1 << 8) | b0;
        return unsigned & 0x800000 ? unsigned - 0x1000000 : unsigned;
      }
      case 32:
        return wav.riff.bigEndian ? data.readInt32BE(offset) : data.readInt32LE(offset);
      default:
        return 0;
    }
  };

  for (let frame = 0; frame < frameCount; frame++) {
    for (let ch = 0; ch < channels; ch++) {
      const offset = (frame * channels + ch) * bytesPerSample;
      const out = frame * channels + ch;
      let value: number;

      switch (format.effectiveFormat) {
        case FormatTag.PCM: {
          if (format.bitsPerSample === 8) {
            // 8-bit PCM is unsigned, centred on 128.
            value = (data[offset] - 128) / 128;
            if (data[offset] === 0 || data[offset] === 255) clippedSamples++;
          } else {
            const code = readInt(offset);
            const maxCode = 2 ** (format.bitsPerSample - 1);
            value = code / maxCode;
            if (code === maxCode - 1 || code === -maxCode) clippedSamples++;
          }
          break;
        }
        case FormatTag.IEEE_FLOAT: {
          value =
            format.bitsPerSample === 32
              ? wav.riff.bigEndian
                ? data.readFloatBE(offset)
                : data.readFloatLE(offset)
              : wav.riff.bigEndian
                ? data.readDoubleBE(offset)
                : data.readDoubleLE(offset);
          if (Math.abs(value) >= 1) clippedSamples++;
          break;
        }
        case FormatTag.ALAW:
          value = decodeALaw(data[offset]);
          break;
        case FormatTag.MULAW:
          value = decodeMuLaw(data[offset]);
          break;
        default:
          value = 0;
      }

      samples[out] = value;
    }
  }

  return { samples, frameCount, clippedSamples };
}
