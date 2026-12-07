import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { readAiConfig, resetAiConfig, withAiDefaults, writeAiConfig } from './aiconfig.js';
import { availableFonts, fontFile, fontIds, loadInstalledFonts } from './fonts.js';
import { aiAvailable, clipCached, clipOptionsFor } from './gemini.js';
import { buildPlan } from './plan.js';
import { cancelJob, createJob, DATA_DIR, deleteJob, getJob, initJobs, isValidId, listJobs, publicJob, videoPath } from './jobs.js';
import { estimateSeconds, renderParams } from './render.js';
import { AI_DURATION, AI_RESOLUTIONS, COLOR_MODES, DEFAULTS, FORMATS, FPS, normalizeSettings, POINT_COUNT, QUALITIES, ValidationError } from './settings.js';

const PORT = Number(process.env.PORT) || 8080;
const FRONTEND_DIST = process.env.FRONTEND_DIST || path.resolve('../frontend/dist');
const MAX_AUDIO_BYTES = 300 * 1024 * 1024;

const uploadDir = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(uploadDir, { recursive: true });
const upload = multer({ dest: uploadDir, limits: { fileSize: MAX_AUDIO_BYTES, files: 1 } });

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

async function planSummary(settings, audioDuration, { preview = false } = {}) {
  const plan = buildPlan(settings, audioDuration);
  const params = renderParams(settings, plan, { preview });
  const ai = settings.background === 'ai';
  const cached = ai && clipCached(clipOptionsFor(await withAiDefaults(settings), FORMATS[settings.format]));
  return {
    duration: plan.duration,
    textEnd: plan.textEnd,
    stretch: plan.stretch,
    words: plan.words,
    screens: plan.screens.map((s) => ({ kind: s.kind, start: s.start, end: s.end, lines: s.lines.map((l) => l.text) })),
    frames: params.frames,
    simulation: ai ? null : { width: params.simW, height: params.simH, particles: params.particles, steps: params.steps },
    ai: ai ? { cached } : null,
    estimatedRenderSeconds: estimateSeconds(params, { ai, cached }),
  };
}

app.get('/api/options', (_req, res) => {
  res.json({
    defaults: DEFAULTS,
    formats: Object.entries(FORMATS).map(([id, f]) => ({ id, label: f.label })),
    qualities: Object.entries(QUALITIES).map(([id, q]) => ({ id, label: q.label })),
    colorModes: COLOR_MODES,
    fonts: availableFonts().map(({ id, label, kind }) => ({ id, label, kind })),
    ai: { available: aiAvailable(), resolutions: AI_RESOLUTIONS, minDuration: AI_DURATION.min, maxDuration: AI_DURATION.max },
    pointCount: POINT_COUNT,
    fps: FPS,
    cpus: os.cpus().length,
  });
});

// Font files for the live text preview in the browser (only the curated families, never arbitrary paths).
app.get('/api/fonts/:id/:weight', (req, res) => {
  const { id, weight } = req.params;
  const file = fontIds.includes(id) && (weight === 'regular' || weight === 'bold') ? fontFile(id, weight) : null;
  if (!file) return res.status(404).json({ error: 'font not found' });
  res.set('Cache-Control', 'public, max-age=86400').sendFile(file);
});

// The prompt/model of the AI background, stored as JSON so it can be edited in the UI (or by hand).
app.get('/api/ai/config', wrap(async (_req, res) => res.json(await readAiConfig())));
app.put('/api/ai/config', wrap(async (req, res) => res.json(await writeAiConfig({ prompt: req.body?.prompt }))));
app.delete('/api/ai/config', wrap(async (_req, res) => res.json(await resetAiConfig())));

app.post(
  '/api/plan',
  wrap(async (req, res) => {
    const settings = normalizeSettings(req.body?.settings);
    const audioDuration = Number(req.body?.audioDuration) > 0 ? Number(req.body.audioDuration) : null;
    res.json(await planSummary(settings, audioDuration));
  }),
);

app.get('/api/jobs', (_req, res) => res.json(listJobs()));

app.post(
  '/api/jobs',
  upload.single('audio'),
  wrap(async (req, res) => {
    try {
      let raw;
      try {
        raw = JSON.parse(req.body.settings || '{}');
      } catch {
        throw new ValidationError('settings must be valid JSON');
      }
      const settings = normalizeSettings(raw);
      if (!settings.title && !settings.text.trim()) throw new ValidationError('enter a title or some text first');
      if (settings.background === 'ai' && !aiAvailable()) throw new ValidationError('the AI background needs a Gemini API key: set GEMINI_API_KEY (see the README)');
      const kind = req.body.preview === '1' || req.body.preview === 'true' ? 'preview' : 'video';
      const job = await createJob({ settings: await withAiDefaults(settings), kind, audio: req.file });
      res.status(201).json(publicJob(job));
    } catch (e) {
      if (req.file) fs.rm(req.file.path, { force: true }, () => {});
      throw e;
    }
  }),
);

function withJob(handler) {
  return wrap(async (req, res) => {
    const { id } = req.params;
    const job = isValidId(id) ? getJob(id) : null;
    if (!job) return res.status(404).json({ error: 'job not found' });
    return handler(job, req, res);
  });
}

app.get('/api/jobs/:id', withJob((job, _req, res) => res.json(publicJob(job))));

app.post(
  '/api/jobs/:id/cancel',
  withJob(async (job, _req, res) => {
    await cancelJob(job.id);
    res.json(publicJob(job));
  }),
);

app.delete(
  '/api/jobs/:id',
  withJob(async (job, _req, res) => {
    await deleteJob(job.id);
    res.status(204).end();
  }),
);

function sendVideo(download) {
  return withJob((job, _req, res) => {
    if (job.status !== 'done') return res.status(409).json({ error: 'video is not ready' });
    const name = (job.title || 'emmedue7').replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_+|_+$/g, '').slice(0, 50) || 'video';
    if (download) res.attachment(`${name}.mp4`);
    res.type('video/mp4').sendFile(videoPath(job)); // sendFile handles Range requests
  });
}
app.get('/api/jobs/:id/video', sendVideo(false));
app.get('/api/jobs/:id/download', sendVideo(true));

app.get('/api/health', (_req, res) => res.json({ ok: true }));

if (fs.existsSync(FRONTEND_DIST)) {
  app.use(express.static(FRONTEND_DIST));
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(FRONTEND_DIST, 'index.html')));
}

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  if (err instanceof ValidationError) return res.status(400).json({ error: err.message });
  if (err instanceof multer.MulterError) return res.status(400).json({ error: `upload error: ${err.message}` });
  if (/not a readable audio file/.test(err.message)) return res.status(400).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'internal error' });
});

await loadInstalledFonts();
await initJobs();
app.listen(PORT, () => console.log(`emmedue7 video generator listening on http://0.0.0.0:${PORT}`));
