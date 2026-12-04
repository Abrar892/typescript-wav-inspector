import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeStats, findSilence, toDbfs, validateWav } from "../src/analyze.js";
import { parseWav } from "../src/wav.js";
import { buildWav, sineWave } from "./fixtures.js";

const closeTo = (actual: number, expected: number, epsilon = 1e-3) => {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `expected ${actual} to be within ${epsilon} of ${expected}`,
  );
};

describe("computeStats", () => {
  it("measures a sine wave's peak and RMS (A/sqrt(2))", () => {
    const samples = new Float64Array(sineWave(1, 0.5));
    const stats = computeStats(samples, 1, 8000, 0);
    closeTo(stats.peak, 0.5, 1e-2);
    closeTo(stats.rms, 0.5 / Math.SQRT2, 1e-2);
    closeTo(stats.peakDbfs, 20 * Math.log10(0.5), 0.5);
    assert.equal(stats.frameCount, 8000);
    closeTo(stats.durationSeconds, 1, 1e-9);
    assert.equal(stats.clipped, false);
  });

  it("reports DC offset and per-channel stats for stereo", () => {
    // Left: constant 0.25, right: constant -0.5.
    const samples = new Float64Array(4000);
    for (let i = 0; i < 2000; i++) {
      samples[i * 2] = 0.25;
      samples[i * 2 + 1] = -0.5;
    }
    const stats = computeStats(samples, 2, 8000, 0);
    assert.equal(stats.channels.length, 2);
    closeTo(stats.channels[0].dcOffset, 0.25);
    closeTo(stats.channels[1].dcOffset, -0.5);
    closeTo(stats.channels[0].rms, 0.25);
    closeTo(stats.channels[1].peak, 0.5);
    closeTo(stats.peak, 0.5);
  });

  it("handles digital silence without NaN", () => {
    const stats = computeStats(new Float64Array(1000), 1, 8000, 0);
    assert.equal(stats.peak, 0);
    assert.equal(stats.peakDbfs, -Infinity);
    assert.equal(stats.rms, 0);
    assert.equal(stats.crestFactorDb, 0);
    assert.equal(stats.clipped, false);
  });

  it("flags clipping when the decoder counted full-scale samples", () => {
    const stats = computeStats(new Float64Array([1, -1, 0.2]), 1, 8000, 2);
    assert.equal(stats.clippedSamples, 2);
    assert.equal(stats.clipped, true);
  });

  it("computes crest factor as peak minus RMS in dB", () => {
    const samples = new Float64Array(sineWave(1, 0.5));
    const stats = computeStats(samples, 1, 8000, 0);
    // A sine wave's crest factor is 10*log10(2) ≈ 3.01 dB.
    closeTo(stats.crestFactorDb, 3.01, 0.1);
  });
});

describe("toDbfs", () => {
  it("converts amplitudes to dBFS", () => {
    assert.equal(toDbfs(1), 0);
    closeTo(toDbfs(0.5), -6.02, 0.01);
    assert.equal(toDbfs(0), -Infinity);
  });
});

describe("findSilence", () => {
  it("finds a silent stretch between two tones", () => {
    const sampleRate = 8000;
    const tone = sineWave(0.5, 0.5, sampleRate);
    const quiet = new Array(4000).fill(0);
    const samples = new Float64Array([...tone, ...quiet, ...tone]);
    const segments = findSilence(samples, 1, sampleRate);
    assert.equal(segments.length, 1);
    closeTo(segments[0].startSeconds, 0.5, 0.01);
    closeTo(segments[0].endSeconds, 1.0, 0.01);
    closeTo(segments[0].durationSeconds, 0.5, 0.01);
  });

  it("ignores silences shorter than the minimum duration", () => {
    const samples = new Float64Array([...sineWave(0.2), ...new Array(100).fill(0), ...sineWave(0.2)]);
    const segments = findSilence(samples, 1, 8000, { minDurationSeconds: 0.1 });
    assert.equal(segments.length, 0);
  });

  it("detects silence at the start and end of a file", () => {
    const samples = new Float64Array([
      ...new Array(2000).fill(0),
      ...sineWave(0.2),
      ...new Array(2000).fill(0),
    ]);
    const segments = findSilence(samples, 1, 8000);
    assert.equal(segments.length, 2);
    closeTo(segments[0].startSeconds, 0, 1e-9);
    closeTo(segments[1].endSeconds, 0.7, 0.01);
  });

  it("respects a custom threshold", () => {
    // A quiet tone at -40 dBFS is silence at -30 dB but not at -50 dB.
    const quietTone = sineWave(0.5, 0.01);
    const samples = new Float64Array(quietTone);
    assert.equal(findSilence(samples, 1, 8000, { thresholdDb: -30 }).length, 1);
    assert.equal(findSilence(samples, 1, 8000, { thresholdDb: -50 }).length, 0);
  });
});

describe("validateWav", () => {
  it("passes a well-formed file with no issues", () => {
    const buffer = buildWav({ samples: [0.1, 0.2] });
    const issues = validateWav(parseWav(buffer), buffer.length);
    assert.deepEqual(issues, []);
  });

  it("warns when the RIFF size field disagrees with the file size", () => {
    const buffer = buildWav({ samples: [0.1], riffSizeOverride: 1234 });
    const issues = validateWav(parseWav(buffer), buffer.length);
    assert.equal(issues.length, 1);
    assert.equal(issues[0].code, "RIFF_SIZE_MISMATCH");
    assert.equal(issues[0].severity, "warning");
  });

  it("warns on byte-rate and block-align mismatches", () => {
    const buffer = buildWav({
      samples: [0.1, 0.2],
      byteRateOverride: 999,
      // 4 bytes of data stay frame-aligned with a block align of 4.
      blockAlignOverride: 4,
    });
    const issues = validateWav(parseWav(buffer), buffer.length);
    const codes = issues.map((i) => i.code);
    assert.ok(codes.includes("BYTE_RATE_MISMATCH"));
    assert.ok(codes.includes("BLOCK_ALIGN_MISMATCH"));
  });

  it("warns on an empty data chunk", () => {
    const buffer = buildWav({ samples: [] });
    const issues = validateWav(parseWav(buffer), buffer.length);
    assert.ok(issues.some((i) => i.code === "EMPTY_DATA"));
  });
});
