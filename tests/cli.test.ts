import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { buildWav, sineWave } from "./fixtures.js";

const CLI = join(process.cwd(), "dist", "src", "cli.js");

let dir = "";
let wavPath = "";
let emptyPath = "";
let badPath = "";

before(() => {
  dir = mkdtempSync(join(tmpdir(), "wavinspect-"));
  wavPath = join(dir, "tone.wav");
  writeFileSync(wavPath, buildWav({ samples: sineWave(0.5, 0.5) }));
  emptyPath = join(dir, "empty.wav");
  writeFileSync(emptyPath, buildWav({ samples: [] }));
  badPath = join(dir, "bad.wav");
  writeFileSync(badPath, Buffer.from("this is not a wav file at all"));
});

after(() => {
  // Temp files live under the OS temp dir; nothing to clean up here.
});

function run(args: string[], stdin?: Buffer) {
  return spawnSync(process.execPath, [CLI, ...args], {
    input: stdin,
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
  });
}

describe("CLI", () => {
  it("inspect prints format, duration and levels", () => {
    const result = run(["inspect", wavPath]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Sample rate 8000 Hz/);
    assert.match(result.stdout, /Duration\s+0\.500s/);
    assert.match(result.stdout, /overall peak 0\.5/);
    assert.match(result.stdout, /clipping\s+none/);
  });

  it("inspect --json returns a parseable report", () => {
    const result = run(["inspect", wavPath, "--json"]);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.format.audioFormatName, "PCM");
    assert.equal(report.format.numChannels, 1);
    assert.equal(report.format.sampleRate, 8000);
    assert.equal(report.frames, 4000);
    assert.equal(report.stats.peak, report.stats.channels[0].peak);
    assert.deepEqual(report.silence, []);
    assert.equal(report.chunks.length, 2);
  });

  it("inspect reports silence in a file with a quiet middle", () => {
    const path = join(dir, "gap.wav");
    const samples = [...sineWave(0.2), ...new Array(4000).fill(0), ...sineWave(0.2)];
    writeFileSync(path, buildWav({ samples }));
    const result = run(["inspect", path]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Silence\s+1 segment/);
  });

  it("chunks lists fmt and data with offsets", () => {
    const result = run(["chunks", wavPath]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /"fmt "/);
    assert.match(result.stdout, /"data"/);
  });

  it("chunks --json lists chunk sizes", () => {
    const result = run(["chunks", wavPath, "--json"]);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.container, "RIFF");
    assert.equal(report.chunks[0].id, "fmt ");
    assert.equal(report.chunks[0].size, 16);
  });

  it("stats prints peak and RMS only", () => {
    const result = run(["stats", wavPath]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /overall peak/);
    assert.doesNotMatch(result.stdout, /Silence/);
  });

  it("check passes a good file and fails a bad one", () => {
    const good = run(["check", wavPath]);
    assert.equal(good.status, 0, good.stderr);
    assert.match(good.stdout, /OK/);

    const bad = run(["check", badPath]);
    assert.equal(bad.status, 2, bad.stdout);
    assert.match(bad.stderr, /NOT_RIFF/);
  });

  it("check --strict fails on a RIFF size mismatch", () => {
    const path = join(dir, "mismatch.wav");
    writeFileSync(path, buildWav({ samples: [0.1], riffSizeOverride: 42 }));
    const loose = run(["check", path]);
    assert.equal(loose.status, 0, loose.stderr);
    assert.match(loose.stdout, /RIFF_SIZE_MISMATCH/);

    const strict = run(["check", path, "--strict"]);
    assert.equal(strict.status, 1);
    assert.match(strict.stdout, /RIFF_SIZE_MISMATCH/);
  });

  it("check --json reports validity and issues", () => {
    const result = run(["check", emptyPath, "--json"]);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.valid, true);
    assert.ok(report.issues.some((i: { code: string }) => i.code === "EMPTY_DATA"));
  });

  it("reads from stdin with -", () => {
    const buffer = buildWav({ samples: [0.5] });
    const result = run(["stats", "-"], buffer);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /overall peak 0\.5/);
  });

  it("exits 2 on a missing file and on unknown commands", () => {
    const missing = run(["inspect", join(dir, "nope.wav")]);
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /no such file/);

    const unknown = run(["frobnicate", wavPath]);
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /unknown command/);
  });

  it("--help and --version work", () => {
    assert.equal(run(["--help"]).status, 0);
    assert.match(run(["--help"]).stdout, /wavinspect/);
    assert.match(run(["--version"]).stdout, /1\.0\.0/);
  });
});
