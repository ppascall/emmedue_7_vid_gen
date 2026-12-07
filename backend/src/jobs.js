import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { buildPlan } from './plan.js';
import { DATA_DIR } from './paths.js';
import { getCalibration, modelSecondsPerStep, probeDuration, renderJob, renderParams, setCalibration } from './render.js';

export { DATA_DIR };
const JOBS_DIR = path.join(DATA_DIR, 'jobs');
const CALIBRATION_FILE = path.join(DATA_DIR, 'calibration.json');
const CONCURRENCY = Math.max(1, Number(process.env.RENDER_CONCURRENCY) || 1);

const ID_RE = /^[a-f0-9]{16}$/;
export const isValidId = (id) => typeof id === 'string' && ID_RE.test(id);

const jobs = new Map(); // id -> job
const controllers = new Map(); // id -> AbortController
const queue = [];
let running = 0;

const jobDir = (id) => path.join(JOBS_DIR, id);

async function persist(job) {
  await fs.writeFile(path.join(jobDir(job.id), 'job.json'), JSON.stringify(job, null, 2));
}

export function publicJob(job) {
  const { audioFile, settings, ...rest } = job;
  const { text, ...visibleSettings } = settings;
  return { ...rest, settings: visibleSettings, textLength: text.length, hasAudio: Boolean(audioFile) };
}

export async function initJobs() {
  await fs.mkdir(JOBS_DIR, { recursive: true });
  try {
    setCalibration(JSON.parse(await fs.readFile(CALIBRATION_FILE, 'utf8')).factor);
  } catch {
    /* first run */
  }
  for (const id of await fs.readdir(JOBS_DIR)) {
    if (!isValidId(id)) continue;
    try {
      const job = JSON.parse(await fs.readFile(path.join(jobDir(id), 'job.json'), 'utf8'));
      jobs.set(id, job);
      if (job.status === 'queued' || job.status === 'running') {
        job.status = 'queued';
        job.progress = 0;
        queue.push(id);
      }
    } catch {
      /* ignore broken directories */
    }
  }
  queue.sort((a, b) => jobs.get(a).createdAt.localeCompare(jobs.get(b).createdAt));
  pump();
}

export function listJobs() {
  return [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(publicJob);
}

export function getJob(id) {
  return jobs.get(id);
}

export function videoPath(job) {
  return path.join(jobDir(job.id), job.kind === 'preview' ? 'preview.mp4' : 'output.mp4');
}

export async function createJob({ settings, kind, audio }) {
  const id = crypto.randomBytes(8).toString('hex');
  await fs.mkdir(jobDir(id), { recursive: true });

  let audioFile = null;
  let audioDuration = null;
  let audioName = null;
  if (audio) {
    const ext = path.extname(audio.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '') || '.audio';
    audioFile = path.join(jobDir(id), `audio${ext}`);
    await fs.rename(audio.path, audioFile);
    audioName = audio.originalname;
    try {
      audioDuration = await probeDuration(audioFile);
    } catch (e) {
      await fs.rm(jobDir(id), { recursive: true, force: true });
      throw e;
    }
  }

  const plan = buildPlan(settings, audioDuration);
  const params = renderParams(settings, plan, { preview: kind === 'preview' });

  const job = {
    id,
    kind,
    status: 'queued',
    stage: null, // 'ai' while Gemini generates the clip, 'render' while encoding
    progress: 0,
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    error: null,
    settings,
    audioFile,
    audioName,
    audioDuration,
    duration: params.duration,
    frames: params.frames,
    title: settings.title || (settings.text.split('\n').find((l) => l.trim()) ?? '').slice(0, 60),
  };
  jobs.set(id, job);
  await persist(job);
  queue.push(id);
  pump();
  return job;
}

function pump() {
  while (running < CONCURRENCY && queue.length) {
    const id = queue.shift();
    const job = jobs.get(id);
    if (!job || job.status !== 'queued') continue;
    running++;
    run(job).finally(() => {
      running--;
      pump();
    });
  }
}

async function run(job) {
  const ctrl = new AbortController();
  controllers.set(job.id, ctrl);
  job.status = 'running';
  job.startedAt = new Date().toISOString();
  job.progress = 0;
  await persist(job);

  let lastSaved = 0;
  try {
    const result = await renderJob({
      dir: jobDir(job.id),
      settings: job.settings,
      audioFile: job.audioFile,
      audioDuration: job.audioDuration,
      preview: job.kind === 'preview',
      signal: ctrl.signal,
      onStage: (stage) => {
        job.stage = stage;
        job.progress = 0;
      },
      onProgress: (p) => {
        job.progress = p;
        if (Date.now() - lastSaved > 5000) {
          lastSaved = Date.now();
          persist(job).catch(() => {});
        }
      },
    });
    job.status = 'done';
    job.progress = 1;
    updateCalibration(result);
  } catch (e) {
    job.status = e.cancelled ? 'cancelled' : 'failed';
    job.error = e.cancelled ? null : e.message;
  } finally {
    controllers.delete(job.id);
    job.stage = null;
    job.finishedAt = new Date().toISOString();
    await persist(job).catch(() => {});
  }
}

function updateCalibration({ seconds, params }) {
  const model = params.steps * modelSecondsPerStep(params.simW, params.simH, params.particles);
  if (params.steps < 300 || seconds < 5) return; // too short to be representative
  const measured = seconds / model;
  const factor = getCalibration() * 0.5 + measured * 0.5;
  setCalibration(factor);
  fs.writeFile(CALIBRATION_FILE, JSON.stringify({ factor: getCalibration() })).catch(() => {});
}

export async function cancelJob(id) {
  const job = jobs.get(id);
  if (!job) return false;
  if (job.status === 'queued') {
    job.status = 'cancelled';
    job.finishedAt = new Date().toISOString();
    await persist(job);
  } else if (job.status === 'running') {
    controllers.get(id)?.abort();
  }
  return true;
}

export async function deleteJob(id) {
  const job = jobs.get(id);
  if (!job) return false;
  if (job.status === 'queued' || job.status === 'running') await cancelJob(id);
  jobs.delete(id);
  await fs.rm(jobDir(id), { recursive: true, force: true });
  return true;
}
