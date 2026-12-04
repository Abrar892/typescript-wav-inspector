// Audio analysis: levels, clipping, silence and structural validation.

import { formatTagName, type WavFile } from "./wav.js";

export interface ChannelStats {
  channel: number;
  /** Largest absolute sample value, 0..1 (may exceed 1 for hot floats). */
  peak: number;
  peakDbfs: number;
  /** Root mean square level. */
  rms: number;
  rmsDbfs: number;
  /** Mean sample value (DC offset). */
  dcOffset: number;
}

export interface AudioStats {
  frameCount: number;
  durationSeconds: number;
  channels: ChannelStats[];
  /** Overall peak across all channels. */
  peak: number;
  peakDbfs: number;
  /** Overall RMS across all channels. */
  rms: number;
  rmsDbfs: number;
  /** Peak minus RMS, in dB — a rough dynamic-range figure. */
  crestFactorDb: number;
  /** Samples at full scale, counted during decoding. */
  clippedSamples: number;
  clipped: boolean;
}

export function toDbfs(amplitude: number): number {
  return amplitude <= 0 ? -Infinity : 20 * Math.log10(amplitude);
}

/**
 * Compute per-channel and overall level statistics from interleaved
 * normalised samples.
 */
export function computeStats(
  samples: Float64Array,
  numChannels: number,
  sampleRate: number,
  clippedSamples: number,
): AudioStats {
  const frameCount = Math.floor(samples.length / numChannels);
  const channels: ChannelStats[] = [];

  let overallPeak = 0;
  let overallSumSquares = 0;

  for (let ch = 0; ch < numChannels; ch++) {
    let peak = 0;
    let sumSquares = 0;
    let sum = 0;
    for (let frame = 0; frame < frameCount; frame++) {
      const value = samples[frame * numChannels + ch];
      const abs = Math.abs(value);
      if (abs > peak) peak = abs;
      sumSquares += value * value;
      sum += value;
    }
    const rms = frameCount > 0 ? Math.sqrt(sumSquares / frameCount) : 0;
    channels.push({
      channel: ch + 1,
      peak,
      peakDbfs: toDbfs(peak),
      rms,
      rmsDbfs: toDbfs(rms),
      dcOffset: frameCount > 0 ? sum / frameCount : 0,
    });
    if (peak > overallPeak) overallPeak = peak;
    overallSumSquares += sumSquares;
  }

  const totalSamples = frameCount * numChannels;
  const rms = totalSamples > 0 ? Math.sqrt(overallSumSquares / totalSamples) : 0;

  return {
    frameCount,
    durationSeconds: sampleRate > 0 ? frameCount / sampleRate : 0,
    channels,
    peak: overallPeak,
    peakDbfs: toDbfs(overallPeak),
    rms,
    rmsDbfs: toDbfs(rms),
    crestFactorDb:
      overallPeak > 0 && rms > 0 ? 20 * Math.log10(overallPeak / rms) : 0,
    clippedSamples,
    clipped: clippedSamples > 0,
  };
}

export interface SilenceSegment {
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
}

export interface SilenceOptions {
  /** Anything quieter than this (dBFS) counts as silence. Default -50. */
  thresholdDb?: number;
  /** Ignore silences shorter than this (seconds). Default 0.1. */
  minDurationSeconds?: number;
}

/**
 * Find stretches where every channel stays below `thresholdDb` for at
 * least `minDurationSeconds`. Boundaries are frame-accurate.
 */
