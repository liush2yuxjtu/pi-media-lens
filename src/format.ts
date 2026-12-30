import type { DoctorReport, InspectMediaResult, MediaLensConfig } from "./types.ts";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function buildStructuredSummaryPayload(result: InspectMediaResult): Record<string, unknown> {
  return {
    file: result.metadata.path,
    kind: result.metadata.kind,
    container: result.metadata.containerFormat,
    durationSec: result.metadata.durationSec,
    sizeBytes: result.metadata.sizeBytes,
    window: result.window,
    video: result.metadata.video,
    audioStream: result.metadata.audio,
    frames: result.frames.map((f) => ({
      index: f.index,
      timestampSec: f.timestampSec,
      width: f.width,
      height: f.height,
      dominantHex: f.dominantHex,
      audioActive: f.audioActive,
      ...(f.filePath ? { filePath: f.filePath } : {}),
    })),
    contactSheet: result.contactSheet
      ? {
          width: result.contactSheet.width,
          height: result.contactSheet.height,
          cols: result.contactSheet.cols,
          rows: result.contactSheet.rows,
          renderer: result.contactSheet.renderer,
          ...(result.contactSheet.filePath ? { filePath: result.contactSheet.filePath } : {}),
        }
      : null,
    visualChanges: result.visualChanges,
    audioEvents: result.audio?.events ?? [],
    audioLevels: result.audio
      ? {
          meanVolumeDb: result.audio.meanVolumeDb,
          maxVolumeDb: result.audio.maxVolumeDb,
          noiseThresholdDb: result.audio.noiseThresholdDb,
          method: result.audio.method,
        }
      : null,
    audioVisualSync: result.audioVisualSync,
    timeline: result.timeline,
    transcription:
      result.transcription.status === "ok"
        ? {
            status: "ok",
            provider: result.transcription.provider,
            text: result.transcription.text,
            segments: result.transcription.segments ?? [],
          }
        : result.transcription.message,
    warnings: result.warnings,
  };
}

export function formatInspectionReport(result: InspectMediaResult, options: { includeJson?: boolean } = {}): string {
  const { metadata, window: win, frames, contactSheet, visualChanges, audio, audioVisualSync, timeline, transcription, warnings } =
    result;
  const lines: string[] = [];

  lines.push(`# Media Inspection: ${metadata.fileName}`);
  lines.push(
    `- Path: ${metadata.path}`,
    `- Type: ${metadata.kind} (${metadata.containerFormat}) | Duration: ${metadata.durationSec.toFixed(3)}s | Size: ${formatBytes(metadata.sizeBytes)}`,
  );

  if (metadata.video) {
    lines.push(
      `- Video: ${metadata.video.codec} ${metadata.video.width}x${metadata.video.height}` +
        `${metadata.video.fps ? ` @ ${metadata.video.fps} fps` : ""}` +
        `${metadata.video.pixelFormat ? ` (${metadata.video.pixelFormat})` : ""}`,
    );
  }
  if (metadata.audio) {
    lines.push(
      `- Audio: ${metadata.audio.codec}` +
        `${metadata.audio.sampleRate ? ` ${metadata.audio.sampleRate} Hz` : ""}` +
        `${metadata.audio.channels ? ` ${metadata.audio.channels}ch` : ""}` +
        `${metadata.audio.channelLayout ? ` (${metadata.audio.channelLayout})` : ""}`,
    );
  }

  lines.push(
    `- Inspected window: ${win.startSec.toFixed(2)}s -> ${win.endSec.toFixed(2)}s` +
      `${frames.length > 0 ? ` | Extracted ${frames.length} frame(s)` : ""}` +
      `${contactSheet ? ` | Contact sheet: ${contactSheet.width}x${contactSheet.height} (${contactSheet.cols}x${contactSheet.rows}, ${contactSheet.renderer})` : ""}`,
  );

  if (contactSheet?.filePath) {
    lines.push(`- Contact sheet file: ${contactSheet.filePath}`);
  }

  if (audioVisualSync) {
    lines.push("", "## Audio-Visual Sync", `- ${audioVisualSync.summary}`);
  }

  if (audio) {
    lines.push("", "## Audio Events");
    if (audio.meanVolumeDb !== null || audio.maxVolumeDb !== null) {
      lines.push(
        `- Levels: mean ${audio.meanVolumeDb?.toFixed(1) ?? "n/a"} dBFS, max ${audio.maxVolumeDb?.toFixed(1) ?? "n/a"} dBFS (threshold ${audio.noiseThresholdDb} dBFS, method: ${audio.method})`,
      );
    }
    if (audio.events.length === 0) {
      lines.push("- No audio activity above threshold detected.");
    } else {
      for (const ev of audio.events) {
        lines.push(`- ${ev.label}`);
      }
    }
  }

  if (visualChanges.length > 0) {
    lines.push("", "## Visual Changes");
    for (const vc of visualChanges) {
      lines.push(`- ${vc.summary}`);
    }
  }

  if (timeline.length > 0) {
    lines.push("", "## Chronological Timeline");
    for (const entry of timeline) {
      lines.push(`- ${entry.timestampSec.toFixed(2)}s [${entry.type}] ${entry.summary}`);
    }
  }

  lines.push("", "## Transcription");
  if (transcription.status === "ok") {
    lines.push(`- Provider: ${transcription.provider}`);
    lines.push(`- Text: ${transcription.text || "(empty)"}`);
  } else {
    lines.push(`- transcription: ${transcription.message}`);
  }

  if (warnings.length > 0) {
    lines.push("", "## Warnings");
    for (const w of warnings) {
      lines.push(`- ${w}`);
    }
  }

  if (options.includeJson !== false) {
    lines.push("", "```json", JSON.stringify(buildStructuredSummaryPayload(result), null, 2), "```");
  }

  return lines.join("\n");
}

