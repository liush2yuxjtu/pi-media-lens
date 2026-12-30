import { execBinary } from "../src/media.ts";

/**
 * Generates a real 3.0s WebM fixture reproducing @supplefrog's earendil-works/pi#3200 case:
 * - 0.0s - 1.5s: red screen (320x180, 24fps)
 * - 1.5s - 3.0s: green screen (320x180, 24fps)
 * - 0.8s - 1.2s: 440Hz beep (BEFORE the visual flip at 1.5s)
 */
export async function createAudioBeforeVisualWebm(outputPath: string): Promise<void> {
  const res = await execBinary("ffmpeg", [
    "-hide_banner",
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=c=red:s=320x180:d=1.5:r=24",
    "-f",
    "lavfi",
    "-i",
    "color=c=green:s=320x180:d=1.5:r=24",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=48000:cl=mono:d=0.8",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=0.4",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=48000:cl=mono:d=1.8",
    "-filter_complex",
    "[0:v][1:v]concat=n=2:v=1:a=0[v];[2:a][3:a][4:a]concat=n=3:v=0:a=1[a]",
    "-map",
    "[v]",
    "-map",
    "[a]",
    "-c:v",
    "libvpx",
    "-b:v",
    "400k",
    "-c:a",
    "libopus",
    outputPath,
  ]);
  if (res.code !== 0) {
    throw new Error(`Failed to synthesize audio-before-visual WebM: ${res.stderr}`);
  }
}

/**
 * Generates a real 2.5s WebM fixture where the visual change happens BEFORE the sound:
 * - 0.0s - 0.7s: blue screen
 * - 0.7s - 2.5s: yellow screen
 * - 1.5s - 1.9s: 660Hz beep (AFTER the visual flip at 0.7s)
 */
export async function createVisualBeforeAudioWebm(outputPath: string): Promise<void> {
  const res = await execBinary("ffmpeg", [
    "-hide_banner",
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=c=blue:s=320x180:d=0.7:r=24",
    "-f",
    "lavfi",
    "-i",
    "color=c=yellow:s=320x180:d=1.8:r=24",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=48000:cl=mono:d=1.5",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=660:sample_rate=48000:duration=0.4",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=48000:cl=mono:d=0.6",
    "-filter_complex",
    "[0:v][1:v]concat=n=2:v=1:a=0[v];[2:a][3:a][4:a]concat=n=3:v=0:a=1[a]",
    "-map",
    "[v]",
    "-map",
    "[a]",
    "-c:v",
    "libvpx",
    "-b:v",
    "400k",
    "-c:a",
    "libopus",
    outputPath,
  ]);
  if (res.code !== 0) {
    throw new Error(`Failed to synthesize visual-before-audio WebM: ${res.stderr}`);
  }
}

/**
 * Generates a real 2.0s mono WAV file with a 520Hz tone at 0.5s - 0.9s.
 */
export async function createToneWav(outputPath: string): Promise<void> {
  const res = await execBinary("ffmpeg", [
    "-hide_banner",
    "-v",
    "error",
    "-y",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=16000:cl=mono:d=0.5",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=520:sample_rate=16000:duration=0.4",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=16000:cl=mono:d=1.1",
    "-filter_complex",
    "[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]",
    "-map",
    "[a]",
    "-c:a",
    "pcm_s16le",
    outputPath,
  ]);
  if (res.code !== 0) {
    throw new Error(`Failed to synthesize WAV fixture: ${res.stderr}`);
  }
}
