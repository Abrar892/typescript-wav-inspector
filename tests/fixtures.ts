// Synthetic WAV builders for tests: construct valid (and deliberately
// broken) WAV buffers in memory so no fixture files are needed.

export interface WavBuildOptions {
  audioFormat?: number;
  numChannels?: number;
  sampleRate?: number;
  bitsPerSample?: number;
  /** Interleaved normalised samples in [-1, 1]. */
  samples?: number[];
  /** Raw data-chunk payload; overrides `samples`. */
  rawData?: Buffer;
  extraChunks?: { id: string; payload: Buffer }[];
  bigEndian?: boolean;
  extensible?: boolean;
  riffSizeOverride?: number;
  byteRateOverride?: number;
  blockAlignOverride?: number;
  omitFmt?: boolean;
  omitData?: boolean;
  /** fmt chunk payload override (bypasses the generated fmt chunk). */
  fmtPayloadOverride?: Buffer;
  /** Real format inside a WAVE_FORMAT_EXTENSIBLE SubFormat GUID. */
  subFormat?: number;
}

function encodeSamples(
  samples: number[],
  bitsPerSample: number,
  effectiveFormat: number,
  bigEndian: boolean,
): Buffer {
  const bytesPerSample = bitsPerSample / 8;
  const buffer = Buffer.alloc(samples.length * bytesPerSample);
  const writeInt = (offset: number, code: number) => {
    if (bitsPerSample === 8) {
      buffer.writeUInt8(code, offset);
    } else if (bitsPerSample === 16) {
      bigEndian ? buffer.writeInt16BE(code, offset) : buffer.writeInt16LE(code, offset);
    } else if (bitsPerSample === 24) {
      if (bigEndian) {
        buffer[offset] = (code >> 16) & 0xff;
        buffer[offset + 1] = (code >> 8) & 0xff;
        buffer[offset + 2] = code & 0xff;
      } else {
        buffer[offset] = code & 0xff;
        buffer[offset + 1] = (code >> 8) & 0xff;
        buffer[offset + 2] = (code >> 16) & 0xff;
      }
    } else if (bitsPerSample === 32) {
      bigEndian ? buffer.writeInt32BE(code, offset) : buffer.writeInt32LE(code, offset);
    }
  };

  samples.forEach((value, i) => {
    const offset = i * bytesPerSample;
    if (effectiveFormat === 3) {
      if (bitsPerSample === 32) {
        bigEndian ? buffer.writeFloatBE(value, offset) : buffer.writeFloatLE(value, offset);
      } else {
        bigEndian ? buffer.writeDoubleBE(value, offset) : buffer.writeDoubleLE(value, offset);
      }
    } else if (effectiveFormat === 6 || effectiveFormat === 7) {
      // G.711 encodings are tested through rawData, not samples.
      buffer.writeUInt8(0, offset);
    } else if (bitsPerSample === 8) {
      writeInt(offset, Math.max(0, Math.min(255, Math.round(value * 128 + 128))));
    } else {
      const maxCode = 2 ** (bitsPerSample - 1);
      const code = Math.max(-maxCode, Math.min(maxCode - 1, Math.round(value * maxCode)));
      writeInt(offset, code);
    }
  });
  return buffer;
}

function fmtPayload(options: Required<WavBuildOptions> & { effectiveFormat: number }): Buffer {
  const bits = options.bitsPerSample;
  const channels = options.numChannels;
  const sampleRate = options.sampleRate;
  const blockAlign = options.blockAlignOverride >= 0 ? options.blockAlignOverride : channels * (bits / 8);
  const byteRate = options.byteRateOverride >= 0 ? options.byteRateOverride : sampleRate * blockAlign;

  if (options.extensible) {
    const payload = Buffer.alloc(40);
    const w16 = (v: number, o: number) =>
      options.bigEndian ? payload.writeUInt16BE(v, o) : payload.writeUInt16LE(v, o);
    const w32 = (v: number, o: number) =>
      options.bigEndian ? payload.writeUInt32BE(v, o) : payload.writeUInt32LE(v, o);
    w16(0xfffe, 0);
    w16(channels, 2);
    w32(sampleRate, 4);
    w32(byteRate, 8);
    w16(blockAlign, 12);
    w16(bits, 14);
    w16(22, 16); // cbSize
    w16(bits, 18); // valid bits
    w32(0, 20); // channel mask
    payload.writeUInt16LE(options.effectiveFormat, 24); // SubFormat GUID head
    // GUID tail: 0000-0010-8000-00aa00389b71
    payload.writeUInt16LE(0x0000, 26);
    payload.writeUInt16LE(0x0010, 28);
    payload[30] = 0x80;
    payload[31] = 0x00;
    payload[32] = 0x00;
    payload[33] = 0xaa;
    payload[34] = 0x00;
    payload[35] = 0x38;
    payload[36] = 0x9b;
    payload[37] = 0x71;
    return payload;
  }

  const payload = Buffer.alloc(16);
  const w16 = (v: number, o: number) =>
    options.bigEndian ? payload.writeUInt16BE(v, o) : payload.writeUInt16LE(v, o);
  const w32 = (v: number, o: number) =>
    options.bigEndian ? payload.writeUInt32BE(v, o) : payload.writeUInt32LE(v, o);
  w16(options.audioFormat, 0);
  w16(channels, 2);
  w32(sampleRate, 4);
  w32(byteRate, 8);
  w16(blockAlign, 12);
  w16(bits, 14);
  return payload;
}

