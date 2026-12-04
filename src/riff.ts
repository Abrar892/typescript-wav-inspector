// Low-level RIFF container parsing.
//
// A WAV file is a RIFF file: a 12-byte header ("RIFF", size, "WAVE")
// followed by a sequence of chunks. Each chunk is an 8-byte header
// (4-byte ASCII id + 32-bit size) plus `size` bytes of payload, padded
// with one byte when the size is odd so the next chunk starts on an
// even boundary. RIFX is the big-endian twin of RIFF.

export class WavError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "WavError";
    this.code = code;
  }
}

export interface RiffChunk {
  /** Four-character chunk id, e.g. "fmt ", "data", "LIST". */
  id: string;
  /** Declared payload size in bytes (excluding the pad byte). */
  size: number;
  /** Offset of the chunk header within the file. */
  offset: number;
  /** Offset of the payload within the file. */
  dataOffset: number;
}

export interface RiffFile {
  /** True for RIFX (big-endian) files, false for RIFF (little-endian). */
  bigEndian: boolean;
  /** Size field from the RIFF header (file size minus 8). */
  riffSize: number;
  /** Chunks in file order. */
  chunks: RiffChunk[];
}

/** Read an ASCII tag of `length` bytes at `offset`. */
export function readTag(buffer: Buffer, offset: number, length = 4): string {
  return buffer.toString("ascii", offset, offset + length);
}

function readU32(buffer: Buffer, offset: number, bigEndian: boolean): number {
  return bigEndian ? buffer.readUInt32BE(offset) : buffer.readUInt32LE(offset);
}

/**
 * Parse the RIFF container structure of a buffer.
 *
 * Validates the RIFF/RIFX + WAVE magic, then walks every chunk,
 * recording ids, sizes and offsets. Payload bytes are not copied —
 * callers slice them from the original buffer.
 *
 * @throws {WavError} with code `TRUNCATED`, `NOT_RIFF` or `NOT_WAVE`.
 */
export function parseRiff(buffer: Buffer): RiffFile {
  if (buffer.length < 12) {
    throw new WavError(
      "TRUNCATED",
      `file is ${buffer.length} bytes, shorter than the 12-byte RIFF header`,
    );
  }

  const magic = readTag(buffer, 0);
  let bigEndian: boolean;
  if (magic === "RIFF") {
    bigEndian = false;
  } else if (magic === "RIFX") {
    bigEndian = true;
  } else if (magic === "RF64") {
    throw new WavError(
      "UNSUPPORTED",
      "RF64 files (with a ds64 chunk) are not supported; use a plain RIFF WAV file",
    );
  } else {
    throw new WavError(
      "NOT_RIFF",
      `expected RIFF or RIFX magic, found ${JSON.stringify(magic)}`,
    );
  }

  if (readTag(buffer, 8) !== "WAVE") {
    throw new WavError(
      "NOT_WAVE",
      `expected WAVE form type, found ${JSON.stringify(readTag(buffer, 8))}`,
    );
  }

  const riffSize = readU32(buffer, 4, bigEndian);
  const chunks: RiffChunk[] = [];
  let offset = 12;

  while (offset + 8 <= buffer.length) {
    const id = readTag(buffer, offset);
    const size = readU32(buffer, offset + 4, bigEndian);
    const dataOffset = offset + 8;

    if (dataOffset + size > buffer.length) {
      throw new WavError(
        "TRUNCATED",
        `chunk ${JSON.stringify(id)} at offset ${offset} declares ${size} bytes ` +
          `but only ${buffer.length - dataOffset} remain`,
      );
    }

    chunks.push({ id, size, offset, dataOffset });
    // Chunks are word-aligned: odd sizes carry one pad byte.
    offset = dataOffset + size + (size % 2);
  }

  if (offset !== buffer.length && offset < buffer.length) {
    // Fewer than 8 bytes remain: trailing garbage, not a chunk header.
    throw new WavError(
      "TRUNCATED",
      `${buffer.length - offset} trailing byte(s) after the last chunk at offset ${offset}`,
    );
  }

  return { bigEndian, riffSize, chunks };
}

/** Find the first chunk with the given id, or undefined. */
export function findChunk(riff: RiffFile, id: string): RiffChunk | undefined {
  return riff.chunks.find((chunk) => chunk.id === id);
}

/** Find every chunk with the given id, in file order. */
export function findChunks(riff: RiffFile, id: string): RiffChunk[] {
  return riff.chunks.filter((chunk) => chunk.id === id);
}
