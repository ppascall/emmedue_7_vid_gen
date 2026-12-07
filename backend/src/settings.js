// Single source of truth for job settings: defaults, limits and validation.
// The frontend fetches /api/options so that it never duplicates these values.

import { DEFAULT_FONT, fontIds } from './fonts.js';

export const FORMATS = {
  '1280x720': { width: 1280, height: 720, label: '1280×720 (16:9)' },
  '1920x1080': { width: 1920, height: 1080, label: '1920×1080 (16:9, Full HD)' },
  '1080x1920': { width: 1080, height: 1920, label: '1080×1920 (9:16, vertical)' },
  '1080x1080': { width: 1080, height: 1080, label: '1080×1080 (1:1, square)' },
};

// `sim` is the length of the long side of the simulation grid; the result is cropped/scaled to the output format.
export const QUALITIES = {
  draft: { sim: 640, label: 'Draft (fastest)' },
  standard: { sim: 960, label: 'Standard' },
  high: { sim: 1280, label: 'High (original simulation size, slow on CPU)' },
};

export const COLOR_MODES = [
  { id: 10, label: 'emmedue7 (gold & cream)' },
  { id: 0, label: 'White on black' },
  { id: 1, label: 'Blue / orange / purple' },
  { id: 2, label: 'Icy blue' },
  { id: 3, label: 'Orange over purple' },
  { id: 4, label: 'Gold over dark green' },
  { id: 5, label: 'Neon inferno' },
  { id: 6, label: 'Pink / purple' },
  { id: 7, label: 'Inferno / arctic' },
  { id: 8, label: 'Yellow over blue' },
  { id: 9, label: 'Green' },
];

export const BACKGROUNDS = ['physarum', 'ai'];

// Gemini video output sizes (see README); 1080p is upscaled by the API.
export const AI_RESOLUTIONS = ['360p', '720p', '1080p'];
export const AI_DURATION = { min: 3, max: 15 };
export const MAX_AI_PROMPT_LENGTH = 4000;

export const POINT_COUNT = 22; // A..V

export const FPS = 30;

export const DEFAULTS = {
  title: '',
  text: '',

  // output
  format: '1280x720',
  quality: 'draft',
  seed: 1,

  // background: the physarum simulation or a looped AI clip from Gemini
  background: 'physarum',
  blur: 0, // gaussian blur of the background, in pixels at 720p (0 = off)
  aiPrompt: '', // empty = the prompt saved in ai-video.json
  aiModel: '', // empty = the model saved in ai-video.json
  aiDuration: 10, // seconds of the generated clip, which is looped to the video length
  aiResolution: '720p',
  aiVariant: 1, // changing it forces a new clip for the same prompt

  // visualizer
  colorMode: 10,
  penPoint: 21,
  bgPoint: 21,
  penSize: 0.3,
  motion: 1,
  speed: 1, // simulation steps per video frame (1 = slow & calm, 2 = original speed)
  waveEvery: 6, // seconds of video, 0 = off
  morphEvery: 0, // seconds of video, 0 = off
  density: 6, // particles per simulation pixel
  dim: 0.3, // 0 = untouched, 0.8 = very dark (helps text legibility)
  warmup: 400, // simulation steps before the first frame

  // text timing
  wordsPerSecond: 2.2,
  linesPerScreen: 6,
  lineDelay: 1.1,
  minScreenSeconds: 3,
  fadeIn: 0.9,
  fadeOut: 1.1,
  gap: 0.8,
  titleSeconds: 4.5,
  leadIn: 2,
  outro: 3,
  fontScale: 1,

  // text look
  bodyFont: DEFAULT_FONT,
  bodyColor: '#ede8ce',
  titleFont: DEFAULT_FONT,
  titleColor: '#c4b25e',
};

const RANGES = {
  seed: [0, 2 ** 31 - 1, true],
  blur: [0, 20],
  aiDuration: [AI_DURATION.min, AI_DURATION.max, true],
  aiVariant: [0, 1_000_000, true],
  colorMode: [0, 10, true],
  penPoint: [0, POINT_COUNT - 1, true],
  bgPoint: [0, POINT_COUNT - 1, true],
  penSize: [0.05, 1],
  motion: [0, 4],
  speed: [1, 4, true],
  waveEvery: [0, 120],
  morphEvery: [0, 300],
  density: [1, 8],
  dim: [0, 0.8],
  warmup: [0, 2000, true],
  wordsPerSecond: [0.5, 6],
  linesPerScreen: [1, 20, true],
  lineDelay: [0.1, 4],
  minScreenSeconds: [1, 30],
  fadeIn: [0.1, 3],
  fadeOut: [0.1, 3],
  gap: [0, 5],
  titleSeconds: [1, 20],
  leadIn: [0, 30],
  outro: [0, 30],
  fontScale: [0.5, 1.6],
};

export const MAX_TEXT_LENGTH = 200_000;
export const MODEL_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export class ValidationError extends Error {}

export function normalizeSettings(input = {}) {
  const s = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) {
    if (input[key] === undefined || input[key] === null || input[key] === '') continue;
    s[key] = input[key];
  }

  for (const key of ['title', 'text']) {
    if (typeof s[key] !== 'string') throw new ValidationError(`${key} must be a string`);
    s[key] = s[key].replace(/\r\n?/g, '\n');
  }
  s.title = s.title.trim().replace(/\s*\n\s*/g, ' ');
  if (s.text.length > MAX_TEXT_LENGTH) throw new ValidationError('text is too long');
  if (s.title.length > 200) throw new ValidationError('title is too long (max 200 characters)');

  if (!FORMATS[s.format]) throw new ValidationError(`unknown format ${s.format}`);
  if (!QUALITIES[s.quality]) throw new ValidationError(`unknown quality ${s.quality}`);
  if (!BACKGROUNDS.includes(s.background)) throw new ValidationError(`unknown background ${s.background}`);
  if (!AI_RESOLUTIONS.includes(s.aiResolution)) throw new ValidationError(`unknown AI resolution ${s.aiResolution}`);

  for (const key of ['aiPrompt', 'aiModel', 'bodyFont', 'titleFont', 'bodyColor', 'titleColor']) {
    if (typeof s[key] !== 'string') throw new ValidationError(`${key} must be a string`);
  }
  s.aiPrompt = s.aiPrompt.replace(/\r\n?/g, '\n').trim();
  if (s.aiPrompt.length > MAX_AI_PROMPT_LENGTH) throw new ValidationError(`AI prompt is too long (max ${MAX_AI_PROMPT_LENGTH} characters)`);
  if (s.aiModel && !MODEL_RE.test(s.aiModel)) throw new ValidationError('invalid AI model name');
  for (const key of ['bodyFont', 'titleFont']) {
    if (!fontIds.includes(s[key])) throw new ValidationError(`unknown font ${s[key]}`);
  }
  for (const key of ['bodyColor', 'titleColor']) {
    if (!COLOR_RE.test(s[key])) throw new ValidationError(`${key} must look like #c4b25e`);
    s[key] = s[key].toLowerCase();
  }

  for (const [key, [min, max, int]] of Object.entries(RANGES)) {
    const n = Number(s[key]);
    if (!Number.isFinite(n)) throw new ValidationError(`${key} must be a number`);
    s[key] = Math.min(max, Math.max(min, int ? Math.round(n) : n));
  }
  if (!COLOR_MODES.some((c) => c.id === s.colorMode)) throw new ValidationError('unknown color mode');
  return s;
}
