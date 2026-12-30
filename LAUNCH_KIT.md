# `pi-media-lens` Launch Kit (Drafts Only)

> **GUARDRAIL — DRAFTS ONLY. NEVER AUTO-POST.**
> Every draft below is prepared for human review and explicit approval **after** `main` and `dist/viral-seo-geo` are merged, `SEO_PACKAGE_PATCH.json` is applied to `package.json`, `https://github.com/liush2yuxjtu/pi-media-lens` is pushed public, `pi-media-lens` is published to npm, and `https://raw.githubusercontent.com/liush2yuxjtu/pi-media-lens/main/assets/preview.png` resolves with HTTP 200.

## Pre-Launch Verification Checklist

- [ ] Merge `dist/viral-seo-geo` + `main` and apply `SEO_PACKAGE_PATCH.json` to `package.json`
- [ ] Run test suite (`npm test`) and clean-room `npm pack` + `pi install <tarball>` verification
- [ ] Confirm no synthetic `.webm`/`.mp4` test fixtures are packed inside the npm tarball
- [ ] Push public GitHub repository: `https://github.com/liush2yuxjtu/pi-media-lens`
- [ ] Publish `pi-media-lens@0.1.0` to npm (`npm publish`)
- [ ] Verify `https://raw.githubusercontent.com/liush2yuxjtu/pi-media-lens/main/assets/preview.png` renders cleanly and appears on the Pi Package Gallery
- [ ] Obtain explicit human approval before posting any external item below

---

## 1. X / Twitter Drafts

### Option A: Single-Post Announcement (attach `assets/preview.png`)

```text
Your Playwright test fails and drops a .webm recording.
You want your coding agent to check whether the sound fired before or after the UI changed — without switching off Claude, Codex, or your local VLM.

Meet pi-media-lens: local ffmpeg timestamped keyframes + audio-onset timelines for ANY Pi model.

Zero vendor lock-in. Zero runtime npm deps.

pi install npm:pi-media-lens
https://github.com/liush2yuxjtu/pi-media-lens
```

### Option B: 4-Post Launch Thread

**Post 1 (attach `assets/preview.png`):**
```text
Built pi-media-lens for Pi Coding Agent: let ANY model — Claude, Codex, Gemini, or local VLMs — inspect local .webm, .mp4, and .m4a files with timestamped keyframes + audio-onset timelines.

Zero vendor lock-in. Runs 100% locally on ffmpeg/ffprobe.

pi install npm:pi-media-lens
```

**Post 2 (Origin story — verified primary evidence from `earendil-works/pi#3200`):**
```text
The spark was a real pain point in earendil-works/pi#3200:

A test produces a .webm mid-task, and the agent needs to check whether a sound came before or after a UI change — without every developer building ffmpeg glue from scratch or locking themselves into Gemini's video API.
```

**Post 3 (How it works):**
```text
Two entry points:
1) Inline @clip.webm in your prompt (leaves @src/app.ts untouched)
2) Mid-task inspect_media tool for files created after your prompt

Under the hood: ffprobe metadata + timestamped PNG contact sheet + ffmpeg silencedetect/RMS audio-onset intervals paired with visual change deltas (audioVisualSync).
```

**Post 4 (Hygiene & CTA):**
```text
- Works offline with just ffmpeg + ffprobe
- Optional local Whisper (whisper-cli / whisper / mlx_whisper) — degrades cleanly if absent
- 0 runtime npm dependencies (Pi host packages in peerDependencies only)
- MIT licensed

Try once: pi -e npm:pi-media-lens
Repo: https://github.com/liush2yuxjtu/pi-media-lens
```

---

## 2. Show HN Draft

**Title (75 chars):**
```text
Show HN: Pi-media-lens – Local ffmpeg video/audio analyzer for any Pi model
```

**URL:**
```text
https://github.com/liush2yuxjtu/pi-media-lens
```

