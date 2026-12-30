import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DEFAULT_CONFIG } from "./config.ts";
import { buildContactSheetPng, encodeRgbPng } from "./png.ts";
import { classifyMediaExtension, expandAndResolvePath } from "./prompt-hook.ts";
import type {
  AudioAnalysis,
  AudioEnergyBucket,
  AudioEvent,
  AudioStreamInfo,
  AudioVisualSyncSummary,
  ContactSheetArtifact,
  DoctorReport,
  DoctorTranscriberCheck,
  ExtractedFrame,
  FrameMode,
  InspectMediaOptions,
  InspectMediaResult,
  MediaLensConfig,
  MediaMetadata,
  TimelineEvent,
  TranscriptionResult,
  TranscriptSegment,
  VideoStreamInfo,
  VisualChangeEvent,
} from "./types.ts";

export const TRANSCRIPTION_UNAVAILABLE_MESSAGE =
  "unavailable (install whisper-cli or configure provider)";

interface ExecBinaryResult {
  code: number;
  stdout: Buffer;
  stderr: string;
  killed: boolean;
  spawnError?: string;
}

interface ExecBinaryOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  maxStdoutBytes?: number;
  maxStderrBytes?: number;
}

function roundSec(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function roundDb(value: number): number {
  return Math.round(value * 10) / 10;
}

export async function execBinary(
  command: string,
  args: string[],
  options: ExecBinaryOptions = {},
): Promise<ExecBinaryResult> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const maxStdoutBytes = options.maxStdoutBytes ?? 64 * 1024 * 1024;
  const maxStderrBytes = options.maxStderrBytes ?? 4 * 1024 * 1024;

  if (options.signal?.aborted) {
    return { code: 130, stdout: Buffer.alloc(0), stderr: "Aborted", killed: true };
  }

  return new Promise<ExecBinaryResult>((resolvePromise) => {
    let settled = false;
    let killed = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
      });
    } catch (err) {
      resolvePromise({
        code: 127,
        stdout: Buffer.alloc(0),
        stderr: "",
        killed: false,
        spawnError: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    const terminate = () => {
      if (killed) return;
      killed = true;
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
      const forceTimer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 2000);
      forceTimer.unref?.();
    };

    const timeoutHandle =
      timeoutMs > 0
        ? setTimeout(() => {
            terminate();
          }, timeoutMs)
        : null;
    timeoutHandle?.unref?.();

    const onAbort = () => terminate();
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const cleanup = () => {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      options.signal?.removeEventListener("abort", onAbort);
    };

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutBytes < maxStdoutBytes) {
        const remaining = maxStdoutBytes - stdoutBytes;
        stdoutChunks.push(chunk.length > remaining ? chunk.subarray(0, remaining) : chunk);
        stdoutBytes += chunk.length;
      }
      if (stdoutBytes > maxStdoutBytes) {
        terminate();
      }
    });

    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes < maxStderrBytes) {
        const remaining = maxStderrBytes - stderrBytes;
        stderrChunks.push(chunk.length > remaining ? chunk.subarray(0, remaining) : chunk);
        stderrBytes += chunk.length;
      }
    });

    child.on("error", (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise({
        code: err.code === "ENOENT" ? 127 : 1,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        killed,
        spawnError: err.message,
      });
    });

    child.on("close", (code, sig) => {
      if (settled) return;
      settled = true;
      cleanup();
      const exitCode = code ?? (sig ? 128 : 1);
      resolvePromise({
        code: exitCode,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        killed,
      });
    });
  });
}

async function resolveBinaryPath(command: string, signal?: AbortSignal): Promise<string | null> {
  if (command.includes("/") || command.includes("\\")) {
    return existsSync(command) ? command : null;
  }
  const locator = process.platform === "win32" ? "where" : "which";
  const res = await execBinary(locator, [command], { signal, timeoutMs: 5000 });
  if (res.code !== 0) return null;
  const firstLine = res.stdout.toString("utf8").split(/\r?\n/).find((line) => line.trim().length > 0);
  return firstLine?.trim() ?? null;
}

let cachedFfmpegFilters: Map<string, Set<string>> = new Map();

async function getFfmpegFilterSet(ffmpegPath: string, signal?: AbortSignal): Promise<Set<string>> {
  const existing = cachedFfmpegFilters.get(ffmpegPath);
  if (existing) return existing;

  const res = await execBinary(ffmpegPath, ["-hide_banner", "-filters"], { signal, timeoutMs: 8000 });
  const filters = new Set<string>();
  if (res.code === 0) {
    const text = `${res.stdout.toString("utf8")}\n${res.stderr}`;
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^\s*[A-Za-z.]{2,4}\s+([a-zA-Z0-9_]+)\s+[AVN|]+->[AVN|]+/);
      if (match) {
        filters.add(match[1]);
      }
    }
  }
  cachedFfmpegFilters.set(ffmpegPath, filters);
  return filters;
}

export async function runDoctor(
  config: MediaLensConfig = DEFAULT_CONFIG,
  signal?: AbortSignal,
): Promise<DoctorReport> {
  const [ffmpegBin, ffprobeBin, ffmpegVer, ffprobeVer, filters] = await Promise.all([
    resolveBinaryPath(config.ffmpegPath, signal),
    resolveBinaryPath(config.ffprobePath, signal),
    execBinary(config.ffmpegPath, ["-version"], { signal, timeoutMs: 5000 }),
    execBinary(config.ffprobePath, ["-version"], { signal, timeoutMs: 5000 }),
    getFfmpegFilterSet(config.ffmpegPath, signal),
  ]);

  const ffmpegVersionLine =
    ffmpegVer.code === 0
      ? ffmpegVer.stdout.toString("utf8").split(/\r?\n/)[0]?.trim() ?? null
      : null;
  const ffprobeVersionLine =
    ffprobeVer.code === 0
      ? ffprobeVer.stdout.toString("utf8").split(/\r?\n/)[0]?.trim() ?? null
      : null;

  const [whisperCliPath, whisperPath, mlxWhisperPath] = await Promise.all([
    resolveBinaryPath("whisper-cli", signal),
    resolveBinaryPath("whisper", signal),
    resolveBinaryPath("mlx_whisper", signal),
  ]);

  const whisperModelPath = config.whisperModelPath ?? process.env.WHISPER_MODEL_PATH ?? null;
  const apiKeyPresent = Boolean(process.env[config.transcriptionApiKeyEnv]?.trim());

  const transcribers: DoctorTranscriberCheck[] = [
    {
      name: "whisper-cli",
      available: Boolean(whisperCliPath && whisperModelPath && existsSync(whisperModelPath)),
      path: whisperCliPath,
      note: whisperCliPath
        ? whisperModelPath && existsSync(whisperModelPath)
          ? `ready (model: ${whisperModelPath})`
          : "binary found, set whisperModelPath or WHISPER_MODEL_PATH"
        : "not installed on PATH",
    },
    {
      name: "whisper",
      available: Boolean(whisperPath),
      path: whisperPath,
      note: whisperPath ? "ready" : "not installed on PATH",
    },
    {
      name: "mlx_whisper",
      available: Boolean(mlxWhisperPath),
      path: mlxWhisperPath,
      note: mlxWhisperPath ? "ready" : "not installed on PATH",
    },
    {
      name: "openai-compatible-api",
      available:
        apiKeyPresent &&
        (config.transcriptionProvider === "openai" || Boolean(config.transcriptionApiUrl)),
      path: config.transcriptionApiUrl ?? "https://api.openai.com/v1/audio/transcriptions",
      note: apiKeyPresent
        ? config.transcriptionProvider === "openai" || config.transcriptionApiUrl
          ? `configured via ${config.transcriptionApiKeyEnv}`
          : `${config.transcriptionApiKeyEnv} set (opt in via transcriptionProvider=openai)`
        : `${config.transcriptionApiKeyEnv} not set`,
    },
  ];

  const ffmpegAvailable = ffmpegVer.code === 0 && Boolean(ffmpegBin);
  const ffprobeAvailable = ffprobeVer.code === 0 && Boolean(ffprobeBin);
  const ready = ffmpegAvailable && ffprobeAvailable;

  const hasDrawtext = filters.has("drawtext");
  const hasTile = filters.has("tile");
  const hasSilencedetect = filters.has("silencedetect");
  const hasVolumedetect = filters.has("volumedetect");

  const availableTranscribers = transcribers.filter((t) => t.available).map((t) => t.name);
  const summary = ready
    ? `Ready: ffmpeg & ffprobe available. Contact sheet renderer: built-in bitmap PNG (${hasDrawtext ? "drawtext also available" : "no drawtext needed"}). Transcribers: ${availableTranscribers.length > 0 ? availableTranscribers.join(", ") : "none (optional)"}.`
    : `Missing required binaries: ${[!ffmpegAvailable ? "ffmpeg" : null, !ffprobeAvailable ? "ffprobe" : null].filter(Boolean).join(", ")}.`;

  return {
    ffmpeg: {
      available: ffmpegAvailable,
      path: ffmpegBin,
      version: ffmpegVersionLine,
      hasDrawtext,
      hasTile,
      hasSilencedetect,
      hasVolumedetect,
    },
    ffprobe: {
      available: ffprobeAvailable,
      path: ffprobeBin,
      version: ffprobeVersionLine,
    },
    transcribers,
    ready,
    summary,
  };
}

