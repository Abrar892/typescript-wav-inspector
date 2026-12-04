import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decodeSamples, parseWav, WavError } from "../src/wav.js";
import { buildWav, sineWave } from "./fixtures.js";

const closeTo = (actual: number, expected: number, epsilon = 1e-4) => {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `expected ${actual} to be within ${epsilon} of ${expected}`,
  );
};

describe("parseWav", () => {
  it("parses a 16-bit mono PCM file", () => {
    const wav = parseWav(buildWav({ samples: sineWave(0.1), sampleRate: 8000 }));
    assert.equal(wav.format.audioFormat, 1);
    assert.equal(wav.format.numChannels, 1);
    assert.equal(wav.format.sampleRate, 8000);
    assert.equal(wav.format.bitsPerSample, 16);
    assert.equal(wav.frameCount, 800);
    closeTo(wav.durationSeconds, 0.1, 1e-9);
  });

  it("decodes 16-bit PCM samples to normalised floats", () => {
    const wav = parseWav(buildWav({ samples: [0, 0.5, -0.5, 1, -1] }));
    const { samples } = decodeSamples(wav);
    closeTo(samples[0], 0);
    closeTo(samples[1], 0.5, 1e-4);
    closeTo(samples[2], -0.5, 1e-4);
    // 1.0 clamps to the largest 16-bit code, 32767/32768.
    closeTo(samples[3], 32767 / 32768, 1e-9);
    closeTo(samples[4], -1);
  });

  it("decodes 8-bit unsigned PCM centred on 128", () => {
    const wav = parseWav(buildWav({ bitsPerSample: 8, samples: [0, 0.5, -0.5] }));
    const { samples } = decodeSamples(wav);
    closeTo(samples[0], 0);
    closeTo(samples[1], 0.5, 1e-2);
    closeTo(samples[2], -0.5, 1e-2);
  });

  it("decodes 24-bit PCM with sign extension", () => {
    const wav = parseWav(buildWav({ bitsPerSample: 24, samples: [0.25, -0.25, 0] }));
    const { samples } = decodeSamples(wav);
    closeTo(samples[0], 0.25, 1e-6);
    closeTo(samples[1], -0.25, 1e-6);
    closeTo(samples[2], 0);
  });

  it("decodes 32-bit IEEE float samples verbatim", () => {
    const wav = parseWav(
      buildWav({ audioFormat: 3, bitsPerSample: 32, samples: [0.123, -0.987, 0] }),
    );
    const { samples } = decodeSamples(wav);
    closeTo(samples[0], 0.123, 1e-6);
    closeTo(samples[1], -0.987, 1e-6);
    closeTo(samples[2], 0);
  });

  it("decodes 64-bit IEEE float samples verbatim", () => {
    const wav = parseWav(
      buildWav({ audioFormat: 3, bitsPerSample: 64, samples: [0.123456789, -0.5] }),
    );
    const { samples } = decodeSamples(wav);
    closeTo(samples[0], 0.123456789, 1e-12);
    closeTo(samples[1], -0.5);
  });

  it("keeps stereo channels interleaved in order", () => {
    const wav = parseWav(
      buildWav({ numChannels: 2, samples: [0.1, 0.9, 0.2, 0.8] }),
    );
    const { samples } = decodeSamples(wav);
    assert.equal(wav.frameCount, 2);
    closeTo(samples[0], 0.1);
    closeTo(samples[1], 0.9);
    closeTo(samples[2], 0.2);
    closeTo(samples[3], 0.8);
  });

  it("unwraps WAVE_FORMAT_EXTENSIBLE to its subformat", () => {
    const wav = parseWav(
      buildWav({ audioFormat: 0xfffe, extensible: true, samples: [0.5, -0.5] }),
    );
    assert.equal(wav.format.audioFormat, 0xfffe);
    assert.equal(wav.format.effectiveFormat, 1);
    assert.equal(wav.format.validBitsPerSample, 16);
    const { samples } = decodeSamples(wav);
    closeTo(samples[0], 0.5);
    closeTo(samples[1], -0.5);
  });

  it("decodes big-endian RIFX samples", () => {
    const wav = parseWav(buildWav({ bigEndian: true, samples: [0.5, -0.25] }));
    const { samples } = decodeSamples(wav);
    closeTo(samples[0], 0.5);
    closeTo(samples[1], -0.25);
  });

  it("decodes A-law and mu-law bytes to the right ballpark", () => {
    // G.711 silence codes: A-law 0xD5, mu-law 0xFF.
    const alaw = parseWav(buildWav({ audioFormat: 6, bitsPerSample: 8, rawData: Buffer.from([0xd5]) }));
    closeTo(decodeSamples(alaw).samples[0], 0, 1e-3);
    const mulaw = parseWav(buildWav({ audioFormat: 7, bitsPerSample: 8, rawData: Buffer.from([0xff]) }));
    closeTo(decodeSamples(mulaw).samples[0], 0, 1e-3);
    // A-law 0xAA is a loud negative sample; mu-law 0x80 a loud positive one.
    const alawLoud = parseWav(buildWav({ audioFormat: 6, bitsPerSample: 8, rawData: Buffer.from([0xaa]) }));
    assert.ok(decodeSamples(alawLoud).samples[0] < -0.5);
    const mulawLoud = parseWav(buildWav({ audioFormat: 7, bitsPerSample: 8, rawData: Buffer.from([0x80]) }));
    assert.ok(decodeSamples(mulawLoud).samples[0] > 0.5);
  });

  it("counts full-scale samples as clipped", () => {
    const wav = parseWav(buildWav({ samples: [1, -1, 0.5, 1] }));
    const { clippedSamples } = decodeSamples(wav);
    assert.equal(clippedSamples, 3);
  });

  it("rejects a file with no fmt chunk", () => {
    assert.throws(
      () => parseWav(buildWav({ omitFmt: true, samples: [0] })),
      (e: unknown) => e instanceof WavError && e.code === "MISSING_FMT",
    );
  });

  it("rejects a file with no data chunk", () => {
    assert.throws(
      () => parseWav(buildWav({ omitData: true })),
      (e: unknown) => e instanceof WavError && e.code === "MISSING_DATA",
    );
  });

  it("rejects an unknown audio format", () => {
    assert.throws(
      () => parseWav(buildWav({ audioFormat: 0x55, samples: [0] })),
      (e: unknown) => e instanceof WavError && e.code === "UNSUPPORTED_FORMAT",
    );
  });

  it("rejects a fmt chunk smaller than 16 bytes", () => {
    assert.throws(
      () =>
        parseWav(
          buildWav({ fmtPayloadOverride: Buffer.alloc(10), samples: [0] }),
        ),
      (e: unknown) => e instanceof WavError && e.code === "BAD_FMT",
    );
  });

  it("rejects a data chunk that is not frame-aligned", () => {
    assert.throws(
      () =>
        parseWav(
          buildWav({ numChannels: 2, rawData: Buffer.from([0, 0, 0]) }),
        ),
      (e: unknown) => e instanceof WavError && e.code === "BAD_DATA",
    );
  });

  it("rejects zero channels and zero sample rate", () => {
    assert.throws(
      () => parseWav(buildWav({ numChannels: 0, samples: [0] })),
      (e: unknown) => e instanceof WavError && e.code === "BAD_FMT",
    );
    assert.throws(
      () => parseWav(buildWav({ sampleRate: 0, samples: [0] })),
      (e: unknown) => e instanceof WavError && e.code === "BAD_FMT",
    );
  });
});