export function formatPromptHookContext(result: InspectMediaResult): string {
  const payload = buildStructuredSummaryPayload(result);
  const compactLines = [
    `<media-lens-context path="${result.metadata.path}">`,
    `File: ${result.metadata.fileName} (${result.metadata.kind}, ${result.metadata.containerFormat}, ${result.metadata.durationSec.toFixed(2)}s)`,
  ];

  if (result.contactSheet?.filePath) {
    compactLines.push(`Contact sheet PNG: ${result.contactSheet.filePath} (${result.frames.length} timestamped frames attached as image)`);
  } else if (result.frames.length > 0) {
    compactLines.push(`Extracted ${result.frames.length} timestamped keyframe(s) attached as image`);
  }

  if (result.audioVisualSync) {
    compactLines.push(`Audio-Visual Sync: ${result.audioVisualSync.summary}`);
  }

  if (result.audio && result.audio.events.length > 0) {
    compactLines.push(`Audio Events: ${result.audio.events.map((e) => e.label).join("; ")}`);
  }

  if (result.visualChanges.length > 0) {
    compactLines.push(`Visual Changes: ${result.visualChanges.map((v) => v.summary).join("; ")}`);
  }

  compactLines.push(
    `Transcription: ${result.transcription.status === "ok" ? `${result.transcription.provider}: ${result.transcription.text}` : result.transcription.message}`,
  );
  compactLines.push("Structured Timeline JSON:");
  compactLines.push(JSON.stringify(payload));
  compactLines.push("</media-lens-context>");
  return compactLines.join("\n");
}

export function formatDoctorReport(report: DoctorReport): string {
  const lines: string[] = [
    "pi-media-lens doctor",
    `Status: ${report.ready ? "READY" : "NOT READY"}`,
    `- ffmpeg: ${report.ffmpeg.available ? `OK (${report.ffmpeg.path})` : "MISSING"}`,
  ];
  if (report.ffmpeg.version) {
    lines.push(`  version: ${report.ffmpeg.version}`);
  }
  lines.push(
    `  filters: silencedetect=${report.ffmpeg.hasSilencedetect ? "yes" : "no"}, volumedetect=${report.ffmpeg.hasVolumedetect ? "yes" : "no"}, tile=${report.ffmpeg.hasTile ? "yes" : "no"}, drawtext=${report.ffmpeg.hasDrawtext ? "yes" : "no (using built-in bitmap PNG renderer)"}`,
  );
  lines.push(`- ffprobe: ${report.ffprobe.available ? `OK (${report.ffprobe.path})` : "MISSING"}`);
  if (report.ffprobe.version) {
    lines.push(`  version: ${report.ffprobe.version}`);
  }
  lines.push("- Optional transcribers:");
  for (const t of report.transcribers) {
    lines.push(`  * ${t.name}: ${t.available ? "AVAILABLE" : "unavailable"} — ${t.note}`);
  }
  return lines.join("\n");
}

export function formatConfigReport(
  config: MediaLensConfig,
  globalConfigPath: string,
  projectConfigPath: string | null,
): string {
  const lines = [
    "pi-media-lens config",
    `Global config: ${globalConfigPath}`,
    `Project config: ${projectConfigPath ?? "(none / untrusted)"}`,
    "",
    JSON.stringify(config, null, 2),
    "",
    "Update with: /media-lens config set <key> <value> | /media-lens config reset",
  ];
  return lines.join("\n");
}
