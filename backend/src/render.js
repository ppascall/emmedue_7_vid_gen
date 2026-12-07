import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

import { buildAss } from './ass.js';
import { clipOptionsFor, ensureClip } from './gemini.js';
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
  if (settings.background === 'ai') return { ...g, duration, frames, particles: 0, warmup: 0, steps: 0 };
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

// AI background: roughly a minute and a half for Gemini to generate the clip (unless cached), then a quick encode.
const AI_GENERATION_SECONDS = 90;
const AI_ENCODE_SECONDS_PER_VIDEO_SECOND = 2;

export function estimateSeconds(params, { ai = false, cached = false } = {}) {
  if (ai) {
    const sizeFactor = (params.outW * params.outH) / (1280 * 720);
    return (cached ? 0 : AI_GENERATION_SECONDS) + params.duration * AI_ENCODE_SECONDS_PER_VIDEO_SECOND * sizeFactor;
  }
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

const cropToAspect = (aspect) => `crop='trunc(min(iw,ih*${aspect})/2)*2':'trunc(min(ih,iw/${aspect})/2)*2'`;

// Large blurs are cheap at low resolution: shrink, blur with a proportionally smaller sigma, scale back up.
function blurFilters(sigma, outW, outH) {
  const k = sigma < 6 ? 1 : Math.min(8, Math.floor(sigma / 3));
  if (k === 1) return [`gblur=sigma=${sigma.toFixed(2)}:steps=2`];
  const w = Math.max(16, 2 * Math.round(outW / k / 2));
  const h = Math.max(16, 2 * Math.round(outH / k / 2));
  return [`scale=${w}:${h}:flags=area`, `gblur=sigma=${((sigma * w) / outW).toFixed(2)}:steps=2`, `scale=${outW}:${outH}:flags=bicubic`];
}

/**
 * Final encode: background (raw frames from the renderer on stdin, or an already looped AI clip), blur, dim, text, audio.
 * The blur radius is given in pixels at 720p and scaled so previews and full renders look alike.
 */
export function ffmpegArgs(settings, params, { assFile, audioFile, outFile, loopFile = null }) {
  const { simW, simH, outW, outH, aspect, duration } = params;
  const keep = (1 - settings.dim).toFixed(3);
  // Same as scaling RGB by `keep`; the looped clip is already YUV, so skip the RGB round trip.
  const dim = loopFile
    ? `lutyuv=y='16+(val-16)*${keep}':u='128+(val-128)*${keep}':v='128+(val-128)*${keep}'`
    : `lutrgb=r='val*${keep}':g='val*${keep}':b='val*${keep}'`;
  const filters = [
    ...(loopFile ? [] : [cropToAspect(aspect), `scale=${outW}:${outH}:flags=lanczos`]),
    ...(settings.blur > 0 ? blurFilters((settings.blur * outH) / 720, outW, outH) : []),
    dim,
    'vignette=angle=PI/6',
    `ass=filename='${escFilterPath(assFile)}':fontsdir='${escFilterPath(FONTS_DIR)}'`,
    'format=yuv420p',
  ].join(',');

  const args = ['-y', '-hide_banner', '-loglevel', 'error'];
  if (loopFile) args.push('-progress', 'pipe:1', '-nostats', '-stream_loop', '-1', '-i', loopFile);
  else args.push('-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${simW}x${simH}`, '-framerate', String(FPS), '-i', 'pipe:0');
  if (audioFile) args.push('-i', audioFile);
  args.push('-vf', filters);
  if (audioFile) {
    const fadeOutStart = Math.max(0, duration - 2.5).toFixed(2);
    args.push('-map', '0:v:0', '-map', '1:a:0', '-af', `afade=t=in:st=0:d=1.5,afade=t=out:st=${fadeOutStart}:d=2.5,apad=whole_dur=${duration.toFixed(3)}`, '-c:a', 'aac', '-b:a', '192k');
  }
  args.push('-r', String(FPS), '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart');
  if (audioFile || loopFile) args.push('-t', duration.toFixed(3));
  args.push(outFile);
  return args;
}

/**
 * Turns the generated clip (3-15 s) into a seamless loop at output size: the last `fade` seconds are cross-faded into the
 * first ones, so that the end of the file continues straight into its start. The clip's own audio is dropped.
 */
export function loopArgs({ clipFile, clipDuration, outFile, params }) {
  const fade = Math.min(1.5, clipDuration * 0.25);
  const norm = `fps=${FPS},${cropToAspect(params.aspect)},scale=${params.outW}:${params.outH}:flags=lanczos,setsar=1,format=yuv420p,setpts=PTS-STARTPTS`;
  const f = fade.toFixed(3);
  return [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-t', f, '-i', clipFile,
    '-ss', (clipDuration - fade).toFixed(3), '-t', f, '-i', clipFile,
    '-ss', f, '-t', (clipDuration - 2 * fade).toFixed(3), '-i', clipFile,
    '-filter_complex',
    `[0:v]${norm}[head];[1:v]${norm}[tail];[2:v]${norm}[mid];[tail][head]xfade=transition=fade:duration=${f}:offset=0[x];[x][mid]concat=n=2:v=1:a=0[v]`,
    '-map', '[v]', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-pix_fmt', 'yuv420p', '-r', String(FPS), '-movflags', '+faststart',
    outFile,
  ];
}

function runFfmpeg(args, { signal, onStdoutLine } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    let buffered = '';
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (c) => (err = (err + c).slice(-4000)));
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (c) => {
      buffered += c;
      const lines = buffered.split('\n');
      buffered = lines.pop();
      for (const line of lines) onStdoutLine?.(line);
    });
    const onAbort = () => proc.kill('SIGKILL');
    signal?.addEventListener('abort', onAbort, { once: true });
    proc.on('error', (e) => reject(e.code === 'ENOENT' ? new Error(`ffmpeg not found: ${FFMPEG}`) : e));
    proc.on('close', (code, sig) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return reject(Object.assign(new Error('cancelled'), { cancelled: true }));
      if (code !== 0) return reject(new Error(`ffmpeg failed (${code ?? sig}): ${err.slice(-500)}`));
      resolve();
    });
  });
}

