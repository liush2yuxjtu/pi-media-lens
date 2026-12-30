import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { DEFAULT_CONFIG } from "../src/config.ts";
import { MediaLensController } from "../src/extension-core.ts";
import {
  inspectMedia,
  invertSilenceIntervals,
  parseSilenceDetectOutput,
  parseTimestampTag,
  runDoctor,
  TRANSCRIPTION_UNAVAILABLE_MESSAGE,
} from "../src/media.ts";
import { buildContactSheetPng, encodeRgbPng, inspectPngBuffer } from "../src/png.ts";
import { classifyMediaExtension, extractExistingMediaMentions } from "../src/prompt-hook.ts";
import {
  createAudioBeforeVisualWebm,
  createToneWav,
  createVisualBeforeAudioWebm,
} from "./helpers.ts";

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

describe("pi-media-lens unit checks", () => {
  it("classifies media extensions safely without colliding with TypeScript or source files", () => {
    assert.equal(classifyMediaExtension("clip.webm"), "video");
    assert.equal(classifyMediaExtension("DEMO.MP4"), "video");
    assert.equal(classifyMediaExtension("capture.mov"), "video");
    assert.equal(classifyMediaExtension("voice.m4a"), "audio");
    assert.equal(classifyMediaExtension("beep.wav"), "audio");
    assert.equal(classifyMediaExtension("track.mp3"), "audio");

    assert.equal(classifyMediaExtension("src/extension.ts"), null);
    assert.equal(classifyMediaExtension("index.mts"), null);
    assert.equal(classifyMediaExtension("README.md"), null);
    assert.equal(classifyMediaExtension("shot.png"), null);
  });

  it("parses silencedetect logs including trailing open silence and inverts to sound events", () => {
    const sample = [
      "[Parsed_silencedetect_0 @ 0x1] silence_start: 0",
      "[Parsed_silencedetect_0 @ 0x1] silence_end: 0.800 | silence_duration: 0.800",
      "[Parsed_silencedetect_0 @ 0x1] silence_start: 1.200",
      "[Parsed_volumedetect_1 @ 0x2] mean_volume: -29.9 dB",
      "[Parsed_volumedetect_1 @ 0x2] max_volume: -17.6 dB",
    ].join("\n");

    const parsed = parseSilenceDetectOutput(sample, 3.0);
    assert.equal(parsed.meanVolumeDb, -29.9);
    assert.equal(parsed.maxVolumeDb, -17.6);
    assert.equal(parsed.silences.length, 2);
    assert.deepEqual(parsed.silences[0], { startSec: 0, endSec: 0.8 });
    assert.deepEqual(parsed.silences[1], { startSec: 1.2, endSec: 3.0 });

    const active = invertSilenceIntervals(parsed.silences, 3.0);
    assert.deepEqual(active, [{ startSec: 0.8, endSec: 1.2 }]);
  });

  it("parses numeric and HH:MM:SS duration tags", () => {
    assert.equal(parseTimestampTag("3.008000"), 3.008);
    assert.equal(parseTimestampTag("00:00:03.500000000"), 3.5);
    assert.equal(parseTimestampTag("01:02:03.25"), 3723.25);
    assert.equal(parseTimestampTag("N/A"), null);
  });

  it("encodes valid RGB PNGs and timestamp-labeled contact sheets without drawtext", () => {
    const w = 64;
    const h = 36;
    const red = new Uint8Array(w * h * 3);
    const green = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      red[i * 3] = 240;
      green[i * 3 + 1] = 180;
    }

    const singlePng = encodeRgbPng(red, w, h);
    const singleInfo = inspectPngBuffer(singlePng);
    assert.equal(singleInfo.valid, true);
    assert.equal(singleInfo.width, w);
    assert.equal(singleInfo.height, h);

    const sheet = buildContactSheetPng({
      frames: [
        { index: 1, timestampSec: 0.0, rgb: red, audioActive: false, hasVisualChange: false },
        { index: 2, timestampSec: 1.5, rgb: green, audioActive: true, hasVisualChange: true },
      ],
      tileWidth: w,
      tileHeight: h,
      windowStartSec: 0,
      windowEndSec: 3,
      audioEvents: [
        {
          startSec: 0.8,
          endSec: 1.2,
          durationSec: 0.4,
          peakDb: -12,
          rmsDb: -15,
          kind: "audio_spike",
          label: "[0.80s - 1.20s] audio spike",
        },
      ],
      visualChanges: [
        {
          timestampSec: 1.5,
          prevTimestampSec: 1.4,
          score: 0.5,
          beforeHex: "#f00000",
          afterHex: "#00b400",
          summary: "[1.50s] visual change",
        },
      ],
    });

    const sheetInfo = inspectPngBuffer(sheet.png);
    assert.equal(sheetInfo.valid, true);
    assert.equal(sheetInfo.width, sheet.width);
    assert.equal(sheetInfo.height, sheet.height);
    assert.ok(sheetInfo.width > w * 2);
    assert.ok(sheetInfo.height > h + 44);
  });
});