**First Comment (Author Context):**
```text
Hi HN,

I built pi-media-lens, an MIT-licensed extension for Pi Coding Agent that lets any vision-capable model (Claude, Codex, Gemini, or local VLMs) inspect local video and audio files (.webm, .mp4, .mov, .m4a, .wav) using local ffmpeg/ffprobe — without uploading raw video to a provider-specific media API.

Why I built it:
In earendil-works/pi#3200, a developer described a concrete debugging workflow: an automated test produces a .webm file mid-task, and the agent needs to check whether a sound played before or after a UI change. Existing Pi packages either locked you into the Gemini API (pi-gemini-multimodal) or handled voice-to-text input (@earendil-works/pi-voice), leaving Claude/Codex/local-VLM users writing ad-hoc ffmpeg shell commands from scratch.

How it works:
- Registers an `inspect_media` tool for mid-task inspection and hooks Pi's `input` event so `@clip.webm` mentions work inline (while ignoring normal `@code.ts` references and email addresses).
- Runs `ffprobe` for exact stream metadata (duration, codecs, resolution, FPS, audio channels).
- Extracts a timestamp-labeled PNG contact sheet (or individual keyframes, with `startSec`/`endSec` windowing to zoom into a specific failure moment) and returns standard Pi `image/png` blocks.
- Runs `ffmpeg` `silencedetect` + RMS energy bucketing alongside frame-to-frame visual delta detection to emit a structured `audioVisualSync` timeline (`firstAudioOnsetSec`, `firstVisualChangeSec`, `deltaSec`, and ordering such as `audio_before_visual`).
- Optionally detects local `whisper-cli`, `whisper`, or `mlx_whisper` if installed on PATH, and degrades cleanly to `status: "unavailable"` when absent so core analysis needs only `ffmpeg` and `ffprobe`.
- Ships with zero runtime npm dependencies; Pi host packages live only in `peerDependencies: "*"`.

Trade-offs / limitations:
- Because it uses sampled keyframes rather than native video tokenization, very brief single-frame UI flickers require narrowing `startSec`/`endSec` and raising `fps`/`maxFrames`.
- Audio-onset detection measures energy/silence transitions rather than semantic sound classification unless paired with a local Whisper backend for speech.
- Requires local `ffmpeg` and `ffprobe` binaries.

Install: `pi install npm:pi-media-lens` (or test once with `pi -e npm:pi-media-lens`).

Happy to answer questions on the ffmpeg pipeline, contact-sheet token trade-offs, or Pi extension packaging.
```

---

## 3. Reddit Drafts

### 3A. `r/ClaudeAI`

**Title:**
```text
Built a zero-dependency local ffmpeg extension so Claude in Pi can inspect .webm/.mp4 recordings and audio-vs-UI timing
```

**Body:**
````markdown
If you use Claude inside Pi Coding Agent and hit the "can't attach a `.webm` or `.mp4` recording" wall while debugging frontend tests or screen captures, I built an open-source extension called **pi-media-lens** (`MIT`, 0 runtime npm deps).

Instead of switching models or uploading raw recordings to a third-party video API, it processes media locally with `ffmpeg` / `ffprobe` and gives Claude what it already reads cleanly:

- **Timestamped PNG contact sheet (or individual keyframes)** with optional `startSec`/`endSec` zoom windows so you don't burn vision tokens on an entire recording.
- **Synced audio-onset timeline (`silencedetect` + RMS energy)** paired with frame-to-frame visual change timestamps, so Claude can check questions like *"did the notification chime fire before or after the UI turned green?"*
- **Two workflows:** mention `@recording.webm` directly in your prompt, or let Claude call the `inspect_media` tool on a `.webm` generated mid-task by a test runner.
- **Optional local Whisper** (`whisper-cli`, `whisper`, `mlx_whisper`) — core visual + audio-onset inspection needs only `ffmpeg` and `ffprobe`.

Install:
```bash
pi install npm:pi-media-lens
```

Or try it for one session without touching settings:
```bash
pi -e npm:pi-media-lens
```

Repo & preview: https://github.com/liush2yuxjtu/pi-media-lens

Curious what media debugging cases people hit most with Claude (Playwright failures, mobile emulator captures, Loom/bug videos, or voice notes)?
````

### 3B. `r/Playwright`

