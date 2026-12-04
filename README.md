# WavInspector

A zero-dependency CLI that inspects WAV audio files: format, levels,
clipping and silence — plus a structural validator you can wire into CI.

```sh
wavinspect inspect song.wav
wavinspect stats   song.wav --json
wavinspect check   song.wav --strict
```

## Why this exists

Every audio tool eventually needs to answer the same boring questions
about a WAV file — is it really PCM, what sample rate, how loud is it,
is anything clipped, where are the silent gaps? Most answers come from
a heavyweight dependency (ffmpeg, a native audio library). WAV is a
simple enough container that a careful hand-rolled parser covers the
common cases with no dependencies at all, and reading the bytes
yourself means the tool also tells you when a file is malformed instead
of silently guessing.

## Commands

| Command | What it does |
| --- | --- |
| `inspect <file>` | Full report: format, levels, clipping, silence segments |
| `chunks <file>` | List every RIFF chunk with offset and size |
| `stats <file>` | Audio levels only: peak, RMS, DC offset, clipping |
| `check <file>` | Structural validation; exit 1 on errors |

Every command accepts `--json` for machine-readable output, and `<file>`
can be `-` to read from stdin. `inspect` also takes
`--silence-threshold <db>` (default `-50` dBFS) and `--min-silence <sec>`
(default `0.1`). `check --strict` turns warnings into failures.

## Example

```sh
$ wavinspect inspect vocal-take.wav
Format      PCM
Channels    2
Sample rate 48000 Hz
Bit depth   24-bit
Byte rate   288000 B/s
Block align 6 bytes
Frames      480000
Duration    10.000s
Data size   2880000 bytes (file: 2880044 bytes)
Container   RIFF (little-endian)

Levels
  ch 1  peak 0.9123 (-0.8 dBFS)  rms 0.2140 (-13.4 dBFS)  dc 0.00012
  ch 2  peak 0.9088 (-0.8 dBFS)  rms 0.2117 (-13.5 dBFS)  dc -0.00008
  overall peak 0.9123 (-0.8 dBFS)
  overall rms  0.2129 (-13.4 dBFS)
  crest factor 12.6 dB
  clipping     none

Silence     1 segment(s)
  0.000s – 0.412s (0.41s)
```

## Design decisions

- **Hand-rolled RIFF parser, no dependencies.** The container is a
  12-byte header plus length-prefixed chunks with one pad byte on odd
  sizes — small enough to parse correctly by hand, and the parser
  validates bounds instead of trusting declared sizes.
- **Decoding is separated from analysis.** `wav.ts` turns bytes into
  normalised `float64` samples; `analyze.ts` only ever sees those
  floats. Adding a new encoding means touching the decoder, not the
  statistics.
- **Clipping is counted at decode time.** Whether a sample is "at full
  scale" depends on the encoding (max code for integers, `>= 1.0` for
  floats), so the decoder records it while it still knows the format.
- **Validation distinguishes errors from warnings.** A wrong RIFF size
  field or a byte-rate mismatch usually means a sloppy writer, not a
  broken file — `check` reports them as warnings and only fails on
  them with `--strict`, so the same command works as a linter and as a
  CI gate.

## Supported formats

- Containers: RIFF (little-endian) and RIFX (big-endian). RF64 is
  rejected with a clear error.
- Encodings: PCM (8/16/24/32-bit), IEEE float (32/64-bit), A-law,
  mu-law, and `WAVE_FORMAT_EXTENSIBLE` wrapping any of those.
- Chunks: `fmt `, `data`, plus any extra chunks (`LIST`, `fact`,
  `cue `, `bext`, …) are listed by `chunks` and skipped when decoding.

## How to run

Requires Node.js 18+.

```sh
npm install
npm run build
node dist/src/cli.js inspect song.wav
# or, after npm link:
wavinspect inspect song.wav
```

## How to run tests

```sh
npm test
```

Tests build synthetic WAV buffers in memory (no fixture files) and
cover the RIFF parser, every supported encoding, level math against
known sine waves, silence detection, validation rules, and the CLI
end to end via spawned processes.

## Tech stack

- TypeScript (strict mode), compiled with `tsc`
- Node.js built-ins only at runtime — zero runtime dependencies
- `node:test` + `node:assert` for tests
