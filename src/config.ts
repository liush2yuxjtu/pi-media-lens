import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { FrameMode, MediaLensConfig, TranscriptionProviderSetting } from "./types.ts";

export const DEFAULT_CONFIG: MediaLensConfig = {
  defaultMaxFrames: 8,
  defaultFps: null,
  defaultFrameMode: "contact_sheet",
  defaultTileWidth: 320,
  detectAudioEvents: true,
  silenceThresholdDb: -35,
  minSilenceSec: 0.1,
  autoHookAtMentions: true,
  autoTranscribeAudio: true,
  transcriptionProvider: "auto",
  whisperModelPath: null,
  transcriptionApiUrl: null,
  transcriptionApiKeyEnv: "OPENAI_API_KEY",
  transcriptionModel: "whisper-1",
  ffmpegPath: "ffmpeg",
  ffprobePath: "ffprobe",
};

const VALID_FRAME_MODES = new Set<FrameMode>(["contact_sheet", "keyframes", "both"]);
const VALID_TRANSCRIPTION_PROVIDERS = new Set<TranscriptionProviderSetting>([
  "auto",
  "whisper-cli",
  "whisper",
  "mlx_whisper",
  "openai",
  "none",
]);

export function getGlobalConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  const agentDir = env.PI_CODING_AGENT_DIR?.trim() || join(homedir(), ".pi", "agent");
  return join(agentDir, "media-lens.json");
}

export function getProjectConfigPath(cwd: string, configDirName = ".pi"): string {
  return join(cwd, configDirName, "media-lens.json");
}