function parseRatio(raw: unknown): number | null {
  if (typeof raw !== "string" || !raw.includes("/")) return null;
  const [numStr, denStr] = raw.split("/");
  const num = Number(numStr);
  const den = Number(denStr);
  if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0 || num <= 0) return null;
  return roundSec(num / den);
}

export function parseTimestampTag(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) return raw;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "N/A") return null;
  const asNum = Number(trimmed);
  if (Number.isFinite(asNum) && asNum >= 0) return asNum;

  const hms = trimmed.match(/^(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/);
  if (!hms) return null;
  const hours = Number(hms[1]);
  const mins = Number(hms[2]);
  const secs = Number(hms[3]);
  if (!Number.isFinite(hours) || !Number.isFinite(mins) || !Number.isFinite(secs)) return null;
  return hours * 3600 + mins * 60 + secs;
}

async function fallbackProbeDuration(
  filePath: string,
  config: MediaLensConfig,
  signal?: AbortSignal,
): Promise<number> {
  const res = await execBinary(
    config.ffmpegPath,
    ["-hide_banner", "-i", filePath, "-f", "null", "-"],
    { signal, timeoutMs: 20_000 },
  );
  let maxTime = 0;
  for (const match of res.stderr.matchAll(/time=(\d+:\d{2}:\d{2}(?:\.\d+)?)/g)) {
    const parsed = parseTimestampTag(match[1]);
    if (parsed !== null && parsed > maxTime) {
      maxTime = parsed;
    }
  }
  return roundSec(maxTime);
}

export async function probeMedia(
  inputPath: string,
  config: MediaLensConfig = DEFAULT_CONFIG,
  cwd: string = process.cwd(),
  signal?: AbortSignal,
): Promise<MediaMetadata> {
  const resolvedPath = expandAndResolvePath(inputPath, cwd);
  if (!existsSync(resolvedPath)) {
    throw new Error(`Media file not found: ${resolvedPath}`);
  }
  const stat = statSync(resolvedPath);
  if (!stat.isFile()) {
    throw new Error(`Path is not a file: ${resolvedPath}`);
  }

  const probe = await execBinary(
    config.ffprobePath,
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", resolvedPath],
    { signal, timeoutMs: 15_000 },
  );

  if (probe.spawnError) {
    throw new Error(`Failed to execute ffprobe ("${config.ffprobePath}"): ${probe.spawnError}`);
  }
  if (probe.code !== 0) {
    throw new Error(`ffprobe failed (exit ${probe.code}): ${probe.stderr.trim() || "invalid or unsupported media"}`);
  }

  let parsed: {
    format?: Record<string, unknown>;
    streams?: Array<Record<string, unknown>>;
  };
  try {
    parsed = JSON.parse(probe.stdout.toString("utf8")) as {
      format?: Record<string, unknown>;
      streams?: Array<Record<string, unknown>>;
    };
  } catch (err) {
    throw new Error(`Failed to parse ffprobe JSON output: ${err instanceof Error ? err.message : String(err)}`);
  }

  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const format = parsed.format ?? {};

  const rawVideo = streams.find((s) => s.codec_type === "video" && (s.disposition as Record<string, unknown> | undefined)?.attached_pic !== 1);
  const rawAudio = streams.find((s) => s.codec_type === "audio");

  const video: VideoStreamInfo | null = rawVideo
    ? {
        codec: String(rawVideo.codec_name ?? "unknown"),
        width: Number(rawVideo.width ?? 0),
        height: Number(rawVideo.height ?? 0),
        fps: parseRatio(rawVideo.avg_frame_rate) ?? parseRatio(rawVideo.r_frame_rate),
        pixelFormat: typeof rawVideo.pix_fmt === "string" ? rawVideo.pix_fmt : null,
        durationSec:
          parseTimestampTag(rawVideo.duration) ??
          parseTimestampTag((rawVideo.tags as Record<string, unknown> | undefined)?.DURATION),
      }
    : null;

  const audio: AudioStreamInfo | null = rawAudio
    ? {
        codec: String(rawAudio.codec_name ?? "unknown"),
        sampleRate: rawAudio.sample_rate !== undefined ? Number(rawAudio.sample_rate) || null : null,
        channels: rawAudio.channels !== undefined ? Number(rawAudio.channels) || null : null,
        channelLayout: typeof rawAudio.channel_layout === "string" ? rawAudio.channel_layout : null,
        bitRate: rawAudio.bit_rate !== undefined ? Number(rawAudio.bit_rate) || null : null,
        durationSec:
          parseTimestampTag(rawAudio.duration) ??
          parseTimestampTag((rawAudio.tags as Record<string, unknown> | undefined)?.DURATION),
      }
    : null;

  let durationSec =
    parseTimestampTag(format.duration) ??
    Math.max(video?.durationSec ?? 0, audio?.durationSec ?? 0);
  if (!durationSec || durationSec <= 0) {
    durationSec = await fallbackProbeDuration(resolvedPath, config, signal);
  }

  const hasVideo = video !== null && video.width > 0 && video.height > 0;
  const hasAudio = audio !== null;
  const extKind = classifyMediaExtension(resolvedPath);
  const kind = hasVideo ? "video" : hasAudio ? "audio" : (extKind ?? "video");

  return {
    path: resolvedPath,
    fileName: basename(resolvedPath),
    kind,
    sizeBytes: stat.size,
    containerFormat: String(format.format_name ?? "unknown"),
    containerLongName: typeof format.format_long_name === "string" ? format.format_long_name : null,
    durationSec: roundSec(durationSec),
    bitRate: format.bit_rate !== undefined ? Number(format.bit_rate) || null : null,
    hasVideo,
    hasAudio,
    streamsCount: streams.length,
    video,
    audio,
  };
}

interface SilenceInterval {
  startSec: number;
  endSec: number;
}

