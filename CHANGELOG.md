# Changelog

All notable changes to `pi-media-lens` are documented in this file.

## [0.1.0] - 2026-12-30

### Added
- Provider-agnostic local video and audio inspection tool (`inspect_media`) powered by `ffmpeg` and `ffprobe` with zero runtime npm dependencies.
- Timestamp-labeled contact sheet PNG compositor (pure TypeScript + `node:zlib`, works even on `ffmpeg` builds compiled without `drawtext`/`libfreetype`) plus optional individual keyframe PNG extraction.
- Audio-visual event timeline combining `ffmpeg` `silencedetect`, `volumedetect`, 50ms PCM RMS energy windows, and visual frame change detection to answer exact audio-before/after-UI timing questions (such as WebM test recordings).
- Pluggable optional speech transcription supporting local `whisper-cli`, `whisper`, `mlx_whisper`, or configured OpenAI-compatible endpoints, with clean graceful degradation when no transcriber is installed.
- Safe `@file` prompt hook (`input` event) that intercepts local `.webm`, `.mp4`, `.mov`, `.m4a`, `.wav`, `.mp3` (and related media) mentions, attaches timestamped frames and structured timeline context, and leaves code references such as `@app.ts` untouched.
- `/media-lens` command with `doctor`, `inspect <file>`, and `config` subcommands.
