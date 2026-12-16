export type ExtractionMethod =
  | 'yt-dlp'
  | 'html-dom'
  | 'hls-m3u8'
  | 'dash-mpd'
  | 'ffprobe-direct'
  | 'browser-nav'
  | 'gemini-ai';

export type GeminiProfileId =
  | 'gemini-4-hydrogen'
  | 'gemini-4-neon'
  | 'gemini-4-carbon'
  | 'gemini-3.5-flash-lite'
  | 'gemini-flash-latest'
  | 'gemini-flash-lite-latest';

export interface GeminiModelOption {
  id: GeminiProfileId;
  label: string;
  sdkModel: string;
  paid: boolean;
  isDefault?: boolean;
  description: string;
}

export interface AppSettings {
  selectedModel: GeminiProfileId;
  parallelAiDebate: boolean;
  autoCacheToPhone: boolean;
  autoSaveToDevice: boolean;
  preferredQuality: 'best' | '1080p' | '720p' | 'audio';
}

export interface ExtractedFormat {
  id: string;
  label: string;
  ext: string;
  resolution?: string;
  width?: number;
  height?: number;
  fps?: number;
  vcodec?: string;
  acodec?: string;
  filesizeBytes?: number;
  bitrateKbps?: number;
  hasVideo: boolean;
  hasAudio: boolean;
  isManifest?: boolean;
  protocol?: string;
  downloadUrl: string;
  method: ExtractionMethod;
  formatId?: string;
  headers?: Record<string, string>;
}

export interface ExtractionTraceStep {
  engine: ExtractionMethod;
  status: 'ok' | 'empty' | 'error';
  detail: string;
  durationMs: number;
}

export interface ExtractionResult {
  sourceUrl: string;
  canonicalUrl: string;
  title: string;
  uploader?: string;
  platform?: string;
  durationSeconds?: number;
  thumbnailUrl?: string;
  description?: string;
  aiConsensus?: string;
  formats: ExtractedFormat[];
  trace: ExtractionTraceStep[];
  extractedAt: string;
}

export type JobStatus =
  | 'analyzing'
  | 'queued'
  | 'downloading'
  | 'processing'
  | 'ready'
  | 'cached'
  | 'error';

export interface DownloadJob {
  id: string;
  sourceUrl: string;
  title: string;
  filename: string;
  ext: string;
  method: ExtractionMethod;
  status: JobStatus;
  activeStage?: string;
  progress: number;
  speedText?: string;
  etaText?: string;
  bytesDownloaded?: number;
  totalBytes?: number;
  durationSeconds?: number;
  platform?: string;
  thumbnailUrl?: string;
  hasServerFile?: boolean;
  cachedLocally?: boolean;
  expiresAt?: string;
  error?: string;
  logs: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ServerCapabilities {
  ytDlp: { available: boolean; version?: string };
  ffmpeg: { available: boolean; version?: string };
  ffprobe: { available: boolean; version?: string };
  browserEngine?: { available: boolean; engine?: string };
  geminiAi: { configured: boolean; models: GeminiModelOption[] };
}
