import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { findChunk, parseRiff, WavError } from "../src/riff.js";
import { buildWav } from "./fixtures.js";

describe("parseRiff", () => {
  it("parses a minimal RIFF/WAVE file and finds fmt and data chunks", () => {
    const buffer = buildWav({ samples: [0, 0.25, -0.5] });
    const riff = parseRiff(buffer);
    assert.equal(riff.bigEndian, false);
    assert.equal(riff.riffSize, buffer.length - 8);
    assert.deepEqual(
      riff.chunks.map((c) => c.id),
      ["fmt ", "data"],
    );
    assert.equal(findChunk(riff, "fmt ")?.size, 16);
    assert.equal(findChunk(riff, "data")?.size, 6);
  });

  it("parses RIFX (big-endian) files", () => {
    const buffer = buildWav({ bigEndian: true, samples: [0.5] });
    const riff = parseRiff(buffer);
    assert.equal(riff.bigEndian, true);
    assert.equal(findChunk(riff, "data")?.size, 2);
  });

  it("skips the pad byte after odd-sized chunks", () => {
    const buffer = buildWav({
      samples: [0],
      extraChunks: [{ id: "LIST", payload: Buffer.from("abc") }],
    });
    const riff = parseRiff(buffer);
    assert.deepEqual(
      riff.chunks.map((c) => c.id),
      ["fmt ", "LIST", "data"],
    );
    assert.equal(findChunk(riff, "LIST")?.size, 3);
    assert.equal(findChunk(riff, "data")?.offset, findChunk(riff, "LIST")!.dataOffset + 4);
  });

  it("rejects files shorter than the RIFF header", () => {
    assert.throws(
      () => parseRiff(Buffer.from("RIFF")),
      (e: unknown) => e instanceof WavError && e.code === "TRUNCATED",
    );
  });

  it("rejects non-RIFF magic", () => {
    const buffer = buildWav();
    buffer.write("NOPE", 0, 4, "ascii");
    assert.throws(
      () => parseRiff(buffer),
      (e: unknown) => e instanceof WavError && e.code === "NOT_RIFF",
    );
  });

  it("rejects a non-WAVE form type", () => {
    const buffer = buildWav();
    buffer.write("AVI ", 8, 4, "ascii");
    assert.throws(
      () => parseRiff(buffer),
      (e: unknown) => e instanceof WavError && e.code === "NOT_WAVE",
    );
  });

  it("rejects RF64 files with a clear message", () => {
    const buffer = buildWav();
    buffer.write("RF64", 0, 4, "ascii");
    assert.throws(
      () => parseRiff(buffer),
      (e: unknown) => e instanceof WavError && e.code === "UNSUPPORTED",
    );
  });

  it("rejects a chunk that runs past the end of the file", () => {
    const buffer = buildWav({ samples: [0, 0.5] });
    // Inflate the data chunk's declared size.
    const dataOffset = buffer.indexOf("data");
    buffer.writeUInt32LE(10_000, dataOffset + 4);
    assert.throws(
      () => parseRiff(buffer),
      (e: unknown) => e instanceof WavError && e.code === "TRUNCATED",
    );
  });

  it("rejects trailing garbage after the last chunk", () => {
    const buffer = Buffer.concat([buildWav({ samples: [0] }), Buffer.from("xyz")]);
    assert.throws(
      () => parseRiff(buffer),
      (e: unknown) => e instanceof WavError && e.code === "TRUNCATED",
    );
  });
});