export function parseSilenceDetectOutput(stderr: string, windowDurationSec: number): {
  silences: SilenceInterval[];
  meanVolumeDb: number | null;
  maxVolumeDb: number | null;
} {
  const silences: SilenceInterval[] = [];
  let openStart: number | null = null;
  let meanVolumeDb: number | null = null;
  let maxVolumeDb: number | null = null;

  for (const line of stderr.split(/\r?\n/)) {
    const startMatch = line.match(/silence_start:\s*([-+]?\d+(?:\.\d+)?)/);
    if (startMatch) {
      const value = Number(startMatch[1]);
      if (Number.isFinite(value)) {
        openStart = Math.max(0, value);
      }
      continue;
    }

    const endMatch = line.match(/silence_end:\s*([-+]?\d+(?:\.\d+)?)/);
    if (endMatch) {
      const endVal = Number(endMatch[1]);
      if (Number.isFinite(endVal)) {
        const durMatch = line.match(/silence_duration:\s*([-+]?\d+(?:\.\d+)?)/);
        const startVal =
          openStart !== null
            ? openStart
            : durMatch && Number.isFinite(Number(durMatch[1]))
              ? Math.max(0, endVal - Number(durMatch[1]))
              : 0;
        silences.push({
          startSec: Math.max(0, Math.min(windowDurationSec, startVal)),
          endSec: Math.max(0, Math.min(windowDurationSec, endVal)),
        });
        openStart = null;
      }
      continue;
    }

    const meanMatch = line.match(/mean_volume:\s*([-+]?\d+(?:\.\d+)?)\s*dB/);
    if (meanMatch) {
      const v = Number(meanMatch[1]);
      if (Number.isFinite(v)) meanVolumeDb = roundDb(v);
      continue;
    }

    const maxMatch = line.match(/max_volume:\s*([-+]?\d+(?:\.\d+)?)\s*dB/);
    if (maxMatch) {
      const v = Number(maxMatch[1]);
      if (Number.isFinite(v)) maxVolumeDb = roundDb(v);
    }
  }

  if (openStart !== null && openStart < windowDurationSec) {
    silences.push({
      startSec: Math.max(0, Math.min(windowDurationSec, openStart)),
      endSec: windowDurationSec,
    });
  }

  silences.sort((a, b) => a.startSec - b.startSec);
  const merged: SilenceInterval[] = [];
  for (const s of silences) {
    if (s.endSec <= s.startSec) continue;
    const prev = merged[merged.length - 1];
    if (prev && s.startSec <= prev.endSec + 0.01) {
      prev.endSec = Math.max(prev.endSec, s.endSec);
    } else {
      merged.push({ ...s });
    }
  }

  return { silences: merged, meanVolumeDb, maxVolumeDb };
}

export function invertSilenceIntervals(
  silences: SilenceInterval[],
  windowDurationSec: number,
  minEventSec = 0.02,
): Array<{ startSec: number; endSec: number }> {
  if (windowDurationSec <= 0) return [];
  const active: Array<{ startSec: number; endSec: number }> = [];
  let cursor = 0;

  for (const s of silences) {
    if (s.startSec > cursor + minEventSec) {
      active.push({ startSec: cursor, endSec: s.startSec });
    }
    cursor = Math.max(cursor, s.endSec);
  }

  if (windowDurationSec > cursor + minEventSec) {
    active.push({ startSec: cursor, endSec: windowDurationSec });
  }

  return active;
}

interface RmsWindow {
  startSec: number;
  endSec: number;
  rmsDb: number;
  peakDb: number;
}

function sampleToDb(amplitude: number): number {
  if (amplitude <= 1e-6) return -120;
  return roundDb(20 * Math.log10(amplitude));
}

function computePcmRmsWindows(
  pcmBuffer: Buffer,
  sampleRate: number,
  windowStartSec: number,
  windowMs = 50,
): RmsWindow[] {
  const sampleCount = Math.floor(pcmBuffer.length / 4);
  if (sampleCount === 0) return [];

  const samplesPerWindow = Math.max(1, Math.round((sampleRate * windowMs) / 1000));
  const windows: RmsWindow[] = [];

  for (let offset = 0; offset < sampleCount; offset += samplesPerWindow) {
    const endSample = Math.min(sampleCount, offset + samplesPerWindow);
    const n = endSample - offset;
    let sumSq = 0;
    let peak = 0;
    for (let i = offset; i < endSample; i++) {
      const sample = pcmBuffer.readFloatLE(i * 4);
      const abs = Math.abs(sample);
      if (abs > peak) peak = abs;
      sumSq += sample * sample;
    }
    const rms = Math.sqrt(sumSq / n);
    windows.push({
      startSec: roundSec(windowStartSec + offset / sampleRate),
      endSec: roundSec(windowStartSec + endSample / sampleRate),
      rmsDb: sampleToDb(rms),
      peakDb: sampleToDb(peak),
    });
  }

  return windows;
}

function summarizeWindowStats(
  windows: RmsWindow[],
  startSec: number,
  endSec: number,
): { rmsDb: number | null; peakDb: number | null } {
  const overlapping = windows.filter((w) => w.endSec > startSec && w.startSec < endSec);
  if (overlapping.length === 0) {
    return { rmsDb: null, peakDb: null };
  }
  let maxPeak = -120;
  let linearPowerSum = 0;
  for (const w of overlapping) {
    if (w.peakDb > maxPeak) maxPeak = w.peakDb;
    linearPowerSum += Math.pow(10, w.rmsDb / 10);
  }
  const avgRmsDb = roundDb(10 * Math.log10(Math.max(1e-12, linearPowerSum / overlapping.length)));
  return {
    rmsDb: avgRmsDb,
    peakDb: roundDb(maxPeak),
  };
}

function downsampleEnergyProfile(
  windows: RmsWindow[],
  noiseThresholdDb: number,
  maxBuckets = 30,
): AudioEnergyBucket[] {
  if (windows.length === 0) return [];
  const step = Math.max(1, Math.ceil(windows.length / maxBuckets));
  const buckets: AudioEnergyBucket[] = [];

  for (let i = 0; i < windows.length; i += step) {
    const slice = windows.slice(i, i + step);
    const startSec = slice[0].startSec;
    const endSec = slice[slice.length - 1].endSec;
    const peakDb = Math.max(...slice.map((w) => w.peakDb));
    const rmsDb = Math.max(...slice.map((w) => w.rmsDb));
    buckets.push({
      startSec,
      endSec,
      rmsDb: roundDb(rmsDb),
      peakDb: roundDb(peakDb),
      active: peakDb >= noiseThresholdDb,
    });
  }

  return buckets;
}

function detectRelativeSpikesFromRms(windows: RmsWindow[], noiseThresholdDb: number): Array<{ startSec: number; endSec: number }> {
  if (windows.length < 4) return [];
  const sortedRms = [...windows.map((w) => w.rmsDb)].sort((a, b) => a - b);
  const medianRms = sortedRms[Math.floor(sortedRms.length / 2)];
  const spikeThreshold = Math.max(noiseThresholdDb, medianRms + 10);

  const intervals: Array<{ startSec: number; endSec: number }> = [];
  let currentStart: number | null = null;
  let currentEnd = 0;

  for (const w of windows) {
    if (w.rmsDb >= spikeThreshold) {
      if (currentStart === null) {
        currentStart = w.startSec;
      }
      currentEnd = w.endSec;
    } else if (currentStart !== null) {
      if (currentEnd - currentStart >= 0.04) {
        intervals.push({ startSec: currentStart, endSec: currentEnd });
      }
      currentStart = null;
    }
  }
  if (currentStart !== null && currentEnd - currentStart >= 0.04) {
    intervals.push({ startSec: currentStart, endSec: currentEnd });
  }
  return intervals;
}