function chunk(id: string, payload: Buffer, bigEndian: boolean): Buffer {
  const header = Buffer.alloc(8);
  header.write(id, 0, 4, "ascii");
  bigEndian ? header.writeUInt32BE(payload.length, 4) : header.writeUInt32LE(payload.length, 4);
  const pad = payload.length % 2 === 1 ? Buffer.alloc(1) : Buffer.alloc(0);
  return Buffer.concat([header, payload, pad]);
}

/** Build a WAV buffer from options; defaults are 16-bit mono PCM at 8000 Hz. */
export function buildWav(options: WavBuildOptions = {}): Buffer {
  const full: Required<WavBuildOptions> & { effectiveFormat: number } = {
    audioFormat: options.audioFormat ?? 1,
    numChannels: options.numChannels ?? 1,
    sampleRate: options.sampleRate ?? 8000,
    bitsPerSample: options.bitsPerSample ?? 16,
    samples: options.samples ?? [],
    rawData: options.rawData ?? Buffer.alloc(0),
    extraChunks: options.extraChunks ?? [],
    bigEndian: options.bigEndian ?? false,
    extensible: options.extensible ?? false,
    riffSizeOverride: options.riffSizeOverride ?? -1,
    byteRateOverride: options.byteRateOverride ?? -1,
    blockAlignOverride: options.blockAlignOverride ?? -1,
    omitFmt: options.omitFmt ?? false,
    omitData: options.omitData ?? false,
    fmtPayloadOverride: options.fmtPayloadOverride ?? Buffer.alloc(0),
    subFormat: options.subFormat ?? -1,
    effectiveFormat:
      options.subFormat ?? (options.audioFormat === 0xfffe ? 1 : (options.audioFormat ?? 1)),
  };

  const chunks: Buffer[] = [];
  if (!full.omitFmt) {
    const payload = full.fmtPayloadOverride.length > 0
      ? full.fmtPayloadOverride
      : fmtPayload(full);
    chunks.push(chunk("fmt ", payload, full.bigEndian));
  }
  for (const extra of full.extraChunks) {
    chunks.push(chunk(extra.id, extra.payload, full.bigEndian));
  }
  if (!full.omitData) {
    const data = full.rawData.length > 0
      ? full.rawData
      : encodeSamples(full.samples, full.bitsPerSample, full.effectiveFormat, full.bigEndian);
    chunks.push(chunk("data", data, full.bigEndian));
  }

  const body = Buffer.concat(chunks);
  const riffSize = full.riffSizeOverride >= 0 ? full.riffSizeOverride : 4 + body.length;
  const header = Buffer.alloc(12);
  header.write(full.bigEndian ? "RIFX" : "RIFF", 0, 4, "ascii");
  full.bigEndian ? header.writeUInt32BE(riffSize, 4) : header.writeUInt32LE(riffSize, 4);
  header.write("WAVE", 8, 4, "ascii");
  return Buffer.concat([header, body]);
}

/** A 1-second 440 Hz sine at amplitude 0.5, mono, 8000 Hz. */
export function sineWave(seconds = 1, amplitude = 0.5, sampleRate = 8000): number[] {
  const samples: number[] = [];
  const frames = Math.round(seconds * sampleRate);
  for (let i = 0; i < frames; i++) {
    samples.push(amplitude * Math.sin((2 * Math.PI * 440 * i) / sampleRate));
  }
  return samples;
}
