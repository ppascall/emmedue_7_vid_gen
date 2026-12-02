import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

import { buildAss } from './ass.js';
import { buildPlan } from './plan.js';
import { FORMATS, FPS, QUALITIES } from './settings.js';

const RENDERER_BIN = process.env.RENDERER_BIN || path.resolve('../renderer/build/physarum-render');
const RENDERER_SHADERS = process.env.RENDERER_SHADERS || path.resolve('../renderer/shaders');
const FFMPEG = process.env.FFMPEG_BIN || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_BIN || 'ffprobe';
const FONTS_DIR = process.env.FONTS_DIR || '/usr/share/fonts';

export const PREVIEW_SECONDS = 6;
const PREVIEW_LONG_SIDE = 640;

const ceil32 = (n) => Math.ceil(n / 32) * 32;

export function geometry(settings, { preview = false } = {}) {
  const fmt = FORMATS[settings.format];
  let outW = fmt.width;
  let outH = fmt.height;
  if (preview) {
    const k = PREVIEW_LONG_SIDE / Math.max(outW, outH);
    outW = Math.round((outW * k) / 2) * 2;
    outH = Math.round((outH * k) / 2) * 2;
  }
  const long = QUALITIES[preview ? 'draft' : settings.quality].sim;
  const aspect = fmt.width / fmt.height;
  let simW;
  let simH;
  if (aspect >= 1) {
    simW = ceil32(long);
    simH = ceil32(long / aspect);
  } else {
    simH = ceil32(long);
    simW = ceil32(long * aspect);
  }
  return { outW, outH, simW, simH, aspect };
}

export function renderParams(settings, plan, { preview = false } = {}) {
  const duration = preview ? Math.min(plan.duration, PREVIEW_SECONDS) : plan.duration;
  const frames = Math.max(1, Math.ceil(duration * FPS));
  const g = geometry(settings, { preview });
  const particles = Math.round(g.simW * g.simH * settings.density);
  const warmup = preview ? Math.min(settings.warmup, 250) : settings.warmup;
  return { ...g, duration, frames, particles, warmup, steps: warmup + frames * settings.speed };
}

// Rough cost model (seconds per simulation step on an 8-core CPU, Mesa llvmpipe), calibrated at runtime.
let calibration = 1;
export function setCalibration(v) {
  if (Number.isFinite(v) && v > 0.05 && v < 50) calibration = v;
}
export function getCalibration() {
  return calibration;
}
export function modelSecondsPerStep(simW, simH, particles) {
  return particles * 1.1e-7 + simW * simH * 3e-7;
}
export function estimateSeconds(params) {
  return params.steps * modelSecondsPerStep(params.simW, params.simH, params.particles) * calibration;
}

export function probeDuration(file) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file]);
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => {
      const d = parseFloat(out);
      if (code === 0 && Number.isFinite(d) && d > 0) resolve(d);
      else reject(new Error(`not a readable audio file: ${err.trim() || 'unknown duration'}`));
    });
  });
}