export async function analyzeAudioEvents(
  filePath: string,
  windowStartSec: number,
  windowDurationSec: number,
  config: MediaLensConfig,
  overrides: { silenceThresholdDb?: number; minSilenceSec?: number } = {},
  signal?: AbortSignal,
): Promise<AudioAnalysis> {
  const noiseThresholdDb = overrides.silenceThresholdDb ?? config.silenceThresholdDb;
  const minSilenceSec = overrides.minSilenceSec ?? config.minSilenceSec;

  const seekArgs: string[] = [];
  if (windowStartSec > 0) seekArgs.push("-ss", String(windowStartSec));
  if (windowDurationSec > 0) seekArgs.push("-t", String(windowDurationSec));

  const filterExpr = `silencedetect=noise=${noiseThresholdDb}dB:d=${minSilenceSec},volumedetect`;
  const detectPromise = execBinary(
    config.ffmpegPath,
    ["-hide_banner", "-nostats", ...seekArgs, "-i", filePath, "-vn", "-af", filterExpr, "-f", "null", "-"],
    { signal, timeoutMs: 30_000 },
  );

  // Decode mono 8kHz float32 PCM for high-precision RMS energy & peak per event (capped at 300s).
  const pcmSampleRate = 8000;
  const runPcm = windowDurationSec > 0 && windowDurationSec <= 300;
  const pcmPromise = runPcm
    ? execBinary(
        config.ffmpegPath,
        [
          "-hide_banner",
          "-v",
          "error",
          ...seekArgs,
          "-i",
          filePath,
          "-vn",
          "-ac",
          "1",
          "-ar",
          String(pcmSampleRate),
          "-f",
          "f32le",
          "pipe:1",
        ],
        { signal, timeoutMs: 30_000, maxStdoutBytes: 16 * 1024 * 1024 },
      )
    : Promise.resolve(null);

  const [detectRes, pcmRes] = await Promise.all([detectPromise, pcmPromise]);
  const { silences, meanVolumeDb, maxVolumeDb } = parseSilenceDetectOutput(detectRes.stderr, windowDurationSec);

  const rmsWindows =
    pcmRes && pcmRes.code === 0 && pcmRes.stdout.length >= 4
      ? computePcmRmsWindows(pcmRes.stdout, pcmSampleRate, windowStartSec, 50)
      : [];

  let rawIntervals: Array<{ startSec: number; endSec: number; kind: "audio_activity" | "audio_spike" }> = [];
  let method: AudioAnalysis["method"] = rmsWindows.length > 0 ? "silencedetect+rms" : "silencedetect";

  const isAllSilent = maxVolumeDb !== null && maxVolumeDb < noiseThresholdDb;

  if (!isAllSilent) {
    if (silences.length > 0) {
      const activeRelative = invertSilenceIntervals(silences, windowDurationSec, 0.02);
      rawIntervals = activeRelative.map((interval) => ({
        startSec: roundSec(windowStartSec + interval.startSec),
        endSec: roundSec(windowStartSec + interval.endSec),
        kind: interval.endSec - interval.startSec <= 2.5 ? "audio_spike" : "audio_activity",
      }));
    } else if (rmsWindows.length > 0) {
      // No silence gaps found: look for relative loudness spikes above background noise floor.
      const spikes = detectRelativeSpikesFromRms(rmsWindows, noiseThresholdDb);
      if (spikes.length > 0) {
        method = "rms";
        rawIntervals = spikes.map((s) => ({ ...s, kind: "audio_spike" }));
      } else if (maxVolumeDb === null || maxVolumeDb >= noiseThresholdDb) {
        rawIntervals = [
          {
            startSec: roundSec(windowStartSec),
            endSec: roundSec(windowStartSec + windowDurationSec),
            kind: "audio_activity",
          },
        ];
      }
    } else if (maxVolumeDb === null || maxVolumeDb >= noiseThresholdDb) {
      rawIntervals = [
        {
          startSec: roundSec(windowStartSec),
          endSec: roundSec(windowStartSec + windowDurationSec),
          kind: "audio_activity",
        },
      ];
    }
  }

  const events: AudioEvent[] = rawIntervals.map((interval) => {
    const stats = summarizeWindowStats(rmsWindows, interval.startSec, interval.endSec);
    const peakDb = stats.peakDb ?? maxVolumeDb;
    const rmsDb = stats.rmsDb ?? meanVolumeDb;
    const durationSec = roundSec(Math.max(0, interval.endSec - interval.startSec));
    const dbSummary =
      peakDb !== null && rmsDb !== null
        ? `${peakDb.toFixed(1)} dBFS peak, ${rmsDb.toFixed(1)} dBFS RMS`
        : peakDb !== null
          ? `${peakDb.toFixed(1)} dBFS peak`
          : "level unknown";
    const kindLabel = interval.kind === "audio_spike" ? "audio spike" : "audio activity";
    return {
      startSec: interval.startSec,
      endSec: interval.endSec,
      durationSec,
      peakDb,
      rmsDb,
      kind: interval.kind,
      label: `[${interval.startSec.toFixed(2)}s - ${interval.endSec.toFixed(2)}s] ${kindLabel} (${dbSummary})`,
    };
  });

  const energyProfile = downsampleEnergyProfile(rmsWindows, noiseThresholdDb, 30);

  return {
    meanVolumeDb,
    maxVolumeDb,
    noiseThresholdDb,
    minSilenceSec,
    events,
    energyProfile,
    method,
  };
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    "#" +
    clamp(r).toString(16).padStart(2, "0") +
    clamp(g).toString(16).padStart(2, "0") +
    clamp(b).toString(16).padStart(2, "0")
  );
}

function computeAverageRgbHex(rgb: Uint8Array): string {
  const pixels = Math.floor(rgb.length / 3);
  if (pixels === 0) return "#000000";
  let r = 0;
  let g = 0;
  let b = 0;
  // Sample stride keeps computation sub-millisecond even for large frames.
  const step = Math.max(1, Math.floor(pixels / 2048));
  let sampled = 0;
  for (let p = 0; p < pixels; p += step) {
    const idx = p * 3;
    r += rgb[idx];
    g += rgb[idx + 1];
    b += rgb[idx + 2];
    sampled++;
  }
  return rgbToHex(r / sampled, g / sampled, b / sampled);
}

function computeMeanRgbDifference(prev: Uint8Array, next: Uint8Array): number {
  const len = Math.min(prev.length, next.length);
  if (len === 0) return 0;
  let diffSum = 0;
  for (let i = 0; i < len; i++) {
    diffSum += Math.abs(next[i] - prev[i]);
  }
  return diffSum / (len * 255);
}

function parseShowinfoTimestamps(stderr: string): number[] {
  const times: number[] = [];
  for (const match of stderr.matchAll(/pts_time:\s*([-+]?\d+(?:\.\d+)?)/g)) {
    const t = Number(match[1]);
    if (Number.isFinite(t)) {
      times.push(t);
    }
  }
  return times;
}