export function findSilence(
  samples: Float64Array,
  numChannels: number,
  sampleRate: number,
  options: SilenceOptions = {},
): SilenceSegment[] {
  const threshold = Math.pow(10, (options.thresholdDb ?? -50) / 20);
  const minFrames = Math.max(
    1,
    Math.round((options.minDurationSeconds ?? 0.1) * sampleRate),
  );
  const frameCount = Math.floor(samples.length / numChannels);
  const segments: SilenceSegment[] = [];

  let runStart: number | null = null;
  for (let frame = 0; frame < frameCount; frame++) {
    let loud = false;
    for (let ch = 0; ch < numChannels; ch++) {
      if (Math.abs(samples[frame * numChannels + ch]) >= threshold) {
        loud = true;
        break;
      }
    }
    if (!loud && runStart === null) {
      runStart = frame;
    } else if (loud && runStart !== null) {
      if (frame - runStart >= minFrames) {
        segments.push({
          startSeconds: runStart / sampleRate,
          endSeconds: frame / sampleRate,
          durationSeconds: (frame - runStart) / sampleRate,
        });
      }
      runStart = null;
    }
  }
  if (runStart !== null && frameCount - runStart >= minFrames) {
    segments.push({
      startSeconds: runStart / sampleRate,
      endSeconds: frameCount / sampleRate,
      durationSeconds: (frameCount - runStart) / sampleRate,
    });
  }

  return segments;
}

export interface ValidationIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
}

/**
 * Structural checks that go beyond "does it parse": cross-field
 * consistency of the fmt chunk, declared sizes versus the real file,
 * and anything a strict writer would flag.
 */
export function validateWav(wav: WavFile, fileSize: number): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const { format, riff, dataChunk } = wav;

  // The RIFF size field counts everything after itself: file size - 8.
  if (riff.riffSize !== fileSize - 8) {
    issues.push({
      severity: "warning",
      code: "RIFF_SIZE_MISMATCH",
      message:
        `RIFF size field is ${riff.riffSize} but the file is ${fileSize} bytes ` +
        `(expected ${fileSize - 8})`,
    });
  }

  const expectedByteRate = format.sampleRate * format.blockAlign;
  if (format.byteRate !== expectedByteRate) {
    issues.push({
      severity: "warning",
      code: "BYTE_RATE_MISMATCH",
      message:
        `byte rate is ${format.byteRate} but sample rate ${format.sampleRate} x ` +
        `block align ${format.blockAlign} = ${expectedByteRate}`,
    });
  }

  const bytesPerSample = format.bitsPerSample / 8;
  const expectedBlockAlign = format.numChannels * bytesPerSample;
  if (format.blockAlign !== expectedBlockAlign) {
    issues.push({
      severity: "warning",
      code: "BLOCK_ALIGN_MISMATCH",
      message:
        `block align is ${format.blockAlign} but ${format.numChannels} channel(s) x ` +
        `${bytesPerSample} byte(s) per sample = ${expectedBlockAlign}`,
    });
  }

  if (format.audioFormat === 0xfffe && format.validBitsPerSample !== undefined) {
    if (format.validBitsPerSample > format.bitsPerSample) {
      issues.push({
        severity: "error",
        code: "BAD_FMT",
        message:
          `valid bits per sample (${format.validBitsPerSample}) exceeds ` +
          `bits per sample (${format.bitsPerSample})`,
      });
    }
    if (![1, 3, 6, 7].includes(format.effectiveFormat)) {
      issues.push({
        severity: "warning",
        code: "UNKNOWN_SUBFORMAT",
        message:
          `WAVE_FORMAT_EXTENSIBLE subformat is ${formatTagName(format.effectiveFormat)}`,
      });
    }
  }

  if (dataChunk.size === 0) {
    issues.push({
      severity: "warning",
      code: "EMPTY_DATA",
      message: "data chunk is empty (0 bytes of audio)",
    });
  }

  const knownChunks = new Set(["fmt ", "data", "fact", "LIST", "cue ", "plst", "bext"]);
  for (const chunk of riff.chunks) {
    if (!knownChunks.has(chunk.id) && chunk.id.trim().length === 0) {
      issues.push({
        severity: "warning",
        code: "UNKNOWN_CHUNK",
        message: `chunk at offset ${chunk.offset} has a blank id`,
      });
    }
  }

  return issues;
}
