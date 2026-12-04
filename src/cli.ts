#!/usr/bin/env node
// wavinspect — zero-dependency WAV audio inspector CLI.
//
//   wavinspect inspect <file> [--json] [--silence-threshold <db>] [--min-silence <sec>]
//   wavinspect chunks  <file> [--json]
//   wavinspect stats   <file> [--json]
//   wavinspect check   <file> [--json] [--strict]
//
// <file> may be "-" to read from stdin. `check` exits 1 when the file
// has structural errors (or warnings, with --strict).

import { readFileSync } from "node:fs";
import {
  computeStats,
  findSilence,
  validateWav,
  type SilenceSegment,
} from "./analyze.js";
import {
  renderCheckText,
  renderChunksText,
  renderInspectText,
  renderStatsText,
  toJson,
} from "./format.js";
import { WavError } from "./riff.js";
import { decodeSamples, formatTagName, parseWav, type WavFile } from "./wav.js";

const VERSION = "1.0.0";

const USAGE = `wavinspect ${VERSION} — inspect WAV audio files

Usage:
  wavinspect inspect <file> [--json] [--silence-threshold <db>] [--min-silence <sec>]
  wavinspect chunks  <file> [--json]
  wavinspect stats   <file> [--json]
  wavinspect check   <file> [--json] [--strict]
  wavinspect --help | --version

Commands:
  inspect   full report: format, levels, clipping and silence
  chunks    list every RIFF chunk with offset and size
  stats     audio levels only (peak, RMS, DC offset, clipping)
  check     structural validation; exit 1 on errors

Options:
  --json                   machine-readable output
  --silence-threshold <db> dBFS below which audio counts as silence (default -50)
  --min-silence <sec>      shortest silence to report, in seconds (default 0.1)
  --strict                 with check: treat warnings as errors

<file> may be "-" to read from stdin.`;

interface Options {
  json: boolean;
  strict: boolean;
  silenceThresholdDb: number;
  minSilenceSeconds: number;
  file: string;
}

function parseArgs(argv: string[]): { command: string; options: Options } {
  const positional: string[] = [];
  const options: Options = {
    json: false,
    strict: false,
    silenceThresholdDb: -50,
    minSilenceSeconds: 0.1,
    file: "",
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") {
      options.json = true;
    } else if (arg === "--strict") {
      options.strict = true;
    } else if (arg === "--silence-threshold") {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value)) fail("expected a number after --silence-threshold");
      options.silenceThresholdDb = value;
    } else if (arg === "--min-silence") {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value) || value < 0) {
        fail("expected a non-negative number after --min-silence");
      }
      options.minSilenceSeconds = value;
    } else if (arg.startsWith("--silence-threshold=")) {
      const value = Number(arg.split("=", 2)[1]);
      if (!Number.isFinite(value)) fail("expected a number in --silence-threshold=<db>");
      options.silenceThresholdDb = value;
    } else if (arg.startsWith("--min-silence=")) {
      const value = Number(arg.split("=", 2)[1]);
      if (!Number.isFinite(value) || value < 0) {
        fail("expected a non-negative number in --min-silence=<sec>");
      }
      options.minSilenceSeconds = value;
    } else if (arg.startsWith("-") && arg !== "-") {
      fail(`unknown option ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  if (positional.length === 0) fail("missing command\n\n" + USAGE);
  if (positional.length > 2) fail("too many arguments\n\n" + USAGE);
  const command = positional[0];
  if (!["inspect", "chunks", "stats", "check"].includes(command)) {
    fail(`unknown command ${JSON.stringify(command)}\n\n${USAGE}`);
  }
  if (positional.length < 2) fail(`missing <file> for ${command}\n\n${USAGE}`);
  options.file = positional[1];

  return { command, options };
}

function fail(message: string): never {
  console.error(`wavinspect: ${message}`);
  process.exit(2);
}

function readInput(file: string): Buffer {
  if (file === "-") {
    return readFileSync(0);
  }
  try {
    return readFileSync(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    fail(code === "ENOENT" ? `no such file: ${file}` : `cannot read ${file}: ${(error as Error).message}`);
  }
}

function loadWav(file: string): { wav: WavFile; buffer: Buffer } {
  const buffer = readInput(file);
  try {
    return { wav: parseWav(buffer), buffer };
  } catch (error) {
    if (error instanceof WavError) {
      fail(`${error.code}: ${error.message}`);
    }
    throw error;
  }
}

function main(): void {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return;
  }
  if (argv.includes("--version") || argv.includes("-v")) {
    console.log(`wavinspect ${VERSION}`);
    return;
  }

  const { command, options } = parseArgs(argv);
  const { wav, buffer } = loadWav(options.file);

  if (command === "chunks") {
    if (options.json) {
      console.log(
        toJson({
          container: wav.riff.bigEndian ? "RIFX" : "RIFF",
          riffSize: wav.riff.riffSize,
          chunks: wav.riff.chunks.map((c) => ({
            id: c.id,
            size: c.size,
            offset: c.offset,
          })),
        }),
      );
    } else {
      console.log(renderChunksText(wav));
    }
    return;
  }

  if (command === "check") {
    const issues = validateWav(wav, buffer.length);
    const failing = issues.filter(
      (i) => i.severity === "error" || options.strict,
    );
    if (options.json) {
      console.log(toJson({ valid: failing.length === 0, issues }));
    } else {
      console.log(renderCheckText(issues));
    }
    if (failing.length > 0) process.exit(1);
    return;
  }

  const decoded = decodeSamples(wav);
  const stats = computeStats(
    decoded.samples,
    wav.format.numChannels,
    wav.format.sampleRate,
    decoded.clippedSamples,
  );

  if (command === "stats") {
    if (options.json) {
      console.log(toJson({ ...stats, durationSeconds: stats.durationSeconds }));
    } else {
      console.log(renderStatsText(stats));
    }
    return;
  }

  // inspect
  const silence: SilenceSegment[] = findSilence(
    decoded.samples,
    wav.format.numChannels,
    wav.format.sampleRate,
    {
      thresholdDb: options.silenceThresholdDb,
      minDurationSeconds: options.minSilenceSeconds,
    },
  );

  if (options.json) {
    console.log(
      toJson({
        file: options.file,
        fileSize: buffer.length,
        container: wav.riff.bigEndian ? "RIFX" : "RIFF",
        format: {
          audioFormat: wav.format.audioFormat,
          audioFormatName: formatTagName(wav.format.audioFormat),
          effectiveFormat: wav.format.effectiveFormat,
          effectiveFormatName: formatTagName(wav.format.effectiveFormat),
          numChannels: wav.format.numChannels,
          sampleRate: wav.format.sampleRate,
          byteRate: wav.format.byteRate,
          blockAlign: wav.format.blockAlign,
          bitsPerSample: wav.format.bitsPerSample,
          ...(wav.format.validBitsPerSample !== undefined
            ? { validBitsPerSample: wav.format.validBitsPerSample }
            : {}),
          ...(wav.format.channelMask !== undefined
            ? { channelMask: wav.format.channelMask }
            : {}),
        },
        frames: stats.frameCount,
        durationSeconds: stats.durationSeconds,
        stats,
        silence,
        chunks: wav.riff.chunks.map((c) => ({
          id: c.id,
          size: c.size,
          offset: c.offset,
        })),
      }),
    );
  } else {
    console.log(renderInspectText(wav, stats, silence, buffer.length));
  }
}

main();