async function renderAiJob({ dir, settings, plan, params, assFile, audioFile, outFile, onProgress, onStage, signal }) {
  const started = Date.now();
  onStage?.('ai');
  const { file: clipFile } = await ensureClip({ ...clipOptionsFor(settings, FORMATS[settings.format]), signal });

  let clipDuration;
  try {
    clipDuration = await probeDuration(clipFile);
  } catch {
    await fs.rm(clipFile, { force: true }); // do not keep an unusable clip in the cache
    throw new Error('Gemini returned a video that could not be read; please try again');
  }
  if (clipDuration < 2) throw new Error('Gemini returned a video that is too short; please try again');

  onStage?.('render');
  const loopFile = path.join(dir, 'background-loop.mp4');
  await runFfmpeg(loopArgs({ clipFile, clipDuration, outFile: loopFile, params }), { signal });

  await runFfmpeg(ffmpegArgs(settings, params, { assFile, audioFile, outFile, loopFile }), {
    signal,
    onStdoutLine: (line) => {
      const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
      if (m) onProgress?.(Math.min(1, Number(m[1]) / 1e6 / params.duration));
    },
  });
  return { seconds: (Date.now() - started) / 1000, params, plan, outFile };
}

/**
 * Runs the full pipeline: physarum renderer -> (raw frames) -> ffmpeg (crop, scale, dim, text, audio) -> mp4.
 * Resolves with { seconds, steps } once the output file is complete.
 */
export async function renderJob({ dir, settings, audioFile, audioDuration, preview = false, onProgress, onStage, signal }) {
  const plan = buildPlan(settings, audioDuration);
  const params = renderParams(settings, plan, { preview });

  const assFile = path.join(dir, 'subs.ass');
  const outFile = path.join(dir, preview ? 'preview.mp4' : 'output.mp4');
  await fs.writeFile(
    assFile,
    buildAss(plan, {
      width: params.outW,
      height: params.outH,
      fontScale: settings.fontScale,
      fadeIn: settings.fadeIn,
      fadeOut: settings.fadeOut,
      bodyFont: settings.bodyFont,
      titleFont: settings.titleFont,
      bodyColor: settings.bodyColor,
      titleColor: settings.titleColor,
    }),
  );

  if (settings.background === 'ai') {
    return renderAiJob({ dir, settings, plan, params, assFile, audioFile: preview ? null : audioFile, outFile, onProgress, onStage, signal });
  }

  onStage?.('render');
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
