import { rm } from "node:fs/promises";
import {
  CONFIG_KEYS,
  DEFAULT_CONFIG,
  loadConfig,
  parseConfigSetValue,
  saveGlobalConfig,
} from "./config.ts";
import {
  buildStructuredSummaryPayload,
  formatConfigReport,
  formatDoctorReport,
  formatInspectionReport,
  formatPromptHookContext,
} from "./format.ts";
import { createSessionArtifactDir, inspectMedia, runDoctor } from "./media.ts";
import { extractExistingMediaMentions } from "./prompt-hook.ts";
import type { FrameMode, InspectMediaResult, MediaLensConfig } from "./types.ts";

export interface MediaImageBlock {
  type: "image";
  mimeType: "image/png";
  data: string;
}

export interface MediaTextBlock {
  type: "text";
  text: string;
}

export type MediaContentBlock = MediaTextBlock | MediaImageBlock;

export interface InspectMediaToolParams {
  path: string;
  fps?: number;
  maxFrames?: number;
  startSec?: number;
  endSec?: number;
  detectAudioEvents?: boolean;
  transcribe?: boolean;
  frameMode?: FrameMode;
  silenceThresholdDb?: number;
}

export function collectResultImages(result: InspectMediaResult): MediaImageBlock[] {
  const images: MediaImageBlock[] = [];
  if (result.contactSheet?.base64) {
    images.push({
      type: "image",
      mimeType: "image/png",
      data: result.contactSheet.base64,
    });
  }
  for (const frame of result.frames) {
    if (frame.base64) {
      images.push({
        type: "image",
        mimeType: "image/png",
        data: frame.base64,
      });
    }
  }
  return images;
}

export class MediaLensController {
  private config: MediaLensConfig;
  private globalConfigPath: string;
  private projectConfigPath: string | null;
  private readonly sessionArtifactDirs = new Set<string>();
  private readonly configDirName: string;

  constructor(options?: { cwd?: string; configDirName?: string; isProjectTrusted?: boolean; env?: NodeJS.ProcessEnv }) {
    this.configDirName = options?.configDirName ?? ".pi";
    const loaded = loadConfig({
      cwd: options?.cwd,
      configDirName: this.configDirName,
      isProjectTrusted: options?.isProjectTrusted,
      env: options?.env,
    });
    this.config = loaded.config;
    this.globalConfigPath = loaded.globalConfigPath;
    this.projectConfigPath = loaded.projectConfigPath;
  }

  refreshConfig(options: { cwd: string; isProjectTrusted: boolean }): void {
    const loaded = loadConfig({
      cwd: options.cwd,
      configDirName: this.configDirName,
      isProjectTrusted: options.isProjectTrusted,
    });
    this.config = loaded.config;
    this.globalConfigPath = loaded.globalConfigPath;
    this.projectConfigPath = loaded.projectConfigPath;
  }

  getConfig(): MediaLensConfig {
    return { ...this.config };
  }

