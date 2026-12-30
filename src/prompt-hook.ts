import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, resolve } from "node:path";
import type { MediaKind } from "./types.ts";

export const VIDEO_EXTENSIONS = new Set([
  ".webm",
  ".mp4",
  ".mov",
  ".mkv",
  ".avi",
  ".m4v",
  ".ogv",
  ".wmv",
  ".flv",
]);

export const AUDIO_EXTENSIONS = new Set([
  ".m4a",
  ".wav",
  ".mp3",
  ".ogg",
  ".opus",
  ".flac",
  ".aac",
  ".aiff",
  ".aif",
  ".caf",
]);

export const SUPPORTED_MEDIA_EXTENSIONS = new Set([...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS]);

export function classifyMediaExtension(filePath: string): MediaKind | null {
  const ext = extname(filePath).toLowerCase();
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  if (AUDIO_EXTENSIONS.has(ext)) return "audio";
  return null;
}

export function isSupportedMediaPath(filePath: string): boolean {
  return classifyMediaExtension(filePath) !== null;
}

export function expandAndResolvePath(rawPath: string, cwd: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/")) {
    return resolve(homedir(), trimmed.slice(2));
  }
  return resolve(cwd, trimmed);
}

export interface ParsedMediaMention {
  rawToken: string;
  rawPath: string;
  resolvedPath: string;
  kind: MediaKind;
}

const TRAILING_PUNCTUATION_RE = /[.,;:!?)]+$/;

/**
 * Finds `@file` media mentions in a prompt without affecting normal code references like `@src/app.ts`
 * or email addresses like `dev@example.com`. Only returns mentions whose target file exists on disk.
 */
export function extractExistingMediaMentions(text: string, cwd: string, maxItems = 3): ParsedMediaMention[] {
  const results: ParsedMediaMention[] = [];
  const seen = new Set<string>();

  // Match @ followed by either a quoted path or a non-whitespace token, preceded by start/whitespace/open-bracket.
  const tokenRe = /(^|[\s(\[{])@(?:"([^"]+)"|'([^']+)'|([^\s"'<>]+))/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(text)) !== null) {
    const quotedDouble = match[2];
    const quotedSingle = match[3];
    const bare = match[4];

    let candidatePath = quotedDouble ?? quotedSingle ?? bare ?? "";
    if (!candidatePath) continue;

    // Strip trailing sentence punctuation only on unquoted tokens when needed.
    if (bare !== undefined) {
      let cleaned = candidatePath;
      while (cleaned.length > 0 && !isSupportedMediaPath(cleaned) && TRAILING_PUNCTUATION_RE.test(cleaned)) {
        cleaned = cleaned.replace(TRAILING_PUNCTUATION_RE, "");
      }
      candidatePath = cleaned;
    }

    const kind = classifyMediaExtension(candidatePath);
    if (!kind) continue;

    const resolvedPath = expandAndResolvePath(candidatePath, cwd);
    if (seen.has(resolvedPath)) continue;

    try {
      if (!existsSync(resolvedPath) || !statSync(resolvedPath).isFile()) {
        continue;
      }
    } catch {
      continue;
    }

    seen.add(resolvedPath);
    results.push({
      rawToken: match[0].slice(match[1].length),
      rawPath: candidatePath,
      resolvedPath,
      kind,
    });

    if (results.length >= maxItems) break;
  }

  return results;
}
