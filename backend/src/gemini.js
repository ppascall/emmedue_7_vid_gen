import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { DATA_DIR } from './paths.js';

// Gemini video generation (Gemini Omni Flash) through the Interactions REST API.
// The API key is only ever sent in the x-goog-api-key header, never in a URL or to the browser.
const API_BASE = (process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
const POLL_MS = Number(process.env.GEMINI_POLL_MS) || 5000;
const REQUEST_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_WAIT_MS = 20 * 60 * 1000;
const MAX_CLIP_BYTES = 200 * 1024 * 1024;
const PENDING = new Set(['in_progress', 'queued', 'running']);

export const CACHE_DIR = path.join(DATA_DIR, 'ai-cache');

const apiKey = () => (process.env.GEMINI_API_KEY || '').trim();
export const aiAvailable = () => apiKey() !== '';

// Gemini only renders 16:9 and 9:16; other formats (1:1) are cropped from the 16:9 clip like the simulation is.
export const aspectFor = ({ width, height }) => (height > width ? '9:16' : '16:9');

export function clipKey({ model, prompt, aspect, resolution, duration, variant }) {
  return crypto.createHash('sha256').update(JSON.stringify([model, prompt, aspect, resolution, duration, variant])).digest('hex').slice(0, 24);
}
const clipFile = (opts) => path.join(CACHE_DIR, `${clipKey(opts)}.mp4`);
export const clipCached = (opts) => fs.existsSync(clipFile(opts));

export const clipOptionsFor = (settings, format) => ({
  prompt: settings.aiPrompt,
  model: settings.aiModel,
  aspect: aspectFor(format),
  resolution: settings.aiResolution,
  duration: settings.aiDuration,
  variant: settings.aiVariant,
});

export class GeminiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const cancelled = () => Object.assign(new Error('cancelled'), { cancelled: true });

function anySignal(signals) {
  const ctrl = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      ctrl.abort(s.reason);
      break;
    }
    s.addEventListener('abort', () => ctrl.abort(s.reason), { once: true });
  }
  return ctrl.signal;
}

const requestSignal = (signal) => anySignal([AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...(signal ? [signal] : [])]);

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(cancelled());
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(cancelled());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function httpError(status, json, text) {
  const detail = String(json?.error?.message || text || '').replace(/\s+/g, ' ').slice(0, 300);
  const hint =
    status === 401 || status === 403 ? ' (check GEMINI_API_KEY and that your project may use this model)' : status === 429 ? ' (quota or rate limit reached, try again later)' : '';
  return new GeminiError(`Gemini API error ${status}${hint}${detail ? `: ${detail}` : ''}`, status);
}

async function call(method, route, body, signal) {
  const res = await fetch(`${API_BASE}${route}`, {
    method,
    headers: { 'x-goog-api-key': apiKey(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: requestSignal(signal),
  });
  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) throw httpError(res.status, json, text);
  return json;
}

// The video is inline base64 (`data`) or a Google-hosted `uri`, in steps[].content[] (REST) or `output_video` (SDK shape).
export function findVideo(interaction) {
  const candidates = [];
  if (interaction?.output_video) candidates.push(interaction.output_video);
  for (const step of interaction?.steps ?? []) {
    if (step?.type !== 'model_output') continue;
    for (const part of step.content ?? []) if (part?.type === 'video') candidates.push(part);
  }
  return candidates.find((c) => c?.data || c?.uri) ?? null;
}

async function readBody(res) {
  if (Number(res.headers.get('content-length')) > MAX_CLIP_BYTES) throw new GeminiError('the generated video is too large');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_CLIP_BYTES) throw new GeminiError('the generated video is too large');
  return buf;
}

async function waitForFile(id, signal) {
  const started = Date.now();
  while (Date.now() - started < MAX_WAIT_MS) {
    let file;
    try {
      file = await call('GET', `/files/${encodeURIComponent(id)}`, null, signal);
    } catch (e) {
      if (signal?.aborted) throw cancelled();
      return; // let the download below report the real problem
    }
    if (file.state === 'ACTIVE' || file.state === undefined) return;
    if (file.state === 'FAILED') throw new GeminiError('Gemini failed to process the generated video');
    await sleep(POLL_MS, signal);
  }
  throw new GeminiError('Gemini took too long to process the generated video');
}