  async cleanupArtifacts(): Promise<void> {
    const dirs = [...this.sessionArtifactDirs];
    this.sessionArtifactDirs.clear();
    await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})));
  }

  async executeInspectTool(
    params: InspectMediaToolParams,
    cwd: string,
    signal?: AbortSignal,
    onProgress?: (message: string) => void,
  ): Promise<{ content: MediaContentBlock[]; details: Record<string, unknown>; result: InspectMediaResult }> {
    onProgress?.(`Probing and analyzing ${params.path} via ffprobe/ffmpeg...`);
    const result = await inspectMedia(
      {
        path: params.path,
        cwd,
        fps: params.fps,
        maxFrames: params.maxFrames,
        startSec: params.startSec,
        endSec: params.endSec,
        detectAudioEvents: params.detectAudioEvents,
        silenceThresholdDb: params.silenceThresholdDb,
        transcribe: params.transcribe,
        frameMode: params.frameMode,
        signal,
      },
      this.config,
    );

    const text = formatInspectionReport(result, { includeJson: true });
    const images = collectResultImages(result);
    const details = buildStructuredSummaryPayload(result);

    return {
      content: [{ type: "text", text }, ...images],
      details,
      result,
    };
  }

  async handlePromptInput(
    text: string,
    existingImages: MediaImageBlock[] | undefined,
    cwd: string,
    signal?: AbortSignal,
  ): Promise<
    | { action: "continue" }
    | { action: "transform"; text: string; images?: MediaImageBlock[]; inspectedFiles: string[]; warnings: string[] }
  > {
    if (!this.config.autoHookAtMentions) {
      return { action: "continue" };
    }

    const mentions = extractExistingMediaMentions(text, cwd, 3);
    if (mentions.length === 0) {
      return { action: "continue" };
    }

    const attachedImages: MediaImageBlock[] = [...(existingImages ?? [])];
    const contextBlocks: string[] = [];
    const inspectedFiles: string[] = [];
    const warnings: string[] = [];

    for (const mention of mentions) {
      const artifactDir = createSessionArtifactDir();
      this.sessionArtifactDirs.add(artifactDir);
      try {
        const result = await inspectMedia(
          {
            path: mention.resolvedPath,
            cwd,
            frameMode: "contact_sheet",
            saveArtifactsDir: artifactDir,
            signal,
          },
          this.config,
        );
        inspectedFiles.push(mention.resolvedPath);
        contextBlocks.push(formatPromptHookContext(result));
        attachedImages.push(...collectResultImages(result));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        warnings.push(`pi-media-lens skipped ${mention.rawPath}: ${msg}`);
      }
    }

    if (contextBlocks.length === 0) {
      return { action: "continue" };
    }

    const transformedText = `${text}\n\n${contextBlocks.join("\n\n")}`;
    return {
      action: "transform",
      text: transformedText,
      ...(attachedImages.length > 0 ? { images: attachedImages } : {}),
      inspectedFiles,
      warnings,
    };
  }

  async handleCommand(
    rawArgs: string,
    cwd: string,
    signal?: AbortSignal,
  ): Promise<{ level: "info" | "warning" | "error"; message: string; details?: Record<string, unknown> }> {
    const trimmed = rawArgs.trim();
    const parts = splitCommandArgs(trimmed);
    const sub = (parts[0] ?? "help").toLowerCase();

    if (sub === "help" || sub === "--help" || sub === "-h") {
      return {
        level: "info",
        message: [
          "pi-media-lens commands:",
          "  /media-lens doctor                        Check ffmpeg, ffprobe, filters, and optional transcribers",
          "  /media-lens inspect <file>                Inspect local video/audio file and save contact sheet PNG",
          "  /media-lens config                        Show current configuration",
          "  /media-lens config set <key> <value>      Update and save a global config key",
          "  /media-lens config reset                  Reset global configuration to defaults",
        ].join("\n"),
      };
    }

    if (sub === "doctor") {
      const report = await runDoctor(this.config, signal);
      return {
        level: report.ready ? "info" : "warning",
        message: formatDoctorReport(report),
        details: report as unknown as Record<string, unknown>,
      };
    }

    if (sub === "inspect") {
      const target = parts.slice(1).join(" ").trim();
      if (!target) {
        return { level: "error", message: "Usage: /media-lens inspect <path-to-video-or-audio>" };
      }
      const artifactDir = createSessionArtifactDir();
      this.sessionArtifactDirs.add(artifactDir);
      try {
        const result = await inspectMedia(
          {
            path: target,
            cwd,
            saveArtifactsDir: artifactDir,
            signal,
          },
          this.config,
        );
        return {
          level: "info",
          message: formatInspectionReport(result, { includeJson: false }),
          details: buildStructuredSummaryPayload(result),
        };
      } catch (err) {
        return {
          level: "error",
          message: `pi-media-lens inspect failed: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }

    if (sub === "config") {
      const action = (parts[1] ?? "show").toLowerCase();
      if (action === "show" || parts.length === 1) {
        return {
          level: "info",
          message: formatConfigReport(this.config, this.globalConfigPath, this.projectConfigPath),
        };
      }
      if (action === "reset") {
        this.config = { ...DEFAULT_CONFIG };
        const savedPath = saveGlobalConfig(this.config);
        this.globalConfigPath = savedPath;
        return {
          level: "info",
          message: `Reset pi-media-lens config to defaults at ${savedPath}.`,
        };
      }
      if (action === "set") {
        const key = parts[2] as keyof MediaLensConfig | undefined;
        const val = parts.slice(3).join(" ");
        if (!key || !CONFIG_KEYS.includes(key)) {
          return {
            level: "error",
            message: `Unknown config key "${key ?? ""}". Valid keys: ${CONFIG_KEYS.join(", ")}`,
          };
        }
        const parsed = parseConfigSetValue(key, val);
        if (!parsed.ok) {
          return { level: "error", message: parsed.error };
        }
        this.config = { ...this.config, ...parsed.patch };
        const savedPath = saveGlobalConfig(this.config);
        this.globalConfigPath = savedPath;
        return {
          level: "info",
          message: `Updated ${key} = ${JSON.stringify(this.config[key])} (saved to ${savedPath}).`,
        };
      }
      return {
        level: "error",
        message: "Usage: /media-lens config [show | set <key> <value> | reset]",
      };
    }

    return {
      level: "error",
      message: `Unknown subcommand "${sub}". Use: /media-lens doctor | inspect <file> | config`,
    };
  }
}

function splitCommandArgs(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}