function detectVisualChangesFromRawFrames(
  frames: Array<{ timestampSec: number; rgb: Uint8Array }>,
  threshold = 0.06,
  minSpacingSec = 0.25,
): VisualChangeEvent[] {
  const candidates: VisualChangeEvent[] = [];
  for (let i = 1; i < frames.length; i++) {
    const prev = frames[i - 1];
    const curr = frames[i];
    const score = computeMeanRgbDifference(prev.rgb, curr.rgb);
    if (score >= threshold) {
      const beforeHex = computeAverageRgbHex(prev.rgb);
      const afterHex = computeAverageRgbHex(curr.rgb);
      candidates.push({
        timestampSec: roundSec(curr.timestampSec),
        prevTimestampSec: roundSec(prev.timestampSec),
        score: Math.round(score * 1000) / 1000,
        beforeHex,
        afterHex,
        summary: `[${curr.timestampSec.toFixed(2)}s] visual change (delta ${(score * 100).toFixed(1)}%, ${beforeHex} -> ${afterHex})`,
      });
    }
  }

  // Merge adjacent multi-frame fades keeping the strongest peak within minSpacingSec.
  const collapsed: VisualChangeEvent[] = [];
  for (const item of candidates) {
    const prev = collapsed[collapsed.length - 1];
    if (prev && item.timestampSec - prev.timestampSec < minSpacingSec) {
      if (item.score > prev.score) {
        collapsed[collapsed.length - 1] = item;
      }
    } else {
      collapsed.push(item);
    }
  }
  return collapsed;
}

async function scanVisualChangesFineGrained(
  filePath: string,
  windowStartSec: number,
  windowDurationSec: number,
  config: MediaLensConfig,
  signal?: AbortSignal,
): Promise<VisualChangeEvent[]> {
  const scanW = 96;
  const scanH = 54;
  const scanFps = 10;
  const seekArgs: string[] = [];
  if (windowStartSec > 0) seekArgs.push("-ss", String(windowStartSec));
  if (windowDurationSec > 0) seekArgs.push("-t", String(windowDurationSec));

  const res = await execBinary(
    config.ffmpegPath,
    [
      "-hide_banner",
      ...seekArgs,
      "-i",
      filePath,
      "-an",
      "-vf",
      `fps=${scanFps},scale=${scanW}:${scanH},showinfo`,
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "pipe:1",
    ],
    { signal, timeoutMs: 25_000, maxStdoutBytes: 24 * 1024 * 1024 },
  );

  if (res.code !== 0 || res.stdout.length === 0) return [];
  const frameBytes = scanW * scanH * 3;
  const count = Math.floor(res.stdout.length / frameBytes);
  if (count < 2) return [];

  const ptsTimes = parseShowinfoTimestamps(res.stderr);
  const rawFrames: Array<{ timestampSec: number; rgb: Uint8Array }> = [];
  for (let i = 0; i < count; i++) {
    const pts = ptsTimes[i] ?? i / scanFps;
    rawFrames.push({
      timestampSec: roundSec(windowStartSec + pts),
      rgb: res.stdout.subarray(i * frameBytes, (i + 1) * frameBytes),
    });
  }
  return detectVisualChangesFromRawFrames(rawFrames, 0.06, 0.25);
}

function isAudioActiveAt(timestampSec: number, events: AudioEvent[], toleranceSec = 0.08): boolean {
  return events.some((ev) => timestampSec >= ev.startSec - toleranceSec && timestampSec <= ev.endSec + toleranceSec);
}

function hasVisualChangeNear(timestampSec: number, changes: VisualChangeEvent[], toleranceSec = 0.16): boolean {
  return changes.some((vc) => Math.abs(vc.timestampSec - timestampSec) <= toleranceSec);
}