async function downloadUri(uri, signal) {
  const url = new URL(uri);
  if (url.host !== new URL(API_BASE).host) throw new GeminiError('refusing to download the video from an unexpected host');
  const id = /\/files\/([^/:?#]+)/.exec(url.pathname)?.[1];
  if (id) await waitForFile(id, signal);

  let res = await fetch(url, { headers: { 'x-goog-api-key': apiKey() }, redirect: 'manual', signal: requestSignal(signal) });
  if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
    const next = new URL(res.headers.get('location'), url);
    if (next.protocol !== 'https:' && next.protocol !== url.protocol) throw new GeminiError('refusing an insecure redirect');
    res = await fetch(next, { signal: requestSignal(signal) }); // pre-signed target: never forward the key
  }
  if (!res.ok) throw httpError(res.status, {}, '');
  return readBody(res);
}

function failureReason(interaction) {
  const errors = (interaction.errors ?? []).map((e) => [e?.code, e?.message || JSON.stringify(e)].filter(Boolean).join(': ')).join('; ');
  const quota = (interaction.errors ?? []).some((e) => e?.code === 'RESOURCE_EXHAUSTED');
  const hint = quota ? ' - the quota of your Google project is exhausted or video generation is not enabled for it (it usually needs billing, see https://aistudio.google.com/usage)' : '';
  return (errors || `status ${interaction.status ?? 'unknown'}`) + hint;
}

/** Generates one clip and returns the mp4 bytes. */
export async function generateClip({ prompt, model, aspect, resolution, duration, signal, onStatus }) {
  const body = { model, input: prompt, response_format: { type: 'video', aspect_ratio: aspect, resolution, duration: `${duration}s` } };
  let id = null;
  try {
    let interaction;
    try {
      interaction = await call('POST', '/interactions', { ...body, background: true }, signal);
    } catch (e) {
      // Some models only run in the foreground: ask again without background mode.
      if (e.status !== 400 || !/background/i.test(e.message)) throw e;
      interaction = await call('POST', '/interactions', { ...body, store: false }, signal);
    }
    id = interaction.id ?? null;

    const started = Date.now();
    while (PENDING.has(interaction.status) && !findVideo(interaction)) {
      if (!id) throw new GeminiError('Gemini returned no interaction id to poll');
      if (Date.now() - started > MAX_WAIT_MS) throw new GeminiError('Gemini took too long to generate the clip');
      onStatus?.('waiting');
      await sleep(POLL_MS, signal);
      interaction = await call('GET', `/interactions/${encodeURIComponent(id)}`, null, signal);
    }

    const video = findVideo(interaction);
    if (!video) throw new GeminiError(`Gemini did not return a video (${failureReason(interaction)})`);

    onStatus?.('downloading');
    const bytes = video.data ? Buffer.from(video.data, 'base64') : await downloadUri(video.uri, signal);
    if (bytes.length > MAX_CLIP_BYTES) throw new GeminiError('the generated video is too large');
    if (bytes.length < 1024) throw new GeminiError('Gemini returned an empty video');
    return bytes;
  } catch (e) {
    if (signal?.aborted) {
      if (id) call('POST', `/interactions/${encodeURIComponent(id)}/cancel`, {}).catch(() => {});
      throw cancelled();
    }
    throw e;
  } finally {
    // The clip is cached locally; do not keep it on Google's side.
    if (id) call('DELETE', `/interactions/${encodeURIComponent(id)}`).catch(() => {});
  }
}

/** Returns the cached clip for these options, generating it first when needed. */
export async function ensureClip({ prompt, model, aspect, resolution, duration, variant, signal, onStatus }) {
  const file = clipFile({ prompt, model, aspect, resolution, duration, variant });
  if (fs.existsSync(file)) return { file, cached: true };
  const bytes = await generateClip({ prompt, model, aspect, resolution, duration, signal, onStatus });
  await fsp.mkdir(CACHE_DIR, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, bytes);
  await fsp.rename(tmp, file);
  return { file, cached: false };
}