const escFilterPath = (p) => p.replace(/\\/g, '/').replace(/[:']/g, (c) => `\\${c}`);

export function rendererArgs(settings, params) {
  // Wave/morph timers and pen speed are given in video seconds; the renderer works in simulation seconds (60 steps/s).
  const simPerVideo = (FPS * settings.speed) / 60;
  return [
    `--width=${params.simW}`,
    `--height=${params.simH}`,
    `--particles=${params.particles}`,
    `--frames=${params.frames}`,
    `--steps-per-frame=${settings.speed}`,
    `--warmup=${params.warmup}`,
    `--seed=${settings.seed}`,
    `--pen-point=${settings.penPoint}`,
    `--bg-point=${settings.bgPoint}`,
    `--color-mode=${settings.colorMode}`,
    `--pen-size=${settings.penSize}`,
    `--motion=${settings.motion / simPerVideo}`,
    `--wave-every=${settings.waveEvery * simPerVideo}`,
    `--morph-every=${settings.morphEvery * simPerVideo}`,
    `--shaders=${RENDERER_SHADERS}`,
  ];
}

export function ffmpegArgs(settings, params, { assFile, audioFile, outFile }) {
  const { simW, simH, outW, outH, aspect, duration } = params;
  const keep = (1 - settings.dim).toFixed(3);
  const filters = [
    `crop='trunc(min(iw,ih*${aspect})/2)*2':'trunc(min(ih,iw/${aspect})/2)*2'`,
    `scale=${outW}:${outH}:flags=lanczos`,
    `lutrgb=r='val*${keep}':g='val*${keep}':b='val*${keep}'`,
    'vignette=angle=PI/6',
    `ass=filename='${escFilterPath(assFile)}':fontsdir='${escFilterPath(FONTS_DIR)}'`,
    'format=yuv420p',
  ].join(',');

  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${simW}x${simH}`, '-framerate', String(FPS), '-i', 'pipe:0'];
  if (audioFile) args.push('-i', audioFile);
  args.push('-vf', filters);
  if (audioFile) {
    const fadeOutStart = Math.max(0, duration - 2.5).toFixed(2);
    args.push('-map', '0:v:0', '-map', '1:a:0', '-af', `afade=t=in:st=0:d=1.5,afade=t=out:st=${fadeOutStart}:d=2.5,apad=whole_dur=${duration.toFixed(3)}`, '-c:a', 'aac', '-b:a', '192k');
  }
  args.push('-r', String(FPS), '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart');
  if (audioFile) args.push('-t', duration.toFixed(3));
  args.push(outFile);
  return args;
}

/**
 * Runs the full pipeline: physarum renderer -> (raw frames) -> ffmpeg (crop, scale, dim, text, audio) -> mp4.
 * Resolves with { seconds, steps } once the output file is complete.
 */
export async function renderJob({ dir, settings, audioFile, audioDuration, preview = false, onProgress, signal }) {
  const plan = buildPlan(settings, audioDuration);
  const params = renderParams(settings, plan, { preview });

  const assFile = path.join(dir, 'subs.ass');
  const outFile = path.join(dir, preview ? 'preview.mp4' : 'output.mp4');
  await fs.writeFile(assFile, buildAss(plan, { width: params.outW, height: params.outH, fontScale: settings.fontScale, fadeIn: settings.fadeIn, fadeOut: settings.fadeOut }));

  const started = Date.now();
  const renderer = spawn(RENDERER_BIN, rendererArgs(settings, params), { stdio: ['ignore', 'pipe', 'pipe'] });
  const encoder = spawn(FFMPEG, ffmpegArgs(settings, params, { assFile, audioFile: preview ? null : audioFile, outFile }), { stdio: ['pipe', 'ignore', 'pipe'] });

  renderer.stdout.pipe(encoder.stdin);
  encoder.stdin.on('error', () => {});

  let rendererErr = '';
  let encoderErr = '';
  let lastLogLine = '';

  renderer.stderr.setEncoding('utf8');
  renderer.stderr.on('data', (chunk) => {
    rendererErr = (rendererErr + chunk).slice(-4000);
    for (const line of chunk.split('\n')) {
      const m = /^PROGRESS (\d+) (\d+)/.exec(line);
      if (m) onProgress?.(Math.min(1, Number(m[1]) / Number(m[2])));
      else if (line.trim()) lastLogLine = line.trim();
    }
  });
  encoder.stderr.setEncoding('utf8');
  encoder.stderr.on('data', (c) => (encoderErr = (encoderErr + c).slice(-4000)));

  const exit = (proc) =>
    new Promise((resolve) => {
      proc.on('error', (e) => resolve({ code: -1, error: e }));
      proc.on('close', (code, sig) => resolve({ code, sig }));
    });
  const rExit = exit(renderer);
  const eExit = exit(encoder);

  const onAbort = () => {
    renderer.kill('SIGKILL');
    encoder.kill('SIGKILL');
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  const [r, e] = await Promise.all([rExit, eExit]);
  signal?.removeEventListener('abort', onAbort);

  if (signal?.aborted) {
    const err = new Error('cancelled');
    err.cancelled = true;
    throw err;
  }
  if (r.error?.code === 'ENOENT') throw new Error(`renderer binary not found: ${RENDERER_BIN}`);
  if (r.code !== 0) throw new Error(`renderer failed (${r.code ?? r.sig}): ${(rendererErr.match(/ERROR .*/)?.[0] || lastLogLine || rendererErr).slice(-500)}`);
  if (e.code !== 0) throw new Error(`ffmpeg failed (${e.code ?? e.sig}): ${encoderErr.slice(-500)}`);

  const seconds = (Date.now() - started) / 1000;
  return { seconds, params, plan, outFile };
}
