// Human-readable and JSON report rendering.

import type { AudioStats, SilenceSegment, ValidationIssue } from "./analyze.js";
import { formatTagName, type WavFile } from "./wav.js";

export function formatDbfs(value: number): string {
  if (!Number.isFinite(value)) return "-inf dBFS";
  return `${value.toFixed(1)} dBFS`;
}

function formatSeconds(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds - minutes * 60;
  const whole = Math.floor(rest);
  const millis = Math.round((rest - whole) * 1000);
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return minutes > 0
    ? `${minutes}:${pad(whole)}.${pad(millis, 3)}`
    : `${whole}.${pad(millis, 3)}s`;
}

export function renderInspectText(
  wav: WavFile,
  stats: AudioStats,
  silence: SilenceSegment[],
  fileSize: number,
): string {
  const { format } = wav;
  const lines: string[] = [];

  lines.push(`Format      ${formatTagName(format.audioFormat)}` +
    (format.audioFormat === 0xfffe ? ` (${formatTagName(format.effectiveFormat)})` : ""));
  lines.push(`Channels    ${format.numChannels}`);
  lines.push(`Sample rate ${format.sampleRate} Hz`);
  lines.push(`Bit depth   ${format.bitsPerSample}-bit` +
    (format.validBitsPerSample !== undefined ? ` (${format.validBitsPerSample} valid)` : ""));
  lines.push(`Byte rate   ${format.byteRate} B/s`);
  lines.push(`Block align ${format.blockAlign} bytes`);
  lines.push(`Frames      ${stats.frameCount}`);
  lines.push(`Duration    ${formatSeconds(stats.durationSeconds)}`);
  lines.push(`Data size   ${wav.dataChunk.size} bytes (file: ${fileSize} bytes)`);
  lines.push(`Container   ${wav.riff.bigEndian ? "RIFX (big-endian)" : "RIFF (little-endian)"}`);
  lines.push("");
  lines.push("Levels");
  for (const ch of stats.channels) {
    lines.push(
      `  ch ${ch.channel}  peak ${ch.peak.toFixed(4)} (${formatDbfs(ch.peakDbfs)})  ` +
      `rms ${ch.rms.toFixed(4)} (${formatDbfs(ch.rmsDbfs)})  dc ${ch.dcOffset.toFixed(5)}`,
    );
  }
  lines.push(`  overall peak ${stats.peak.toFixed(4)} (${formatDbfs(stats.peakDbfs)})`);
  lines.push(`  overall rms  ${stats.rms.toFixed(4)} (${formatDbfs(stats.rmsDbfs)})`);
  lines.push(`  crest factor ${stats.crestFactorDb.toFixed(1)} dB`);
  lines.push(
    stats.clipped
      ? `  clipping     ${stats.clippedSamples} sample(s) at full scale`
      : "  clipping     none",
  );
  lines.push("");
  if (silence.length === 0) {
    lines.push("Silence     none found");
  } else {
    lines.push(`Silence     ${silence.length} segment(s)`);
    for (const seg of silence) {
      lines.push(
        `  ${formatSeconds(seg.startSeconds)} – ${formatSeconds(seg.endSeconds)} ` +
        `(${seg.durationSeconds.toFixed(2)}s)`,
      );
    }
  }
  return lines.join("\n");
}

export function renderChunksText(wav: WavFile): string {
  const lines = ["offset      id    size", "----------  ----  ----------"];
  for (const chunk of wav.riff.chunks) {
    lines.push(
      `${String(chunk.offset).padStart(10)}  ${JSON.stringify(chunk.id)}  ${chunk.size}`,
    );
  }
  return lines.join("\n");
}

export function renderStatsText(stats: AudioStats): string {
  const lines: string[] = [];
  lines.push(`Frames   ${stats.frameCount}`);
  lines.push(`Duration ${formatSeconds(stats.durationSeconds)}`);
  for (const ch of stats.channels) {
    lines.push(
      `ch ${ch.channel}  peak ${ch.peak.toFixed(4)} (${formatDbfs(ch.peakDbfs)})  ` +
      `rms ${ch.rms.toFixed(4)} (${formatDbfs(ch.rmsDbfs)})  dc ${ch.dcOffset.toFixed(5)}`,
    );
  }
  lines.push(`overall peak ${stats.peak.toFixed(4)} (${formatDbfs(stats.peakDbfs)})`);
  lines.push(`overall rms  ${stats.rms.toFixed(4)} (${formatDbfs(stats.rmsDbfs)})`);
  lines.push(`crest factor ${stats.crestFactorDb.toFixed(1)} dB`);
  lines.push(
    stats.clipped
      ? `clipping     ${stats.clippedSamples} sample(s) at full scale`
      : "clipping     none",
  );
  return lines.join("\n");
}

export function renderCheckText(issues: ValidationIssue[]): string {
  if (issues.length === 0) return "OK: file is a well-formed WAV file";
  const lines: string[] = [];
  for (const issue of issues) {
    lines.push(`${issue.severity.toUpperCase()} [${issue.code}] ${issue.message}`);
  }
  return lines.join("\n");
}

export function toJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}