function readJsonObject(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
      return raw as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

export function normalizeConfigPatch(patch: Record<string, unknown>): Partial<MediaLensConfig> {
  const out: Partial<MediaLensConfig> = {};

  if (typeof patch.defaultMaxFrames === "number" && Number.isFinite(patch.defaultMaxFrames)) {
    out.defaultMaxFrames = Math.max(1, Math.min(24, Math.round(patch.defaultMaxFrames)));
  }
  if (patch.defaultFps === null) {
    out.defaultFps = null;
  } else if (typeof patch.defaultFps === "number" && Number.isFinite(patch.defaultFps) && patch.defaultFps > 0) {
    out.defaultFps = Math.min(30, patch.defaultFps);
  }
  if (typeof patch.defaultFrameMode === "string" && VALID_FRAME_MODES.has(patch.defaultFrameMode as FrameMode)) {
    out.defaultFrameMode = patch.defaultFrameMode as FrameMode;
  }
  if (typeof patch.defaultTileWidth === "number" && Number.isFinite(patch.defaultTileWidth)) {
    const rounded = Math.max(120, Math.min(960, Math.round(patch.defaultTileWidth / 2) * 2));
    out.defaultTileWidth = rounded;
  }
  if (typeof patch.detectAudioEvents === "boolean") {
    out.detectAudioEvents = patch.detectAudioEvents;
  }
  if (typeof patch.silenceThresholdDb === "number" && Number.isFinite(patch.silenceThresholdDb)) {
    out.silenceThresholdDb = Math.max(-90, Math.min(-5, patch.silenceThresholdDb));
  }
  if (typeof patch.minSilenceSec === "number" && Number.isFinite(patch.minSilenceSec) && patch.minSilenceSec >= 0.02) {
    out.minSilenceSec = Math.min(10, patch.minSilenceSec);
  }
  if (typeof patch.autoHookAtMentions === "boolean") {
    out.autoHookAtMentions = patch.autoHookAtMentions;
  }
  if (typeof patch.autoTranscribeAudio === "boolean") {
    out.autoTranscribeAudio = patch.autoTranscribeAudio;
  }
  if (
    typeof patch.transcriptionProvider === "string" &&
    VALID_TRANSCRIPTION_PROVIDERS.has(patch.transcriptionProvider as TranscriptionProviderSetting)
  ) {
    out.transcriptionProvider = patch.transcriptionProvider as TranscriptionProviderSetting;
  }
  if (patch.whisperModelPath === null || typeof patch.whisperModelPath === "string") {
    out.whisperModelPath = patch.whisperModelPath === "" ? null : patch.whisperModelPath;
  }
  if (patch.transcriptionApiUrl === null || typeof patch.transcriptionApiUrl === "string") {
    out.transcriptionApiUrl = patch.transcriptionApiUrl === "" ? null : patch.transcriptionApiUrl;
  }
  if (typeof patch.transcriptionApiKeyEnv === "string" && patch.transcriptionApiKeyEnv.trim()) {
    out.transcriptionApiKeyEnv = patch.transcriptionApiKeyEnv.trim();
  }
  if (typeof patch.transcriptionModel === "string" && patch.transcriptionModel.trim()) {
    out.transcriptionModel = patch.transcriptionModel.trim();
  }
  if (typeof patch.ffmpegPath === "string" && patch.ffmpegPath.trim()) {
    out.ffmpegPath = patch.ffmpegPath.trim();
  }
  if (typeof patch.ffprobePath === "string" && patch.ffprobePath.trim()) {
    out.ffprobePath = patch.ffprobePath.trim();
  }

  return out;
}

export function loadConfig(options?: {
  cwd?: string;
  configDirName?: string;
  isProjectTrusted?: boolean;
  env?: NodeJS.ProcessEnv;
}): { config: MediaLensConfig; globalConfigPath: string; projectConfigPath: string | null } {
  const globalConfigPath = getGlobalConfigPath(options?.env);
  const globalRaw = readJsonObject(globalConfigPath);
  let config: MediaLensConfig = {
    ...DEFAULT_CONFIG,
    ...(globalRaw ? normalizeConfigPatch(globalRaw) : {}),
  };

  let projectConfigPath: string | null = null;
  if (options?.cwd && options.isProjectTrusted) {
    const candidate = getProjectConfigPath(options.cwd, options.configDirName);
    const projectRaw = readJsonObject(candidate);
    if (projectRaw) {
      projectConfigPath = candidate;
      config = {
        ...config,
        ...normalizeConfigPatch(projectRaw),
      };
    }
  }

  return { config, globalConfigPath, projectConfigPath };
}

export function saveGlobalConfig(config: MediaLensConfig, env: NodeJS.ProcessEnv = process.env): string {
  const configPath = getGlobalConfigPath(env);
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  return configPath;
}

export function parseConfigSetValue(
  key: keyof MediaLensConfig,
  rawValue: string,
): { ok: true; patch: Partial<MediaLensConfig> } | { ok: false; error: string } {
  const trimmed = rawValue.trim();

  switch (key) {
    case "defaultMaxFrames":
    case "defaultTileWidth":
    case "silenceThresholdDb":
    case "minSilenceSec": {
      const n = Number(trimmed);
      if (!Number.isFinite(n)) {
        return { ok: false, error: `${key} requires a finite number (got "${rawValue}").` };
      }
      return { ok: true, patch: normalizeConfigPatch({ [key]: n }) };
    }
    case "defaultFps": {
      if (trimmed === "null" || trimmed === "auto" || trimmed === "none") {
        return { ok: true, patch: { defaultFps: null } };
      }
      const n = Number(trimmed);
      if (!Number.isFinite(n) || n <= 0) {
        return { ok: false, error: `defaultFps must be a positive number or "auto" (got "${rawValue}").` };
      }
      return { ok: true, patch: normalizeConfigPatch({ defaultFps: n }) };
    }
    case "detectAudioEvents":
    case "autoHookAtMentions":
    case "autoTranscribeAudio": {
      if (trimmed === "true" || trimmed === "1" || trimmed === "on") {
        return { ok: true, patch: { [key]: true } };
      }
      if (trimmed === "false" || trimmed === "0" || trimmed === "off") {
        return { ok: true, patch: { [key]: false } };
      }
      return { ok: false, error: `${key} requires true/false (got "${rawValue}").` };
    }
    case "defaultFrameMode": {
      if (!VALID_FRAME_MODES.has(trimmed as FrameMode)) {
        return { ok: false, error: `defaultFrameMode must be one of: contact_sheet, keyframes, both.` };
      }
      return { ok: true, patch: { defaultFrameMode: trimmed as FrameMode } };
    }
    case "transcriptionProvider": {
      if (!VALID_TRANSCRIPTION_PROVIDERS.has(trimmed as TranscriptionProviderSetting)) {
        return {
          ok: false,
          error: `transcriptionProvider must be one of: auto, whisper-cli, whisper, mlx_whisper, openai, none.`,
        };
      }
      return { ok: true, patch: { transcriptionProvider: trimmed as TranscriptionProviderSetting } };
    }
    case "whisperModelPath":
    case "transcriptionApiUrl": {
      const value = trimmed === "null" || trimmed === "none" ? null : trimmed;
      return { ok: true, patch: { [key]: value } };
    }
    case "transcriptionApiKeyEnv":
    case "transcriptionModel":
    case "ffmpegPath":
    case "ffprobePath": {
      if (!trimmed) {
        return { ok: false, error: `${key} cannot be empty.` };
      }
      return { ok: true, patch: { [key]: trimmed } };
    }
  }
}

export const CONFIG_KEYS = Object.keys(DEFAULT_CONFIG) as Array<keyof MediaLensConfig>;
