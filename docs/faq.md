# `pi-media-lens` Frequently Asked Questions (FAQ)

This guide answers technical, workflow, and troubleshooting questions about using **`pi-media-lens`** — the provider-agnostic local video and audio analyzer extension for [Pi Coding Agent](https://pi.dev).

---

## General & Compatibility

### 1. How do I pass video or audio files in a Pi coding agent prompt?

Install the extension once:

```bash
pi install npm:pi-media-lens
```

Then mention any local media file using Pi's `@file` syntax:

```text
@recordings/login-bug.mp4 Where does the spinner freeze, and is there an error toast before it stops?
@notes/standup.m4a Summarize the action items and mark the timestamps where audio resumes after pauses.
```

`pi-media-lens` hooks Pi's `input` event, verifies the file exists on disk with a supported video/audio extension, runs local `ffprobe` + `ffmpeg` analysis, and injects the extracted visual contact sheet + structured timeline into the turn. Normal code mentions (`@src/index.ts`), email addresses (`user@domain.com`), and nonexistent paths are ignored.

### 2. How can I analyze a Playwright `.webm` test recording with Claude, Codex, or a local VLM?

Playwright's `video: "on"` or `video: "retain-on-failure"` setting produces local `.webm` recordings (typically VP8/VP9 video + Opus audio). Models such as Claude, Codex, and local VLMs do not accept raw `.webm` attachments directly.

With `pi-media-lens`:

1. **After a test run:** Prompt `@test-results/my-spec/video.webm Why did the modal close early?`
2. **Mid-task (agent runs Playwright itself):** Ask the agent to run your Playwright test and then call `inspect_media` on the resulting `.webm` path.
3. **Zoom into a specific failure window:** Pass `startSec` and `endSec` (for example, `startSec: 4.0, endSec: 7.5, maxFrames: 12`) to inspect a critical 3.5-second window at higher temporal resolution without wasting image tokens on the rest of the test run.

### 3. Why doesn't `pi-media-lens` lock me into Gemini or a cloud video API?

Most video-capable coding-agent plugins upload raw video files to a single vendor's native multimodal endpoint (for example, `pi-gemini-multimodal`, ~1,986 npm downloads/month in Dec 2026, requires the Gemini API).

If your engineering workflow runs on Anthropic Claude, OpenAI Codex, or a local vision-language model — or if your recordings contain proprietary UI/data you prefer not to upload as raw video — `pi-media-lens` performs all decoding, frame sampling, contact-sheet rendering, and audio-energy detection **locally** via `ffmpeg` and `ffprobe`. Your chosen Pi model only receives standard `image/png` blocks and compact JSON timelines.

### 4. How does `pi-media-lens` compare to `@earendil-works/pi-voice` and `pi-gemini-multimodal`?

- **`@earendil-works/pi-voice`** *(~4,688/mo in Dec 2026)* is designed for **voice input** (dictating prompts via speech-to-text), not inspecting existing `.webm`/`.mp4`/`.m4a` media artifacts or checking audio-vs-UI timing.
- **`pi-gemini-multimodal`** *(~1,986/mo in Dec 2026)* targets **Gemini API** native multimodal ingestion rather than provider-agnostic local `ffmpeg` decomposition.
- **`pi-media-lens`** complements both by giving **any** Pi model local video keyframe strips, `ffprobe` metadata, `silencedetect` + RMS audio-onset timelines, and optional local Whisper transcription with **zero runtime npm dependencies**.

---

## Audio-Visual Sync & Debugging

### 5. How does an AI agent check whether audio happened before or after a UI change using `ffmpeg`?

This workflow directly solves the real-world test-debugging scenario raised by `@supplefrog` in [`earendil-works/pi#3200`](https://github.com/earendil-works/pi/issues/3200):

> *"a test produces a WebM after the prompt, and the agent needs to check whether a sound came before or after a UI change."*

`pi-media-lens` solves this deterministically in three local steps:

1. **Audio onset detection (`ffmpeg` `silencedetect` + RMS energy buckets):** Finds exact intervals where audio rises above `silenceThresholdDb` (default `-35 dB`) separated by at least `minSilenceSec` (default `0.1s`), producing timestamped `AudioEvent` records (`startSec`, `endSec`, `peakDb`, `rmsDb`).
2. **Timestamped keyframe & visual-change extraction:** Extracts evenly spaced or `fps`-sampled frames across `[startSec, endSec]`, computes frame-to-frame visual change scores (`visualChanges`), and burns/renders exact timestamps onto the contact sheet PNG.
3. **Unified `audioVisualSync` verdict:** Compares `firstAudioOnsetSec` against `firstVisualChangeSec`, outputting `deltaSec` (`firstAudioOnsetSec - firstVisualChangeSec`) and `ordering`:
   - `"audio_before_visual"` (`deltaSec < 0`)
   - `"visual_before_audio"` (`deltaSec > 0`)
   - `"simultaneous"`
   - `"insufficient_events"`

Your model receives both the structured numeric timestamps **and** the visual contact sheet so it can double-check the exact UI element that changed.

### 6. My test video has quiet UI clicks or background room hum. How do I tune audio-onset detection?

Adjust `silenceThresholdDb` per `inspect_media` call, or set `silenceThresholdDb` and `minSilenceSec` in `~/.pi/agent/media-lens.json` (or via `/media-lens config set <key> <value>`):

- **Quiet UI chime / soft notification click:** Lower `silenceThresholdDb` from `-35` to `-45` or `-50`.
- **Noisy screen recording with mic hum:** Raise `silenceThresholdDb` from `-35` to `-25` or `-20`.
- **Rapid back-to-back beeps:** Lower `minSilenceSec` from `0.1` to `0.05` (minimum `0.02`).
- **Continuous speech you want grouped into phrases:** Raise `minSilenceSec` to `0.3`–`0.5`.

### 7. Should I use `frameMode: "contact_sheet"`, `"keyframes"`, or `"both"`?

- **`"contact_sheet"` (default):** Packs all sampled frames into one timestamp-labeled PNG grid. Uses the fewest vision tokens while keeping cross-frame state transitions side by side. Ideal for Claude, Codex, and local VLMs.
- **`"keyframes"`:** Sends individual full-frame PNGs when you need to read tiny 10px UI error text or inspect dense tables inside a specific 1–2 second window (`startSec`/`endSec` + `maxFrames: 4`).
- **`"both"`:** Sends the overview contact sheet alongside individual keyframes for high-precision visual audits.

---

## Installation, Dependencies & Transcription

### 8. What local tools do I need installed?

Only **`ffmpeg`** and **`ffprobe`**:

- **macOS (Homebrew):** `brew install ffmpeg`
- **Ubuntu / Debian:** `sudo apt-get update && sudo apt-get install -y ffmpeg`
- **Windows (winget):** `winget install Gyan.FFmpeg`

Verify your environment inside Pi at any time:

```text
/media-lens doctor
```

`/media-lens doctor` reports binary paths, versions, `ffmpeg` filter availability (`drawtext`, `tile`, `silencedetect`, `volumedetect`), and any detected optional transcription backends.

### 9. What if my `ffmpeg` build does not include `libfreetype` (`drawtext` filter)?

`pi-media-lens` detects filter availability and falls back cleanly (bitmap contact sheet / `tile` fallback) so minimal Homebrew, Alpine, or CI `ffmpeg` builds still produce valid timestamped contact sheets without failing.

### 10. Do I need Whisper installed? How do I enable optional speech transcription?

No — Whisper is strictly optional. Without a transcriber installed, `pi-media-lens` completes all visual frame extraction, `ffprobe` metadata parsing, and audio-onset analysis cleanly and returns `transcription.status = "unavailable"`.

To enable local speech transcription, install any one of:
- **`whisper-cli`** (`whisper.cpp`) — configure `whisperModelPath` in `~/.pi/agent/media-lens.json` if your `.bin` model is stored in a custom directory.
- **`whisper`** (OpenAI Python Whisper CLI)
- **`mlx_whisper`** (Apple Silicon optimized local Whisper)

Or configure an optional OpenAI-compatible transcription endpoint (`transcriptionProvider: "openai"`, `transcriptionApiUrl`, `transcriptionApiKeyEnv`, `transcriptionModel`).

### 11. What video and audio formats are supported?

Anything your local `ffmpeg`/`ffprobe` build can decode, with `@file` auto-detection enabled for:

- **Video:** `.webm`, `.mp4`, `.mov`, `.mkv`, `.avi`, `.m4v`, `.ogv`, `.wmv`, `.flv`
- **Audio:** `.m4a`, `.wav`, `.mp3`, `.ogg`, `.opus`, `.flac`, `.aac`, `.aiff`, `.aif`, `.caf`

---

## Privacy, Performance & Packaging

### 12. Are my local videos uploaded anywhere?

`pi-media-lens` runs `ffprobe`, `ffmpeg`, and any local Whisper binary strictly on your machine. It never sends raw video or audio files to a third-party media service unless you explicitly configure `transcriptionProvider: "openai"`. Only the extracted PNG keyframe(s)/contact sheet and structured JSON timeline are returned to your active Pi session (which sends them to whichever LLM provider you chose in Pi).

### 13. Why does `pi-media-lens` have zero runtime npm dependencies?

Pi Coding Agent 1.12+ provides `@earendil-works/pi-*` and `typebox` directly from the host runtime. Declaring them only in `peerDependencies: "*"` (and shipping zero runtime `dependencies`) guarantees:

- Fast `pi install npm:pi-media-lens` with no bloat.
- Zero duplicate ESM module/registry warnings when Pi loads the extension.
- Minimal supply-chain surface area.

### 14. Where are settings stored, and how does project trust work?

- Global settings live in `~/.pi/agent/media-lens.json` (or `$PI_CODING_AGENT_DIR/media-lens.json`).
- Project-level overrides live in `.pi/media-lens.json` and are loaded **only when Pi marks the project as trusted**, preventing untrusted repositories from overriding `ffmpegPath` or transcription endpoints.