**Title:**
```text
Letting coding agents debug Playwright .webm failures locally (timestamped keyframes + audio-before-UI timing via ffmpeg)
```

**Body:**
```markdown
One annoying gap when pairing Playwright's `video: "retain-on-failure"` `.webm` artifacts with AI coding agents is timing bugs — for example, verifying whether an audio cue fired before or after a UI state change, or pinpointing the exact second a toast disappeared.

Most coding models (Claude, Codex, local VLMs) don't accept raw `.webm` files, so I put together an open-source Pi Coding Agent extension (**pi-media-lens**) that runs `ffprobe` + `ffmpeg` locally:

1. **Mid-task inspection (`inspect_media` tool):** After the agent runs Playwright and finds `test-results/.../video.webm`, it extracts a timestamped contact sheet PNG and exact `ffprobe` metadata.
2. **Audio-onset vs. UI-change sync:** Uses `ffmpeg` `silencedetect` + RMS energy windows alongside visual-change timestamps to compute `firstAudioOnsetSec`, `firstVisualChangeSec`, and `deltaSec` (e.g., audio onset at `0.80s` vs. UI flip at `1.50s` -> `-0.70s`, `audio_before_visual`).
3. **Windowed zoom:** If a 30-second E2E test only breaks around second 18, the agent can re-inspect `startSec: 17, endSec: 20, maxFrames: 12` to get dense frame coverage right around the flake.

Everything stays local (just `ffmpeg` + `ffprobe`, zero runtime npm dependencies, MIT license).

GitHub: https://github.com/liush2yuxjtu/pi-media-lens  
Install in Pi: `pi install npm:pi-media-lens`

Feedback welcome — especially around Playwright trace/video combos or noisy browser audio edge cases.
```

### 3C. `r/LocalLLaMA`

**Title:**
```text
pi-media-lens: Let local VLMs inspect .webm/.mp4/.m4a files offline via local ffmpeg keyframe contact sheets + audio-onset timelines
```

**Body:**
```markdown
Sharing a lightweight MIT tool I built for Pi Coding Agent: **pi-media-lens** — a local-first, provider-agnostic video & audio analyzer designed to work cleanly with local VLMs (as well as Claude, Codex, and Gemini).

Why it works well with local VLMs:
- **Token-efficient contact sheets by default:** Packs timestamped keyframes into a single configurable PNG grid (`defaultMaxFrames: 8`, `defaultTileWidth: 320`) instead of flooding context with dozens of full-res images.
- **Deterministic audio-onset timelines without extra neural models:** Uses `ffmpeg` `silencedetect` + RMS energy buckets + frame-to-frame visual change scores to give the VLM exact timestamps (`firstAudioOnsetSec`, `firstVisualChangeSec`, `deltaSec`).
- **Pluggable local speech-to-text:** Auto-detects `whisper-cli` (whisper.cpp), `whisper`, or `mlx_whisper` on PATH if you want transcripts, and skips cleanly if none is installed.
- **100% local media processing, 0 runtime npm dependencies.**

Install in Pi: `pi install npm:pi-media-lens` (or one-shot `pi -e npm:pi-media-lens`)  
Repo: https://github.com/liush2yuxjtu/pi-media-lens

If you run local VLMs for UI/test debugging, I'd love feedback on ideal contact-sheet tile sizes and frame counts for models like Qwen-VL / InternVL / Pixtral.
```

---

## 4. GitHub Release Notes (`v0.1.0`)

````markdown
# pi-media-lens v0.1.0

**Let ANY Pi Coding Agent model — Claude, Codex, Gemini, or local VLMs — inspect local `.webm`, `.mp4`, and `.m4a` files with timestamped keyframes + audio-onset timelines. Zero vendor lock-in.**

