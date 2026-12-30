export type MediaKind = "video" | "audio";

export type FrameMode = "contact_sheet" | "keyframes" | "both";

export type TranscriptionProviderSetting =
  | "auto"
  | "whisper-cli"
  | "whisper"
  | "mlx_whisper"
  | "openai"
  | "none";

export interface VideoStreamInfo {
  codec: string;
  width: number;
  height: number;
  fps: number | null;
  pixelFormat: string | null;
  durationSec: number | null;
}

export interface AudioStreamInfo {
  codec: string;
  sampleRate: number | null;
  channels: number | null;
  channelLayout: string | null;
  bitRate: number | null;
  durationSec: number | null;
}

export interface MediaMetadata {
  path: string;
  fileName: string;
  kind: MediaKind;
  sizeBytes: number;
  containerFormat: string;
  containerLongName: string | null;
  durationSec: number;
  bitRate: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
  streamsCount: number;
  video: VideoStreamInfo | null;
  audio: AudioStreamInfo | null;
}

export interface AudioEvent {
  startSec: number;
  endSec: number;
  durationSec: number;
  peakDb: number | null;
  rmsDb: number | null;
  kind: "audio_activity" | "audio_spike";
  label: string;
}

export interface AudioEnergyBucket {
  startSec: number;
  endSec: number;
  rmsDb: number;
  peakDb: number;
  active: boolean;
}

export interface AudioAnalysis {
  meanVolumeDb: number | null;
  maxVolumeDb: number | null;
  noiseThresholdDb: number;
  minSilenceSec: number;
  events: AudioEvent[];
  energyProfile: AudioEnergyBucket[];
  method: "silencedetect+rms" | "silencedetect" | "rms" | "none";
}

export interface ExtractedFrame {
  index: number;
  timestampSec: number;
  width: number;
  height: number;
  dominantHex: string;
  audioActive: boolean;
  filePath?: string;
  base64?: string;
}

export interface VisualChangeEvent {
  timestampSec: number;
  prevTimestampSec: number;
  score: number;
  beforeHex: string;
  afterHex: string;
  summary: string;
}

export interface ContactSheetArtifact {
  width: number;
  height: number;
  cols: number;
  rows: number;
  tileWidth: number;
  tileHeight: number;
  renderer: "bitmap_contact_sheet" | "ffmpeg_drawtext_tile" | "ffmpeg_tile";
  filePath?: string;
  base64: string;
}

export interface AudioVisualSyncSummary {
  firstAudioOnsetSec: number | null;
  firstVisualChangeSec: number | null;
  deltaSec: number | null;
  ordering: "audio_before_visual" | "visual_before_audio" | "simultaneous" | "insufficient_events";
  summary: string;
}

export interface TimelineEvent {
  timestampSec: number;
  endSec?: number;
  type: "frame" | "audio_onset" | "audio_offset" | "visual_change" | "transcript";
  summary: string;
  details?: Record<string, unknown>;
}

export interface TranscriptSegment {
  startSec: number;
  endSec: number;
  text: string;
}

export interface TranscriptionResult {
  status: "ok" | "unavailable" | "skipped" | "error";
  provider: string | null;
  text: string | null;
  segments?: TranscriptSegment[];
  message: string;
}

export interface MediaLensConfig {
  defaultMaxFrames: number;
  defaultFps: number | null;
  defaultFrameMode: FrameMode;
  defaultTileWidth: number;
  detectAudioEvents: boolean;
  silenceThresholdDb: number;
  minSilenceSec: number;
  autoHookAtMentions: boolean;
  autoTranscribeAudio: boolean;
  transcriptionProvider: TranscriptionProviderSetting;
  whisperModelPath: string | null;
  transcriptionApiUrl: string | null;
  transcriptionApiKeyEnv: string;
  transcriptionModel: string;
  ffmpegPath: string;
  ffprobePath: string;
}

export interface InspectMediaOptions {
  path: string;
  cwd?: string;
  fps?: number;
  maxFrames?: number;
  startSec?: number;
  endSec?: number;
  detectAudioEvents?: boolean;
  silenceThresholdDb?: number;
  minSilenceSec?: number;
  transcribe?: boolean;
  frameMode?: FrameMode;
  tileWidth?: number;
  saveArtifactsDir?: string;
  signal?: AbortSignal;
}

export interface InspectMediaResult {
  metadata: MediaMetadata;
  window: {
    startSec: number;
    endSec: number;
    durationSec: number;
    requestedFps: number | null;
    effectiveFps: number | null;
    maxFrames: number;
  };
  frames: ExtractedFrame[];
  contactSheet: ContactSheetArtifact | null;
  visualChanges: VisualChangeEvent[];
  audio: AudioAnalysis | null;
  audioVisualSync: AudioVisualSyncSummary | null;
  timeline: TimelineEvent[];
  transcription: TranscriptionResult;
  warnings: string[];
}

export interface DoctorBinaryCheck {
  available: boolean;
  path: string | null;
  version: string | null;
}

export interface DoctorFfmpegCheck extends DoctorBinaryCheck {
  hasDrawtext: boolean;
  hasTile: boolean;
  hasSilencedetect: boolean;
  hasVolumedetect: boolean;
}

export interface DoctorTranscriberCheck {
  name: string;
  available: boolean;
  path: string | null;
  note: string;
}

export interface DoctorReport {
  ffmpeg: DoctorFfmpegCheck;
  ffprobe: DoctorBinaryCheck;
  transcribers: DoctorTranscriberCheck[];
  ready: boolean;
  summary: string;
}
