<img src="assets/icon.svg" width="64" height="64" alt="">

# pi-media-lens

Provider-agnostic local video & audio analyzer for [Pi Coding Agent](https://pi.dev) using local `ffmpeg` and `ffprobe` — works with **Claude, Codex/OpenAI, Gemini, and local vision models** with zero runtime npm dependencies.

Built to solve [earendil-works/pi#3200](https://github.com/earendil-works/pi/issues/3200) (local `.webm`/`.mp4`/audio inspection and verifying whether a sound happened before or after a UI change) without locking you to a single cloud video API.

## Features

- **`inspect_media` tool**:
  - Exact `ffprobe` metadata (duration, container, codecs, resolution, FPS, sample rate, channels).
  - Timestamp-labeled contact sheet PNG (`#1 0.00s`, `#2 0.50s`, `[SND]`, `[CHG]` badges + bottom audio/visual timeline strip) and/or individual keyframes returned as standard Pi `{ type: "image", mimeType: "image/png", data }` blocks.
  - Pure-TypeScript bitmap contact-sheet renderer (`node:zlib`) — works reliably even on Homebrew or minimal Linux `ffmpeg` builds compiled without `drawtext`/`libfreetype`.
  - **Audio-visual sync & event timeline**: combines `ffmpeg` `silencedetect`, `volumedetect`, 50ms PCM RMS energy windows, and visual frame-change detection to report exact sound onset/offset timestamps and whether audio occurred before or after a visual UI change.
  - **Optional pluggable transcription**: auto-detects local `whisper-cli`, `whisper`, or `mlx_whisper` on `PATH` (or an opt-in OpenAI-compatible API endpoint) and degrades cleanly with `unavailable (install whisper-cli or configure provider)` when absent.
- **Safe `@file` prompt hook (`input` event)**:
  - Mention `@recording.webm`, `@demo.mp4`, `@voice.m4a`, or `@"clip with spaces.wav"` directly in your Pi prompt.
  - Leaves normal code references (`@src/app.ts`) and email addresses completely untouched.
  - Automatically attaches the timestamped contact sheet PNG and structured audio-visual timeline context.
- **`/media-lens` command**:
  - `/media-lens doctor` — verify `ffmpeg`, `ffprobe`, filters, and optional transcribers.
  - `/media-lens inspect <file>` — run local inspection and save a contact sheet PNG.
  - `/media-lens config [show | set <key> <value> | reset]` — inspect or persist configuration.

## Requirements

- Pi Coding Agent `1.12.0+`
- `ffmpeg` and `ffprobe` installed on `PATH` (e.g. `brew install ffmpeg` or `apt install ffmpeg`)
- Optional for speech-to-text: `whisper-cli` (with `WHISPER_MODEL_PATH`), `whisper`, `mlx_whisper`, or an opt-in OpenAI-compatible transcription endpoint

## Install

```bash
pi install npm:pi-media-lens
```

Or try for a single session:

```bash
pi -e npm:pi-media-lens
```

## Usage

### 1. Ask directly with `@file` in a prompt

```text
Did the notification beep play before or after the modal turned green? @test-results/checkout.webm
```

### 2. Let the agent call `inspect_media` mid-task

When an automated test generates a `.webm`, `.mp4`, or `.wav` artifact, the model can call:

```json
{
  "path": "test-results/ui-test.webm",
  "fps": 2,
  "maxFrames": 8,
  "detectAudioEvents": true,
  "transcribe": false
}
```

### 3. Diagnostics & configuration

```text
/media-lens doctor
/media-lens inspect test-results/ui-test.webm
/media-lens config
/media-lens config set defaultMaxFrames 12
```

## Development & Verification

```bash
npm test
```

The test suite synthesizes real `.webm` (`libvpx` + `libopus`) and `.wav` fixtures in an OS temporary directory using local `ffmpeg`, verifies exact `ffprobe` metadata, validates PNG contact sheets and keyframes, and asserts both audio-before-visual and visual-before-audio sync detection.

## License

MIT
