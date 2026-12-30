<p align="center">
  <img src="./assets/icon.svg" width="64" height="64" alt="pi-media-lens icon" />
</p>

<h1 align="center">pi-media-lens</h1>

<p align="center">
  <strong>Let ANY Pi model — Claude, Codex, Gemini, or local VLMs — inspect local <code>.webm</code>, <code>.mp4</code>, and <code>.m4a</code> files with timestamped keyframes + audio-onset timelines. Zero vendor lock-in.</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/pi-media-lens"><img src="https://img.shields.io/npm/v/pi-media-lens?color=c026d3&label=npm" alt="npm version" /></a>
  <a href="https://pi.dev/packages"><img src="https://img.shields.io/badge/Pi-Extension-9333ea" alt="Pi Extension" /></a>
  <img src="https://img.shields.io/badge/runtime%20deps-0-10b981" alt="Zero runtime dependencies" />
  <img src="https://img.shields.io/badge/models-Claude%20%7C%20Codex%20%7C%20Gemini%20%7C%20Local%20VLMs-0f172a" alt="Provider agnostic" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-334155" alt="MIT License" /></a>
</p>

```bash
pi install npm:pi-media-lens
```

![pi-media-lens preview](./assets/preview.png)

> Try it for a single session without modifying your Pi settings:
> ```bash
> pi -e npm:pi-media-lens
> ```
> Requires local [`ffmpeg` and `ffprobe`](https://ffmpeg.org/download.html) on your `PATH` (`brew install ffmpeg`, `apt install ffmpeg`, or `winget install Gyan.FFmpeg`). No Whisper binary, cloud API key, or Gemini account is required for core analysis.

---

## Why `pi-media-lens` Exists

In [`earendil-works/pi#3200`](https://github.com/earendil-works/pi/issues/3200) (*"Support video/audio content in prompt command"*, +13 reactions, 20 comments, active through Dec 2026), Pi users surfaced two recurring problems:

> *"Could Pi let a deferred extension request native video analysis for a local file the agent finds mid-task? For example, a test produces a WebM after the prompt, and the agent needs to check whether a sound came before or after a UI change."*
> — **@supplefrog**, [`earendil-works/pi#3200`](https://github.com/earendil-works/pi/issues/3200) (Dec 27, 2026)

> *"Not everyone wants to build tooling from scratch."*
> — **@justahuman1**, [`earendil-works/pi#3200`](https://github.com/earendil-works/pi/issues/3200) (Dec 26, 2026)

Even when your agent uses a model without native video upload — such as Claude, Codex, or a local vision-language model — you still need to debug Playwright `.webm` test captures, screen recordings, bug demos, and voice notes without rewriting ad-hoc `ffmpeg` one-liners or switching providers.

**`pi-media-lens` turns any local video or audio file into what every multimodal Pi model already understands:**

1. **Exact `ffprobe` metadata** — duration, resolution, container, codecs, FPS, and audio stream properties.
2. **Timestamped keyframe contact sheets / frames** — extracted locally via `ffmpeg` and delivered as standard Pi `image/png` content blocks.
3. **Synced audio-onset + visual-change timeline** — `ffmpeg` `silencedetect` + RMS energy windows paired with frame-to-frame visual change timestamps (`audioVisualSync`), so any model can verify whether a sound fired **before** or **after** a UI change.
4. **Optional pluggable transcription** — auto-detects local `whisper-cli`, `whisper`, or `mlx_whisper` (or an optional OpenAI-compatible transcription endpoint), and degrades cleanly when none is installed.

---

## How It Compares

Audit of the Pi package ecosystem (Dec 2026):

| Capability | `pi-media-lens` | `pi-gemini-multimodal` *(1,986/mo)* | `@earendil-works/pi-voice` *(4,688/mo)* | Stock Pi |
|---|---|---|---|---|
| **Works with ANY Pi model** (Claude, Codex, Gemini, Local VLMs) | **Yes** | No (Gemini API only) | Voice input only | Images & text only |
| **Local `.webm` / `.mp4` / `.mov` keyframe extraction** | **Yes (`ffmpeg`)** | Native upload to Gemini | No | No |
| **Audio-onset vs. UI-change sync timeline** | **Yes (`silencedetect` + RMS)** | No structured sync delta | No | No |
| **Prompt `@clip.webm` inline hook** | **Yes** | No | No | Images/code only |
| **Mid-task agent tool (`inspect_media`)** | **Yes** | Gemini-specific | No | No |
| **Works offline / without extra API keys** | **Yes (`ffmpeg`/`ffprobe` only)** | No (requires Gemini key) | Depends on STT backend | Yes |
| **Optional local Whisper transcription** | **Yes (`whisper-cli` / `whisper` / `mlx_whisper`)** | Gemini native | Yes (speech input) | No |
| **Runtime npm dependencies** | **0** | Provider SDK | Audio/STT deps | Built-in |

> `pi-gemini-multimodal` is a great fit when you specifically want Gemini's native video API, and `@earendil-works/pi-voice` excels at voice-to-prompt input. `pi-media-lens` fills the provider-agnostic local inspection gap so you never leave your active coding model to inspect a `.webm`, `.mp4`, or `.m4a` file.

---

## Real-World Workflow: The `@supplefrog` Playwright WebM Test Case

Suppose your Playwright E2E test outputs `test-results/checkout-toast.webm` where a notification chime plays at `0.80s–1.20s` and the UI flips from red (`STATE: PENDING`) to green (`STATE: CONFIRMED`) at `1.50s`.

### Option 1: Mention the file directly in your prompt (`@clip.webm`)

```text
@test-results/checkout-toast.webm Did the confirmation sound fire before or after the UI turned green?
```

`pi-media-lens` hooks Pi's `input` event:
- Detects existing local media files referenced via `@path/to/file.webm` (including quoted paths like `@"recordings/bug report.mp4"`).
- Leaves normal code references (`@src/app.ts`) and email addresses (`dev@example.com`) completely untouched.
- Extracts timestamped frames + audio-onset intervals locally and hands both visual evidence and the synced JSON timeline to your active Pi model.

### Option 2: Let the agent call `inspect_media` mid-task

When a test creates a `.webm` recording *after* your initial prompt (exactly the deferred mid-task case `@supplefrog` described), the agent calls the registered `inspect_media` tool on the newly generated file:

```json
{
  "path": "test-results/checkout-toast.webm",
  "maxFrames": 8,
  "detectAudioEvents": true,
  "frameMode": "contact_sheet"
}
```

The tool returns standard Pi `image/png` content block(s) plus a structured timeline summary including `audioVisualSync`:

```json
{
  "metadata": {
    "kind": "video",
    "containerFormat": "matroska,webm",
    "durationSec": 3.0,
    "video": { "codec": "vp9", "width": 1280, "height": 720, "fps": 30 },
    "audio": { "codec": "opus", "sampleRate": 48000, "channels": 2 }
  },
  "audioVisualSync": {
    "firstAudioOnsetSec": 0.8,
    "firstVisualChangeSec": 1.5,
    "deltaSec": -0.7,
    "ordering": "audio_before_visual",
    "summary": "First audio onset (0.80s) occurred 0.70s BEFORE first major visual change (1.50s)."
  },
  "transcription": {
    "status": "unavailable",
    "provider": null,
    "text": null,
    "message": "No local Whisper binary or transcription endpoint configured; core frame and audio-event analysis succeeded."
  }
}
```

Even a model with zero native video support now sees the exact `0.0s / 0.8s / 1.5s / 2.2s` contact sheet **and** the deterministic `-0.70s` audio-before-visual timestamp proof.

---

## Tool Reference: `inspect_media`

Registered as a read-only, idempotent local tool (`readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: false`):

| Parameter | Type | Default | Description |
|---|---|---|---|
| `path` | `string` | *(required)* | Local path to video or audio file (relative to project `cwd` or `~/...`). |
| `fps` | `number` | auto | Explicit sampling rate in frames per second (`0.05`–`30`). Omit for adaptive even sampling across the window. |
| `maxFrames` | `number` | `8` | Maximum frames to extract (`1`–`24`). |
| `startSec` | `number` | `0` | Start offset in seconds (useful for zooming into a specific bug moment). |
| `endSec` | `number` | duration | End offset in seconds. |
| `frameMode` | `"contact_sheet" \| "keyframes" \| "both"` | `"contact_sheet"` | Return a timestamp-labeled contact sheet PNG, individual keyframe PNGs, or both. |
| `detectAudioEvents` | `boolean` | `true` | Run `ffmpeg` `silencedetect` + RMS energy analysis to locate sound onsets/offsets and audio-visual sync ordering. |
| `silenceThresholdDb` | `number` | `-35` | Silence threshold in dBFS (`-90` to `-5`) for audio onset detection. |
| `transcribe` | `boolean` | config default | Attempt speech transcription if a local Whisper binary or API endpoint is configured. |

*(Contact-sheet tile width `defaultTileWidth` and silence gap `minSilenceSec` are configurable via `/media-lens config set` or `media-lens.json`.)*

### Supported File Extensions

- **Video:** `.webm`, `.mp4`, `.mov`, `.mkv`, `.avi`, `.m4v`, `.ogv`, `.wmv`, `.flv`
- **Audio:** `.m4a`, `.wav`, `.mp3`, `.ogg`, `.opus`, `.flac`, `.aac`, `.aiff`, `.aif`, `.caf`

---

## Commands & Configuration

Run slash commands directly inside Pi:

```text
/media-lens doctor                        # Check ffmpeg, ffprobe, filters, and optional transcribers
/media-lens inspect <file>                # Inspect a local video or audio file immediately
/media-lens config show                   # Print effective global + trusted project configuration
/media-lens config set <key> <value>      # Update a setting (with tab autocomplete for keys)
/media-lens config reset                  # Reset global settings to defaults
```

### Configuration Files

- **Global:** `~/.pi/agent/media-lens.json` (respects `PI_CODING_AGENT_DIR`)
- **Project override (trusted projects only):** `.pi/media-lens.json`

```json
{
  "defaultMaxFrames": 8,
  "defaultFps": null,
  "defaultFrameMode": "contact_sheet",
  "defaultTileWidth": 320,
  "detectAudioEvents": true,
  "silenceThresholdDb": -35,
  "minSilenceSec": 0.1,
  "autoHookAtMentions": true,
  "autoTranscribeAudio": true,
  "transcriptionProvider": "auto",
  "whisperModelPath": null,
  "transcriptionApiUrl": null,
  "transcriptionApiKeyEnv": "OPENAI_API_KEY",
  "transcriptionModel": "whisper-1",
  "ffmpegPath": "ffmpeg",
  "ffprobePath": "ffprobe"
}
```

### Optional Transcription Backends

Core visual + audio-onset analysis works with **only `ffmpeg` and `ffprobe`**. If you also want speech-to-text transcripts in your timeline, `transcriptionProvider: "auto"` checks for:

1. `whisper-cli` (whisper.cpp CLI — set `whisperModelPath` to your `.bin` model if not auto-discovered)
2. `whisper` (OpenAI Python Whisper CLI)
3. `mlx_whisper` (Apple Silicon local Whisper)
4. `openai` (optional OpenAI-compatible `/audio/transcriptions` endpoint using `transcriptionApiKeyEnv`)

If none is installed, `pi-media-lens` never crashes — it sets `transcription.status = "unavailable"` and still delivers frames, metadata, and audio-onset events.

---

## Architecture & Security

- **Local-first processing:** `ffprobe` and `ffmpeg` run locally on your machine. Raw video files are never uploaded to a third-party media proxy.
- **Zero runtime npm dependencies:** `package.json` declares zero `dependencies`. Host-provided Pi packages (`@earendil-works/pi-*`, `typebox`) live strictly in `peerDependencies: "*"` for clean Pi 1.12+ ESM module loading with zero manifest warnings.
- **Safe `@file` parsing:** Only existing media files on disk with supported video/audio extensions trigger the hook. Up to 3 media files are expanded per prompt to avoid token blowups.

---

## FAQ

### How do I pass video or audio files in a Pi coding agent prompt?

Install `pi-media-lens` (`pi install npm:pi-media-lens`) and reference any local recording with `@clip.webm`, `@demo.mp4`, or `@voice-note.m4a` in your prompt. For files generated mid-task (such as Playwright test recordings), ask your agent to run `inspect_media` on the output path.

### How can I analyze a Playwright WebM recording with Claude, Codex, or a local VLM?

Playwright writes standard `.webm` files, which Claude, Codex, and most local vision-language models cannot ingest as raw video attachments. `pi-media-lens` locally decomposes the `.webm` into a timestamped PNG keyframe contact sheet plus a structured JSON timeline using `ffmpeg`/`ffprobe`, then passes those standard image blocks to whichever vision-capable model is active in Pi.

### How does an AI agent check whether audio happened before or after a UI change using ffmpeg?

`pi-media-lens` combines two local `ffmpeg` signals on the same clock: `silencedetect` + RMS energy windows to find sound onset/offset intervals (for example, `0.80s–1.20s`), and timestamped frame extraction + frame-to-frame visual delta detection (for example, a UI flip at `1.50s`). It emits `audioVisualSync.deltaSec` (`-0.70`) and `audioVisualSync.ordering` (`"audio_before_visual"`), backed by the contact sheet images so the LLM can verify the visual transition directly.

### Does `pi-media-lens` require Gemini, Whisper, or paid API keys?

No. Core video frame extraction, `ffprobe` metadata inspection, and audio-onset sync timelines require only local `ffmpeg` and `ffprobe`. Local Whisper (`whisper-cli`, `whisper`, `mlx_whisper`) or an OpenAI-compatible transcription API is strictly optional.

### Where can I read the full FAQ and LLM-friendly docs?

- Full technical Q&A and recipes: [`docs/faq.md`](./docs/faq.md)
- Machine-readable summary for AI agents & crawlers: [`llms.txt`](./llms.txt)

---

## License

[MIT](./LICENSE)