async function fallbackExtractViaFfmpegTile(
  filePath: string,
  windowStartSec: number,
  windowDurationSec: number,
  effectiveFps: number,
  maxFrames: number,
  tileWidth: number,
  frameMode: FrameMode,
  audioEvents: AudioEvent[],
  config: MediaLensConfig,
  saveArtifactsDir: string | undefined,
  signal?: AbortSignal,
): Promise<{ frames: ExtractedFrame[]; contactSheet: ContactSheetArtifact | null }> {
  const workDir = await mkdtemp(join(tmpdir(), "pi-media-lens-fb-"));
  try {
    const seekArgs: string[] = [];
    if (windowStartSec > 0) seekArgs.push("-ss", String(windowStartSec));
    if (windowDurationSec > 0) seekArgs.push("-t", String(windowDurationSec));

    const outPattern = join(workDir, "frame_%03d.png");
    const res = await execBinary(
      config.ffmpegPath,
      [
        "-hide_banner",
        "-y",
        ...seekArgs,
        "-i",
        filePath,
        "-an",
        "-vf",
        `fps=${effectiveFps},scale=${tileWidth}:-2,showinfo`,
        "-frames:v",
        String(maxFrames),
        outPattern,
      ],
      { signal, timeoutMs: 30_000 },
    );

    if (res.code !== 0) {
      throw new Error(`ffmpeg frame extraction failed (exit ${res.code}): ${res.stderr.trim()}`);
    }

    const files = (await readdir(workDir))
      .filter((f) => f.endsWith(".png"))
      .sort();
    const ptsTimes = parseShowinfoTimestamps(res.stderr);

    const frames: ExtractedFrame[] = [];
    for (let i = 0; i < files.length; i++) {
      const buf = await readFile(join(workDir, files[i]));
      const ts = roundSec(windowStartSec + (ptsTimes[i] ?? i / effectiveFps));
      const width = buf.length >= 24 ? buf.readUInt32BE(16) : tileWidth;
      const height = buf.length >= 24 ? buf.readUInt32BE(20) : 180;
      let savedPath: string | undefined;
      if (saveArtifactsDir && (frameMode === "keyframes" || frameMode === "both")) {
        await mkdir(saveArtifactsDir, { recursive: true });
        savedPath = join(saveArtifactsDir, `frame_${String(i + 1).padStart(2, "0")}.png`);
        await writeFile(savedPath, buf);
      }
      frames.push({
        index: i + 1,
        timestampSec: ts,
        width,
        height,
        dominantHex: "#000000",
        audioActive: isAudioActiveAt(ts, audioEvents),
        ...(savedPath ? { filePath: savedPath } : {}),
        ...(frameMode === "keyframes" || frameMode === "both" ? { base64: buf.toString("base64") } : {}),
      });
    }

    let contactSheet: ContactSheetArtifact | null = null;
    if (frames.length > 0 && (frameMode === "contact_sheet" || frameMode === "both")) {
      const cols = frames.length === 1 ? 1 : frames.length <= 4 ? 2 : frames.length <= 9 ? 3 : 4;
      const rows = Math.ceil(frames.length / cols);
      const filters = await getFfmpegFilterSet(config.ffmpegPath, signal);
      const hasDrawtext = filters.has("drawtext");
      const sheetPath = join(workDir, "sheet.png");
      const vfParts = [
        `fps=${effectiveFps}`,
        `scale=${tileWidth}:-2`,
      ];
      if (hasDrawtext) {
        vfParts.push(
          "drawtext=text='%{pts\\:flt}s':x=8:y=8:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.75:boxborderw=4",
        );
      }
      vfParts.push(`tile=${cols}x${rows}:padding=8:margin=8:color=0x14161b`);

      const tileRes = await execBinary(
        config.ffmpegPath,
        [
          "-hide_banner",
          "-y",
          ...seekArgs,
          "-i",
          filePath,
          "-an",
          "-vf",
          vfParts.join(","),
          "-frames:v",
          "1",
          sheetPath,
        ],
        { signal, timeoutMs: 30_000 },
      );

      if (tileRes.code === 0 && existsSync(sheetPath)) {
        const sheetBuf = await readFile(sheetPath);
        const w = sheetBuf.length >= 24 ? sheetBuf.readUInt32BE(16) : tileWidth * cols;
        const h = sheetBuf.length >= 24 ? sheetBuf.readUInt32BE(20) : 180 * rows;
        let savedPath: string | undefined;
        if (saveArtifactsDir) {
          await mkdir(saveArtifactsDir, { recursive: true });
          savedPath = join(saveArtifactsDir, "contact_sheet.png");
          await writeFile(savedPath, sheetBuf);
        }
        contactSheet = {
          width: w,
          height: h,
          cols,
          rows,
          tileWidth,
          tileHeight: frames[0]?.height ?? 180,
          renderer: hasDrawtext ? "ffmpeg_drawtext_tile" : "ffmpeg_tile",
          ...(savedPath ? { filePath: savedPath } : {}),
          base64: sheetBuf.toString("base64"),
        };
      }
    }

    return { frames, contactSheet };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export function computeAudioVisualSync(
  audioEvents: AudioEvent[],
  visualChanges: VisualChangeEvent[],
): AudioVisualSyncSummary {
  const firstAudioOnsetSec = audioEvents.length > 0 ? audioEvents[0].startSec : null;
  const firstVisualChangeSec = visualChanges.length > 0 ? visualChanges[0].timestampSec : null;

  if (firstAudioOnsetSec === null || firstVisualChangeSec === null) {
    const missing =
      firstAudioOnsetSec === null && firstVisualChangeSec === null
        ? "neither audio onset nor visual change was detected"
        : firstAudioOnsetSec === null
          ? "no audio onset was detected"
          : "no major visual change was detected";
    return {
      firstAudioOnsetSec,
      firstVisualChangeSec,
      deltaSec: null,
      ordering: "insufficient_events",
      summary: `Audio-visual ordering unavailable (${missing}).`,
    };
  }

  const deltaSec = roundSec(firstAudioOnsetSec - firstVisualChangeSec);
  if (Math.abs(deltaSec) <= 0.05) {
    return {
      firstAudioOnsetSec,
      firstVisualChangeSec,
      deltaSec,
      ordering: "simultaneous",
      summary: `First audio onset (${firstAudioOnsetSec.toFixed(2)}s) and first visual change (${firstVisualChangeSec.toFixed(2)}s) occurred simultaneously (within 50ms).`,
    };
  }

  if (deltaSec < 0) {
    return {
      firstAudioOnsetSec,
      firstVisualChangeSec,
      deltaSec,
      ordering: "audio_before_visual",
      summary: `Audio onset (${firstAudioOnsetSec.toFixed(2)}s) occurred ${Math.abs(deltaSec).toFixed(2)}s BEFORE the first visual change (${firstVisualChangeSec.toFixed(2)}s).`,
    };
  }

  return {
    firstAudioOnsetSec,
    firstVisualChangeSec,
    deltaSec,
    ordering: "visual_before_audio",
    summary: `Audio onset (${firstAudioOnsetSec.toFixed(2)}s) occurred ${deltaSec.toFixed(2)}s AFTER the first visual change (${firstVisualChangeSec.toFixed(2)}s).`,
  };
}

function buildUnifiedTimeline(
  frames: ExtractedFrame[],
  audio: AudioAnalysis | null,
  visualChanges: VisualChangeEvent[],
  transcription: TranscriptionResult,
): TimelineEvent[] {
  const events: TimelineEvent[] = [];

  for (const frame of frames) {
    events.push({
      timestampSec: frame.timestampSec,
      type: "frame",
      summary: `Frame #${frame.index} (${frame.width}x${frame.height}, avg ${frame.dominantHex}${frame.audioActive ? ", audio active" : ""})`,
      details: {
        frameIndex: frame.index,
        dominantHex: frame.dominantHex,
        audioActive: frame.audioActive,
      },
    });
  }

  for (const vc of visualChanges) {
    events.push({
      timestampSec: vc.timestampSec,
      type: "visual_change",
      summary: vc.summary,
      details: {
        prevTimestampSec: vc.prevTimestampSec,
        score: vc.score,
        beforeHex: vc.beforeHex,
        afterHex: vc.afterHex,
      },
    });
  }

  if (audio) {
    for (const ev of audio.events) {
      events.push({
        timestampSec: ev.startSec,
        endSec: ev.endSec,
        type: "audio_onset",
        summary: `Audio onset: ${ev.label}`,
        details: {
          durationSec: ev.durationSec,
          peakDb: ev.peakDb,
          rmsDb: ev.rmsDb,
          kind: ev.kind,
        },
      });
      events.push({
        timestampSec: ev.endSec,
        type: "audio_offset",
        summary: `Audio offset (${ev.durationSec.toFixed(2)}s event ended)`,
      });
    }
  }

  if (transcription.status === "ok" && transcription.segments) {
    for (const seg of transcription.segments) {
      events.push({
        timestampSec: seg.startSec,
        endSec: seg.endSec,
        type: "transcript",
        summary: `Transcript: "${seg.text}"`,
      });
    }
  }

  const typePriority: Record<TimelineEvent["type"], number> = {
    audio_onset: 0,
    visual_change: 1,
    frame: 2,
    audio_offset: 3,
    transcript: 4,
  };

  events.sort((a, b) => {
    if (Math.abs(a.timestampSec - b.timestampSec) > 0.001) {
      return a.timestampSec - b.timestampSec;
    }
    return typePriority[a.type] - typePriority[b.type];
  });

  return events;
}

async function extractMonoWav16k(
  filePath: string,
  windowStartSec: number,
  windowDurationSec: number,
  outWavPath: string,
  config: MediaLensConfig,
  signal?: AbortSignal,
): Promise<void> {
  const seekArgs: string[] = [];
  if (windowStartSec > 0) seekArgs.push("-ss", String(windowStartSec));
  if (windowDurationSec > 0) seekArgs.push("-t", String(windowDurationSec));

  const res = await execBinary(
    config.ffmpegPath,
    [
      "-hide_banner",
      "-v",
      "error",
      "-y",
      ...seekArgs,
      "-i",
      filePath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "pcm_s16le",
      outWavPath,
    ],
    { signal, timeoutMs: 30_000 },
  );
  if (res.code !== 0) {
    throw new Error(`ffmpeg WAV extraction failed (exit ${res.code}): ${res.stderr.trim()}`);
  }
}

function parseSrtOrTextTranscript(raw: string, windowStartSec: number): { text: string; segments: TranscriptSegment[] } {
  const segments: TranscriptSegment[] = [];
  const blocks = raw.trim().split(/\r?\n\r?\n+/);
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const tsLineIdx = lines.findIndex((l) => l.includes("-->"));
    if (tsLineIdx === -1) continue;
    const match = lines[tsLineIdx].match(
      /(\d{2}:\d{2}:\d{2}[.,]\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2}[.,]\d{3})/,
    );
    if (!match) continue;
    const startSec = parseTimestampTag(match[1].replace(",", ".")) ?? 0;
    const endSec = parseTimestampTag(match[2].replace(",", ".")) ?? startSec;
    const text = lines.slice(tsLineIdx + 1).join(" ").trim();
    if (text) {
      segments.push({
        startSec: roundSec(windowStartSec + startSec),
        endSec: roundSec(windowStartSec + endSec),
        text,
      });
    }
  }

  if (segments.length > 0) {
    return { text: segments.map((s) => s.text).join(" "), segments };
  }
  return { text: raw.trim(), segments: [] };
}