![pi-media-lens preview](https://raw.githubusercontent.com/liush2yuxjtu/pi-media-lens/main/assets/preview.png)

## Install

```bash
pi install npm:pi-media-lens
```

Or try it for a single session:

```bash
pi -e npm:pi-media-lens
```

## Highlights

- **Provider-agnostic local pipeline (`ffmpeg` / `ffprobe`):** Works with Claude, Codex, Gemini, and local VLMs using standard Pi `image/png` content blocks and structured JSON timelines.
- **Mid-task `inspect_media` tool:** Read-only local tool for inspecting videos and audio files produced during an agent run (such as Playwright `.webm` test captures) with windowing (`startSec`, `endSec`), `fps`, `maxFrames`, `frameMode` (`contact_sheet | keyframes | both`), and `silenceThresholdDb`.
- **Synced audio-onset vs. visual-change detection (`audioVisualSync`):** Combines `ffmpeg` `silencedetect` + RMS energy buckets with frame-to-frame visual change detection so agents can verify whether a sound occurred before or after a UI transition.
- **Safe `@file` prompt hook (`input` event):** Inline `@clip.webm`, `@demo.mp4`, or `@note.m4a` mentions (including quoted paths) work automatically while ignoring normal code references (`@src/app.ts`) and email addresses.
- **Slash commands (`/media-lens`):** `/media-lens doctor`, `/media-lens inspect <file>`, and `/media-lens config [show | set <key> <value> | reset]` (`~/.pi/agent/media-lens.json` + trusted project `.pi/media-lens.json`).
- **Optional pluggable transcription:** Auto-detects `whisper-cli`, `whisper`, `mlx_whisper`, or an optional OpenAI-compatible API, and degrades cleanly when absent.
- **Zero runtime npm dependencies:** All Pi host packages declared strictly in `peerDependencies: "*"` for clean Pi 1.12+ loading.

## Requirements

- Local `ffmpeg` and `ffprobe` on `PATH` (check via `/media-lens doctor`).
- Node.js `>= 20.0.0` and Pi Coding Agent `1.12+`.
````

---

## 5. Value-First Engineering Comment Draft for `earendil-works/pi#3200`

> **Target issue:** `https://github.com/earendil-works/pi/issues/3200`  
> **Tone note:** Respectful, transparent disclosure, zero hard sell, directly helps `@supplefrog` and `@justahuman1` without dismissing native core RPC support.

```markdown
Disclosure: I built a small open-source extension for this workflow (`pi-media-lens`, MIT, zero runtime npm deps) after reading @supplefrog's WebM test-timing case and @justahuman1's point about not wanting to rebuild media tooling from scratch.

Native video/audio forwarding in Pi's prompt RPC still makes total sense for providers that ingest raw video/audio natively. For the mid-task case @supplefrog described — where a test produces a local `.webm` after the prompt and the agent needs to check whether a sound happened before or after a UI change (including on Claude, Codex, or local VLMs that only accept images) — a local `ffmpeg`/`ffprobe` extension works well today without waiting on provider-specific video APIs:

1. **`inspect_media` tool (mid-task) + `@clip.webm` `input` hook:** Runs `ffprobe` for exact stream metadata, extracts a timestamped PNG contact sheet (with optional `startSec`/`endSec` windowing), and returns standard Pi `image/png` content blocks.
2. **Audio-onset vs. visual-change sync (`audioVisualSync`):** Pairs `ffmpeg` `silencedetect` + RMS energy intervals with frame-to-frame visual delta timestamps on the same clock, emitting `firstAudioOnsetSec`, `firstVisualChangeSec`, `deltaSec`, and ordering (`audio_before_visual` vs `visual_before_audio`).
3. **Graceful degradation:** Core visual + audio-onset checks only require local `ffmpeg`/`ffprobe`. Optional local `whisper-cli` / `whisper` / `mlx_whisper` is auto-detected if present and cleanly skipped if absent.

If it's helpful as a drop-in workaround or reference implementation:
- Repo: https://github.com/liush2yuxjtu/pi-media-lens
- One-shot test: `pi -e npm:pi-media-lens` (or `pi install npm:pi-media-lens`)
- Health check inside Pi: `/media-lens doctor`

Trade-off to keep in mind: sampled keyframes + acoustic onset detection won't replace native video tokenization for dense 60fps motion or non-speech sound classification, though narrowing `startSec`/`endSec` covers most Playwright/UI timing assertions cleanly. Happy to share notes if any of the `audioVisualSync` or contact-sheet patterns are useful for core discussion here.
```