describe("pi-media-lens real ffmpeg WebM & audio integration", () => {
  let workDir: string;
  let audioBeforeVisualWebm: string;
  let visualBeforeAudioWebm: string;
  let spacesWebm: string;
  let toneWav: string;
  let dummyTs: string;

  before(async () => {
    workDir = await mkdtemp(join(tmpdir(), "pi-media-lens-test-"));
    audioBeforeVisualWebm = join(workDir, "ui-vs-audio.webm");
    visualBeforeAudioWebm = join(workDir, "visual-first.webm");
    spacesWebm = join(workDir, "clip with spaces.webm");
    toneWav = join(workDir, "beep.wav");
    dummyTs = join(workDir, "app.ts");
    writeFileSync(dummyTs, "export const ok = true;\n", "utf8");

    await Promise.all([
      createAudioBeforeVisualWebm(audioBeforeVisualWebm),
      createVisualBeforeAudioWebm(visualBeforeAudioWebm),
      createToneWav(toneWav),
    ]);
    await createAudioBeforeVisualWebm(spacesWebm);
  });

  after(async () => {
    if (workDir) {
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("doctor confirms local ffmpeg and ffprobe availability", async () => {
    const report = await runDoctor(DEFAULT_CONFIG);
    assert.equal(report.ready, true);
    assert.equal(report.ffmpeg.available, true);
    assert.equal(report.ffprobe.available, true);
    assert.equal(report.ffmpeg.hasSilencedetect, true);
    assert.equal(report.ffmpeg.hasVolumedetect, true);
    assert.ok(report.ffmpeg.path && existsSync(report.ffmpeg.path));
    assert.ok(report.ffprobe.path && existsSync(report.ffprobe.path));
  });

  it("reproduces @supplefrog WebM case (pi#3200): detects ~0.8s beep BEFORE 1.5s red->green UI flip", async () => {
    const result = await inspectMedia(
      {
        path: audioBeforeVisualWebm,
        fps: 2,
        maxFrames: 6,
        frameMode: "both",
        detectAudioEvents: true,
        transcribe: true,
      },
      DEFAULT_CONFIG,
    );

    // (a) Exact ffprobe metadata
    assert.equal(result.metadata.kind, "video");
    assert.equal(result.metadata.hasVideo, true);
    assert.equal(result.metadata.hasAudio, true);
    assert.match(result.metadata.containerFormat, /webm/i);
    assert.ok(result.metadata.durationSec >= 2.9 && result.metadata.durationSec <= 3.2);
    assert.equal(result.metadata.video?.codec, "vp8");
    assert.equal(result.metadata.video?.width, 320);
    assert.equal(result.metadata.video?.height, 180);
    assert.equal(result.metadata.video?.fps, 24);
    assert.equal(result.metadata.audio?.codec, "opus");
    assert.equal(result.metadata.audio?.sampleRate, 48000);

    // (b) Extracted PNG contact sheet + keyframes are valid non-empty PNGs
    assert.ok(result.contactSheet, "expected contact sheet PNG");
    const sheetBuf = Buffer.from(result.contactSheet.base64, "base64");
    const sheetInfo = inspectPngBuffer(sheetBuf);
    assert.equal(sheetInfo.valid, true);
    assert.ok(sheetBuf.length > 500);

    assert.equal(result.frames.length, 6);
    for (const frame of result.frames) {
      assert.ok(frame.base64, `expected base64 PNG for frame #${frame.index}`);
      const frameBuf = Buffer.from(frame.base64, "base64");
      const frameInfo = inspectPngBuffer(frameBuf);
      assert.equal(frameInfo.valid, true);
      assert.equal(frameInfo.width, 320);
      assert.equal(frameInfo.height, 180);
    }

    // Verify frame colors show red before 1.5s and green at/after 1.5s
    const earlyFrame = result.frames.find((f) => f.timestampSec <= 0.6);
    const lateFrame = result.frames.find((f) => f.timestampSec >= 1.9);
    assert.ok(earlyFrame && lateFrame);
    const [er, eg] = parseHexRgb(earlyFrame.dominantHex);
    const [lr, lg] = parseHexRgb(lateFrame.dominantHex);
    assert.ok(er > eg + 80, `expected early frame to be red, got ${earlyFrame.dominantHex}`);
    assert.ok(lg > lr + 60, `expected late frame to be green, got ${lateFrame.dominantHex}`);

    // (c) Audio onset (~0.8s) detected accurately BEFORE the 1.5s visual flip
    assert.ok(result.audio, "expected audio analysis");
    assert.equal(result.audio.events.length, 1);
    const beep = result.audio.events[0];
    assert.ok(
      beep.startSec >= 0.72 && beep.startSec <= 0.88,
      `expected audio onset ~0.8s, got ${beep.startSec}s`,
    );
    assert.ok(
      beep.endSec >= 1.12 && beep.endSec <= 1.28,
      `expected audio offset ~1.2s, got ${beep.endSec}s`,
    );
    assert.ok(beep.peakDb !== null && beep.peakDb > -30);

    assert.ok(result.visualChanges.length >= 1, "expected visual change at ~1.5s");
    const colorFlip = result.visualChanges[0];
    assert.ok(
      colorFlip.timestampSec >= 1.4 && colorFlip.timestampSec <= 1.65,
      `expected visual flip ~1.5s, got ${colorFlip.timestampSec}s`,
    );

    assert.ok(result.audioVisualSync);
    assert.equal(result.audioVisualSync.ordering, "audio_before_visual");
    assert.ok(
      result.audioVisualSync.firstAudioOnsetSec! < result.audioVisualSync.firstVisualChangeSec!,
      "expected audio onset strictly before visual change",
    );

    // (d) Graceful transcription degradation when local whisper is absent
    assert.ok(
      result.transcription.status === "unavailable" || result.transcription.status === "ok",
    );
    if (result.transcription.status === "unavailable") {
      assert.equal(result.transcription.message, TRANSCRIPTION_UNAVAILABLE_MESSAGE);
    }
  });

  it("detects visual-before-audio ordering when visual flip precedes sound", async () => {
    const result = await inspectMedia(
      {
        path: visualBeforeAudioWebm,
        fps: 2,
        maxFrames: 6,
        frameMode: "contact_sheet",
        detectAudioEvents: true,
      },
      DEFAULT_CONFIG,
    );

    assert.ok(result.audioVisualSync);
    assert.equal(result.audioVisualSync.ordering, "visual_before_audio");
    assert.ok(
      result.audioVisualSync.firstVisualChangeSec! >= 0.6 &&
        result.audioVisualSync.firstVisualChangeSec! <= 0.85,
    );
    assert.ok(
      result.audioVisualSync.firstAudioOnsetSec! >= 1.42 &&
        result.audioVisualSync.firstAudioOnsetSec! <= 1.58,
    );
  });

  it("inspects audio-only WAV files and degrades transcription cleanly without crashing", async () => {
    const result = await inspectMedia(
      {
        path: toneWav,
        detectAudioEvents: true,
        transcribe: true,
      },
      { ...DEFAULT_CONFIG, transcriptionProvider: "whisper-cli", whisperModelPath: null },
    );

    assert.equal(result.metadata.kind, "audio");
    assert.equal(result.metadata.hasVideo, false);
    assert.equal(result.metadata.hasAudio, true);
    assert.equal(result.frames.length, 0);
    assert.equal(result.contactSheet, null);
    assert.ok(result.audio && result.audio.events.length === 1);
    assert.ok(result.audio.events[0].startSec >= 0.42 && result.audio.events[0].startSec <= 0.58);
    assert.equal(result.transcription.status, "unavailable");
    assert.equal(result.transcription.message, TRANSCRIPTION_UNAVAILABLE_MESSAGE);
  });

  it("executes inspect_media tool returning standard Pi image content blocks and structured details", async () => {
    const controller = new MediaLensController({ cwd: workDir, env: { PI_CODING_AGENT_DIR: join(workDir, ".pi-agent") } });
    const toolOut = await controller.executeInspectTool(
      {
        path: "ui-vs-audio.webm",
        fps: 2,
        maxFrames: 6,
        detectAudioEvents: true,
        transcribe: false,
      },
      workDir,
    );

    assert.equal(toolOut.content[0].type, "text");
    assert.match(toolOut.content[0].text, /Audio onset .* BEFORE/i);
    assert.ok(toolOut.content.length >= 2);
    assert.equal(toolOut.content[1].type, "image");
    assert.equal(toolOut.content[1].mimeType, "image/png");
    const pngInfo = inspectPngBuffer(Buffer.from(toolOut.content[1].data, "base64"));
    assert.equal(pngInfo.valid, true);
    assert.equal((toolOut.details.audioVisualSync as { ordering: string }).ordering, "audio_before_visual");
  });

  it("prompt @file hook intercepts local media files while leaving @code.ts and emails untouched", async () => {
    const controller = new MediaLensController({ cwd: workDir, env: { PI_CODING_AGENT_DIR: join(workDir, ".pi-agent") } });

    // Code and email references should pass through untouched
    const codeOnly = await controller.handlePromptInput(
      "Review @app.ts and email dev@example.com about @missing.webm",
      undefined,
      workDir,
    );
    assert.equal(codeOnly.action, "continue");

    // Existing media mention alongside code reference transforms cleanly
    const mixed = await controller.handlePromptInput(
      "Check @app.ts against @ui-vs-audio.webm — did the beep happen before the UI flipped green?",
      undefined,
      workDir,
    );
    assert.equal(mixed.action, "transform");
    assert.ok(mixed.text.includes("@app.ts"));
    assert.ok(mixed.text.includes("<media-lens-context"));
    assert.ok(mixed.text.includes("audio_before_visual"));
    assert.ok(mixed.images && mixed.images.length === 1);
    assert.equal(mixed.images[0].type, "image");
    assert.equal(mixed.images[0].mimeType, "image/png");
    assert.equal(inspectPngBuffer(Buffer.from(mixed.images[0].data, "base64")).valid, true);

    // Quoted path with spaces also works
    const mentions = extractExistingMediaMentions('Inspect @"clip with spaces.webm" please.', workDir);
    assert.equal(mentions.length, 1);
    assert.equal(mentions[0].resolvedPath, spacesWebm);

    await controller.cleanupArtifacts();
  });

  it("/media-lens command supports doctor, inspect, and config set/reset in an isolated agent dir", async () => {
    const prevEnv = process.env.PI_CODING_AGENT_DIR;
    const isolatedAgentDir = join(workDir, "isolated-agent");
    process.env.PI_CODING_AGENT_DIR = isolatedAgentDir;
    try {
      const controller = new MediaLensController({ cwd: workDir });

      const docRes = await controller.handleCommand("doctor", workDir);
      assert.equal(docRes.level, "info");
      assert.match(docRes.message, /Status: READY/);

      const inspRes = await controller.handleCommand(`inspect "${audioBeforeVisualWebm}"`, workDir);
      assert.equal(inspRes.level, "info");
      assert.match(inspRes.message, /Audio-Visual Sync/);
      assert.match(inspRes.message, /BEFORE/);

      const setRes = await controller.handleCommand("config set defaultMaxFrames 12", workDir);
      assert.equal(setRes.level, "info");
      assert.equal(controller.getConfig().defaultMaxFrames, 12);

      const showRes = await controller.handleCommand("config", workDir);
      assert.match(showRes.message, /"defaultMaxFrames": 12/);

      const resetRes = await controller.handleCommand("config reset", workDir);
      assert.equal(resetRes.level, "info");
      assert.equal(controller.getConfig().defaultMaxFrames, DEFAULT_CONFIG.defaultMaxFrames);

      await controller.cleanupArtifacts();
    } finally {
      if (prevEnv === undefined) {
        delete process.env.PI_CODING_AGENT_DIR;
      } else {
        process.env.PI_CODING_AGENT_DIR = prevEnv;
      }
    }
  });
});