export async function transcribeMediaWindow(
  filePath: string,
  windowStartSec: number,
  windowDurationSec: number,
  config: MediaLensConfig,
  signal?: AbortSignal,
): Promise<TranscriptionResult> {
  if (config.transcriptionProvider === "none") {
    return {
      status: "skipped",
      provider: null,
      text: null,
      message: "skipped (transcriptionProvider is set to none)",
    };
  }

  const providerPref = config.transcriptionProvider;
  const whisperModelPath = config.whisperModelPath ?? process.env.WHISPER_MODEL_PATH ?? null;

  const tryOrder =
    providerPref === "auto"
      ? (["whisper-cli", "whisper", "mlx_whisper"] as const)
      : ([providerPref] as const);

  let selectedProvider: "whisper-cli" | "whisper" | "mlx_whisper" | "openai" | null = null;
  let selectedBinary: string | null = null;

  for (const candidate of tryOrder) {
    if (candidate === "openai") {
      if (process.env[config.transcriptionApiKeyEnv]?.trim()) {
        selectedProvider = "openai";
        break;
      }
      continue;
    }

    const binPath = await resolveBinaryPath(candidate, signal);
    if (!binPath) continue;
    if (candidate === "whisper-cli" && (!whisperModelPath || !existsSync(whisperModelPath))) {
      continue;
    }
    selectedProvider = candidate;
    selectedBinary = binPath;
    break;
  }

  if (!selectedProvider && providerPref === "auto" && config.transcriptionApiUrl && process.env[config.transcriptionApiKeyEnv]?.trim()) {
    selectedProvider = "openai";
  }

  if (!selectedProvider) {
    return {
      status: "unavailable",
      provider: null,
      text: null,
      message: TRANSCRIPTION_UNAVAILABLE_MESSAGE,
    };
  }

  const workDir = await mkdtemp(join(tmpdir(), "pi-media-lens-stt-"));
  const wavPath = join(workDir, "audio.wav");
  try {
    await extractMonoWav16k(filePath, windowStartSec, windowDurationSec, wavPath, config, signal);

    if (selectedProvider === "whisper-cli" && selectedBinary && whisperModelPath) {
      const outBase = join(workDir, "out");
      const res = await execBinary(
        selectedBinary,
        ["-m", whisperModelPath, "-f", wavPath, "-osrt", "-of", outBase, "-np"],
        { signal, timeoutMs: 120_000 },
      );
      if (res.code !== 0) {
        return {
          status: "error",
          provider: "whisper-cli",
          text: null,
          message: `whisper-cli failed (exit ${res.code}): ${res.stderr.trim() || "unknown error"}`,
        };
      }
      const srtPath = `${outBase}.srt`;
      const raw = existsSync(srtPath) ? await readFile(srtPath, "utf8") : res.stdout.toString("utf8");
      const parsed = parseSrtOrTextTranscript(raw, windowStartSec);
      return {
        status: "ok",
        provider: "whisper-cli",
        text: parsed.text,
        segments: parsed.segments,
        message: parsed.text ? "transcribed via whisper-cli" : "no speech detected (whisper-cli)",
      };
    }

    if ((selectedProvider === "whisper" || selectedProvider === "mlx_whisper") && selectedBinary) {
      const args =
        selectedProvider === "whisper"
          ? [wavPath, "--output_format", "srt", "--output_dir", workDir]
          : [wavPath, "--output-format", "srt", "--output-dir", workDir];
      const res = await execBinary(selectedBinary, args, { signal, timeoutMs: 120_000 });
      if (res.code !== 0) {
        return {
          status: "error",
          provider: selectedProvider,
          text: null,
          message: `${selectedProvider} failed (exit ${res.code}): ${res.stderr.trim() || "unknown error"}`,
        };
      }
      const srtPath = join(workDir, "audio.srt");
      const raw = existsSync(srtPath) ? await readFile(srtPath, "utf8") : res.stdout.toString("utf8");
      const parsed = parseSrtOrTextTranscript(raw, windowStartSec);
      return {
        status: "ok",
        provider: selectedProvider,
        text: parsed.text,
        segments: parsed.segments,
        message: parsed.text ? `transcribed via ${selectedProvider}` : `no speech detected (${selectedProvider})`,
      };
    }

    if (selectedProvider === "openai") {
      const apiKey = process.env[config.transcriptionApiKeyEnv]?.trim();
      const apiUrl = config.transcriptionApiUrl ?? "https://api.openai.com/v1/audio/transcriptions";
      if (!apiKey) {
        return {
          status: "unavailable",
          provider: null,
          text: null,
          message: TRANSCRIPTION_UNAVAILABLE_MESSAGE,
        };
      }
      const wavBytes = await readFile(wavPath);
      const form = new FormData();
      form.append("file", new Blob([wavBytes], { type: "audio/wav" }), "audio.wav");
      form.append("model", config.transcriptionModel);
      form.append("response_format", "verbose_json");

      const response = await fetch(apiUrl, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal,
      });
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        return {
          status: "error",
          provider: "openai",
          text: null,
          message: `transcription API error (${response.status}): ${body.slice(0, 200)}`,
        };
      }
      const json = (await response.json()) as {
        text?: string;
        segments?: Array<{ start?: number; end?: number; text?: string }>;
      };
      const segments: TranscriptSegment[] = Array.isArray(json.segments)
        ? json.segments
            .filter((s) => typeof s.text === "string" && s.text.trim().length > 0)
            .map((s) => ({
              startSec: roundSec(windowStartSec + Number(s.start ?? 0)),
              endSec: roundSec(windowStartSec + Number(s.end ?? s.start ?? 0)),
              text: String(s.text).trim(),
            }))
        : [];
      const text = typeof json.text === "string" ? json.text.trim() : segments.map((s) => s.text).join(" ");
      return {
        status: "ok",
        provider: "openai",
        text,
        segments,
        message: text ? "transcribed via openai-compatible API" : "no speech detected (openai-compatible API)",
      };
    }

    return {
      status: "unavailable",
      provider: null,
      text: null,
      message: TRANSCRIPTION_UNAVAILABLE_MESSAGE,
    };
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function inspectMedia(
  options: InspectMediaOptions,
  config: MediaLensConfig = DEFAULT_CONFIG,
): Promise<InspectMediaResult> {
  const cwd = options.cwd ?? process.cwd();
  const warnings: string[] = [];
  const metadata = await probeMedia(options.path, config, cwd, options.signal);

  const rawStart = typeof options.startSec === "number" && Number.isFinite(options.startSec) ? Math.max(0, options.startSec) : 0;
  const startSec = metadata.durationSec > 0 ? Math.min(rawStart, metadata.durationSec) : rawStart;
  const rawEnd =
    typeof options.endSec === "number" && Number.isFinite(options.endSec)
      ? options.endSec
      : metadata.durationSec;
  const endSec = Math.max(startSec, metadata.durationSec > 0 ? Math.min(rawEnd, metadata.durationSec) : rawEnd);
  const windowDurationSec = roundSec(Math.max(0, endSec - startSec));

  const maxFrames = Math.max(
    1,
    Math.min(24, Math.round(options.maxFrames ?? config.defaultMaxFrames)),
  );
  const requestedFps =
    typeof options.fps === "number" && Number.isFinite(options.fps) && options.fps > 0
      ? options.fps
      : config.defaultFps;
  const frameMode: FrameMode = options.frameMode ?? config.defaultFrameMode;
  const detectAudio = options.detectAudioEvents ?? config.detectAudioEvents;

  let effectiveFps: number | null = null;
  if (metadata.hasVideo) {
    const safeDur = Math.max(0.25, windowDurationSec || 1);
    if (requestedFps !== null) {
      const estimatedFrames = Math.ceil(safeDur * requestedFps);
      if (estimatedFrames > maxFrames) {
        effectiveFps = roundSec(maxFrames / safeDur);
        warnings.push(
          `Requested fps=${requestedFps} over ${safeDur.toFixed(2)}s exceeds maxFrames=${maxFrames}; clamped to effectiveFps=${effectiveFps}.`,
        );
      } else {
        effectiveFps = roundSec(requestedFps);
      }
    } else {
      const targetFrames =
        safeDur <= 4 ? Math.min(maxFrames, Math.max(2, Math.round(safeDur * 2))) : maxFrames;
      effectiveFps = roundSec(targetFrames / safeDur);
    }
  }

  // 1) Audio event detection
  let audio: AudioAnalysis | null = null;
  if (metadata.hasAudio && detectAudio) {
    audio = await analyzeAudioEvents(
      metadata.path,
      startSec,
      windowDurationSec,
      config,
      {
        silenceThresholdDb: options.silenceThresholdDb,
        minSilenceSec: options.minSilenceSec,
      },
      options.signal,
    );
  }

  // 2) Visual keyframes, contact sheet, and visual change detection
  let frames: ExtractedFrame[] = [];
  let contactSheet: ContactSheetArtifact | null = null;
  let visualChanges: VisualChangeEvent[] = [];

  if (metadata.hasVideo && metadata.video && effectiveFps !== null) {
    const srcW = metadata.video.width;
    const srcH = metadata.video.height;
    const targetTileWidth = Math.max(
      120,
      Math.min(srcW, Math.round((options.tileWidth ?? config.defaultTileWidth) / 2) * 2),
    );
    const targetTileHeight = Math.max(
      2,
      Math.round(((srcH / Math.max(1, srcW)) * targetTileWidth) / 2) * 2,
    );

    const seekArgs: string[] = [];
    if (startSec > 0) seekArgs.push("-ss", String(startSec));
    if (windowDurationSec > 0) seekArgs.push("-t", String(windowDurationSec));

    const fineScanPromise =
      windowDurationSec > 0 && windowDurationSec <= 30
        ? scanVisualChangesFineGrained(metadata.path, startSec, windowDurationSec, config, options.signal)
        : Promise.resolve<VisualChangeEvent[]>([]);

    const extractPromise = execBinary(
      config.ffmpegPath,
      [
        "-hide_banner",
        ...seekArgs,
        "-i",
        metadata.path,
        "-an",
        "-vf",
        `fps=${effectiveFps},scale=${targetTileWidth}:${targetTileHeight},showinfo`,
        "-frames:v",
        String(maxFrames),
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "pipe:1",
      ],
      { signal: options.signal, timeoutMs: 30_000, maxStdoutBytes: 48 * 1024 * 1024 },
    );

    const [fineChanges, rawRes] = await Promise.all([fineScanPromise, extractPromise]);
    visualChanges = fineChanges;

    const frameBytes = targetTileWidth * targetTileHeight * 3;
    const rawCount = rawRes.code === 0 ? Math.floor(rawRes.stdout.length / frameBytes) : 0;

    if (rawCount > 0) {
      const ptsTimes = parseShowinfoTimestamps(rawRes.stderr);
      const rawFrames: Array<{ timestampSec: number; rgb: Uint8Array }> = [];
      for (let i = 0; i < rawCount; i++) {
        const pts = ptsTimes[i] ?? i / effectiveFps;
        rawFrames.push({
          timestampSec: roundSec(startSec + pts),
          rgb: rawRes.stdout.subarray(i * frameBytes, (i + 1) * frameBytes),
        });
      }

      if (visualChanges.length === 0 && rawFrames.length >= 2) {
        visualChanges = detectVisualChangesFromRawFrames(rawFrames, 0.06, 0.25);
      }

      const audioEvents = audio?.events ?? [];
      if (options.saveArtifactsDir) {
        await mkdir(options.saveArtifactsDir, { recursive: true });
      }

      const sheetInputs = [];
      for (let i = 0; i < rawFrames.length; i++) {
        const rf = rawFrames[i];
        const dominantHex = computeAverageRgbHex(rf.rgb);
        const audioActive = isAudioActiveAt(rf.timestampSec, audioEvents);
        const hasVisualChange = hasVisualChangeNear(rf.timestampSec, visualChanges);

        sheetInputs.push({
          index: i + 1,
          timestampSec: rf.timestampSec,
          rgb: rf.rgb,
          audioActive,
          hasVisualChange,
        });

        let base64: string | undefined;
        let filePath: string | undefined;
        if (frameMode === "keyframes" || frameMode === "both") {
          const pngBuf = encodeRgbPng(rf.rgb, targetTileWidth, targetTileHeight);
          base64 = pngBuf.toString("base64");
          if (options.saveArtifactsDir) {
            filePath = join(options.saveArtifactsDir, `frame_${String(i + 1).padStart(2, "0")}.png`);
            await writeFile(filePath, pngBuf);
          }
        }

        frames.push({
          index: i + 1,
          timestampSec: rf.timestampSec,
          width: targetTileWidth,
          height: targetTileHeight,
          dominantHex,
          audioActive,
          ...(filePath ? { filePath } : {}),
          ...(base64 ? { base64 } : {}),
        });
      }

      if (frameMode === "contact_sheet" || frameMode === "both") {
        const built = buildContactSheetPng({
          frames: sheetInputs,
          tileWidth: targetTileWidth,
          tileHeight: targetTileHeight,
          windowStartSec: startSec,
          windowEndSec: endSec > startSec ? endSec : startSec + 1,
          audioEvents,
          visualChanges,
        });
        let filePath: string | undefined;
        if (options.saveArtifactsDir) {
          filePath = join(options.saveArtifactsDir, "contact_sheet.png");
          await writeFile(filePath, built.png);
        }
        contactSheet = {
          width: built.width,
          height: built.height,
          cols: built.cols,
          rows: built.rows,
          tileWidth: targetTileWidth,
          tileHeight: targetTileHeight,
          renderer: "bitmap_contact_sheet",
          ...(filePath ? { filePath } : {}),
          base64: built.png.toString("base64"),
        };
      }
    } else {
      warnings.push("Raw RGB frame decode yielded 0 frames; fell back to ffmpeg PNG/tile extraction.");
      const fb = await fallbackExtractViaFfmpegTile(
        metadata.path,
        startSec,
        windowDurationSec,
        effectiveFps,
        maxFrames,
        targetTileWidth,
        frameMode,
        audio?.events ?? [],
        config,
        options.saveArtifactsDir,
        options.signal,
      );
      frames = fb.frames;
      contactSheet = fb.contactSheet;
    }
  }

  // 3) Audio-visual sync summary
  const audioVisualSync =
    metadata.hasVideo && metadata.hasAudio && audio
      ? computeAudioVisualSync(audio.events, visualChanges)
      : null;

  // 4) Optional pluggable transcription
  const shouldTranscribe =
    options.transcribe === true ||
    (options.transcribe === undefined && !metadata.hasVideo && metadata.hasAudio && config.autoTranscribeAudio);

  let transcription: TranscriptionResult;
  if (!metadata.hasAudio) {
    transcription = {
      status: "skipped",
      provider: null,
      text: null,
      message: "skipped (no audio stream)",
    };
  } else if (!shouldTranscribe) {
    transcription = {
      status: "skipped",
      provider: null,
      text: null,
      message: "skipped (pass transcribe: true to attempt speech-to-text)",
    };
  } else {
    transcription = await transcribeMediaWindow(
      metadata.path,
      startSec,
      windowDurationSec,
      config,
      options.signal,
    );
  }

  // 5) Unified chronological timeline
  const timeline = buildUnifiedTimeline(frames, audio, visualChanges, transcription);

  return {
    metadata,
    window: {
      startSec,
      endSec,
      durationSec: windowDurationSec,
      requestedFps,
      effectiveFps,
      maxFrames,
    },
    frames,
    contactSheet,
    visualChanges,
    audio,
    audioVisualSync,
    timeline,
    transcription,
    warnings,
  };
}

export function createSessionArtifactDir(baseDir?: string): string {
  const root = baseDir ?? join(tmpdir(), "pi-media-lens");
  const slug = randomBytes(4).toString("hex");
  return join(root, `run-${Date.now()}-${slug}`);
}
