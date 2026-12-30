import { StringEnum, type ImageContent } from "@earendil-works/pi-ai";
import { CONFIG_DIR_NAME, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { CONFIG_KEYS } from "./config.ts";
import { MediaLensController, type MediaImageBlock } from "./extension-core.ts";

const inspectMediaSchema = Type.Object({
  path: Type.String({
    description:
      "Path to a local video or audio file (.webm, .mp4, .mov, .mkv, .m4a, .wav, .mp3, .ogg, .opus, .flac).",
  }),
  fps: Type.Optional(
    Type.Number({
      description: "Optional frame sampling rate (frames per second). Defaults to adaptive sampling.",
      minimum: 0.05,
      maximum: 30,
    }),
  ),
  maxFrames: Type.Optional(
    Type.Number({
      description: "Maximum number of frames to extract (1-24, default 8).",
      minimum: 1,
      maximum: 24,
    }),
  ),
  startSec: Type.Optional(
    Type.Number({
      description: "Start offset in seconds (default 0).",
      minimum: 0,
    }),
  ),
  endSec: Type.Optional(
    Type.Number({
      description: "End offset in seconds (default full file duration).",
      minimum: 0,
    }),
  ),
  detectAudioEvents: Type.Optional(
    Type.Boolean({
      description: "Detect audio onset/offset intervals and audio-visual sync ordering (default true).",
    }),
  ),
  transcribe: Type.Optional(
    Type.Boolean({
      description:
        "Attempt optional speech transcription using local whisper-cli/whisper/mlx_whisper or configured provider. Degrades cleanly when unavailable.",
    }),
  ),
  frameMode: Type.Optional(
    StringEnum(["contact_sheet", "keyframes", "both"] as const, {
      description:
        "Image output mode: timestamp-labeled contact_sheet PNG (default), individual keyframes, or both.",
    }),
  ),
  silenceThresholdDb: Type.Optional(
    Type.Number({
      description: "Silence threshold in dBFS for audio event detection (default -35).",
      minimum: -90,
      maximum: -5,
    }),
  ),
});

export default function piMediaLensExtension(pi: ExtensionAPI) {
  const controller = new MediaLensController({ configDirName: CONFIG_DIR_NAME });

  pi.on("session_start", (_event, ctx) => {
    controller.refreshConfig({
      cwd: ctx.cwd,
      isProjectTrusted: ctx.isProjectTrusted(),
    });
  });

  pi.on("session_shutdown", async () => {
    await controller.cleanupArtifacts();
  });

  pi.registerTool({
    name: "inspect_media",
    label: "Inspect Media",
    description:
      "Inspect a local video or audio file with ffprobe/ffmpeg. Returns metadata, timestamp-labeled visual contact sheet or keyframes as PNG images, exact audio onset/offset intervals, visual change timestamps, audio-visual sync ordering, and optional speech transcription. Works with any multimodal LLM provider.",
    promptSnippet:
      "Inspect local video/audio files (.webm, .mp4, .mov, .wav, .mp3, .m4a) into timestamped frames and audio-visual event timelines",
    promptGuidelines: [
      "Use inspect_media when checking local video or audio files (.webm, .mp4, .mov, .wav, .mp3, .m4a), verifying whether an audio event occurred before or after a UI change, or inspecting recorded test output.",
    ],
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    parameters: inspectMediaSchema,
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      if (signal?.aborted) {
        return {
          content: [{ type: "text", text: "Cancelled media inspection." }],
          details: { cancelled: true },
        };
      }

      const outcome = await controller.executeInspectTool(
        params,
        ctx.cwd,
        signal,
        (progress) => {
          onUpdate?.({
            content: [{ type: "text", text: progress }],
            details: { status: "running", path: params.path },
          });
        },
      );

      return {
        content: outcome.content,
        details: outcome.details,
      };
    },
  });

  pi.on("input", async (event, ctx) => {
    if (event.source === "extension") {
      return { action: "continue" };
    }

    const existingImages = event.images as MediaImageBlock[] | undefined;
    const outcome = await controller.handlePromptInput(event.text, existingImages, ctx.cwd, ctx.signal);

    if (outcome.action === "continue") {
      return { action: "continue" };
    }

    if (ctx.hasUI && outcome.warnings.length > 0) {
      ctx.ui.notify(outcome.warnings.join("\n"), "warning");
    }

    return {
      action: "transform",
      text: outcome.text,
      ...(outcome.images ? { images: outcome.images as ImageContent[] } : {}),
    };
  });

  pi.registerCommand("media-lens", {
    description: "Local ffmpeg/ffprobe video & audio analyzer (doctor | inspect <file> | config)",
    getArgumentCompletions: (prefix: string): AutocompleteItem[] | null => {
      const trimmed = prefix.trimStart();
      if (trimmed.startsWith("config set ")) {
        const keyPrefix = trimmed.slice("config set ".length);
        const matches = CONFIG_KEYS.filter((k) => k.startsWith(keyPrefix)).map((k) => ({
          value: `config set ${k} `,
          label: k,
        }));
        return matches.length > 0 ? matches : null;
      }
      if (trimmed.startsWith("config ")) {
        const subPrefix = trimmed.slice("config ".length);
        const subs = ["show", "set ", "reset"];
        const matches = subs
          .filter((s) => s.startsWith(subPrefix))
          .map((s) => ({ value: `config ${s}`, label: `config ${s.trim()}` }));
        return matches.length > 0 ? matches : null;
      }

      const topLevel: AutocompleteItem[] = [
        { value: "doctor", label: "doctor — Check ffmpeg, ffprobe, and optional transcribers" },
        { value: "inspect ", label: "inspect <file> — Inspect a local video or audio file" },
        { value: "config", label: "config — Show or update pi-media-lens configuration" },
      ];
      const matches = topLevel.filter((item) => item.value.startsWith(trimmed));
      return matches.length > 0 ? matches : null;
    },
    handler: async (args, ctx) => {
      controller.refreshConfig({
        cwd: ctx.cwd,
        isProjectTrusted: ctx.isProjectTrusted(),
      });
      const res = await controller.handleCommand(args, ctx.cwd, ctx.signal);
      if (res.details) {
        pi.appendEntry("media-lens-command", { args: args.trim(), details: res.details });
      }
      if (ctx.hasUI) {
        ctx.ui.notify(res.message, res.level);
      }
    },
  });
}
