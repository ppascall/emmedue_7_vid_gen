export interface Settings {
  title: string;
  text: string;
  format: string;
  quality: string;
  seed: number;
  background: 'physarum' | 'ai';
  blur: number;
  aiPrompt: string;
  aiModel: string;
  aiDuration: number;
  aiResolution: string;
  aiVariant: number;
  colorMode: number;
  penPoint: number;
  bgPoint: number;
  penSize: number;
  motion: number;
  speed: number;
  waveEvery: number;
  morphEvery: number;
  density: number;
  dim: number;
  warmup: number;
  wordsPerSecond: number;
  linesPerScreen: number;
  lineDelay: number;
  minScreenSeconds: number;
  fadeIn: number;
  fadeOut: number;
  gap: number;
  titleSeconds: number;
  leadIn: number;
  outro: number;
  fontScale: number;
  bodyFont: string;
  bodyColor: string;
  titleFont: string;
  titleColor: string;
}

export interface FontOption {
  id: string;
  label: string;
  kind: 'sans-serif' | 'serif';
}

export interface AiConfig {
  model: string;
  prompt: string;
}

export interface Options {
  defaults: Settings;
  formats: { id: string; label: string }[];
  qualities: { id: string; label: string }[];
  colorModes: { id: number; label: string }[];
  fonts: FontOption[];
  ai: { available: boolean; resolutions: string[]; minDuration: number; maxDuration: number };
  pointCount: number;
  fps: number;
  cpus: number;
}

export interface PlanScreen {
  kind: 'title' | 'body';
  start: number;
  end: number;
  lines: string[];
}

export interface Plan {
  duration: number;
  textEnd: number;
  stretch: number;
  words: number;
  screens: PlanScreen[];
  frames: number;
  simulation: { width: number; height: number; particles: number; steps: number } | null;
  ai: { cached: boolean } | null;
  estimatedRenderSeconds: number;
}

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface Job {
  id: string;
  kind: 'video' | 'preview';
  status: JobStatus;
  stage: 'ai' | 'render' | null;
  progress: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  title: string;
  duration: number;
  frames: number;
  hasAudio: boolean;
  audioName: string | null;
}
