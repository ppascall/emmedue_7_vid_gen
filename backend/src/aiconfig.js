import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DATA_DIR } from './paths.js';
import { MAX_AI_PROMPT_LENGTH, MODEL_RE, ValidationError } from './settings.js';

// The prompt and model for the AI background live in a JSON file so they can be edited without touching the code.
// The copy in DATA_DIR (edited from the web UI) wins over the default shipped with the app.
const DEFAULT_FILE = fileURLToPath(new URL('../config/ai-video.json', import.meta.url));
const USER_FILE = path.join(DATA_DIR, 'ai-video.json');

function validate(raw) {
  const model = typeof raw?.model === 'string' ? raw.model.trim() : '';
  const prompt = typeof raw?.prompt === 'string' ? raw.prompt.replace(/\r\n?/g, '\n').trim() : '';
  if (!MODEL_RE.test(model)) throw new ValidationError('ai-video.json: "model" is missing or invalid');
  if (!prompt) throw new ValidationError('the AI prompt must not be empty');
  if (prompt.length > MAX_AI_PROMPT_LENGTH) throw new ValidationError(`the AI prompt is too long (max ${MAX_AI_PROMPT_LENGTH} characters)`);
  return { model, prompt };
}

async function load(file) {
  return validate(JSON.parse(await fs.readFile(file, 'utf8')));
}

export async function readAiConfig() {
  try {
    return await load(USER_FILE);
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn(`ignoring ${USER_FILE}: ${e.message}`);
    return load(DEFAULT_FILE);
  }
}

export async function writeAiConfig({ prompt }) {
  const { model } = await readAiConfig();
  const next = validate({ model, prompt });
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmp = `${USER_FILE}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`);
  await fs.rename(tmp, USER_FILE);
  return next;
}

export async function resetAiConfig() {
  await fs.rm(USER_FILE, { force: true });
  return load(DEFAULT_FILE);
}

// Fills in the saved prompt/model when a job did not bring its own, so that a job is self-contained once created.
export async function withAiDefaults(settings) {
  if (settings.background !== 'ai') return settings;
  const cfg = await readAiConfig();
  return { ...settings, aiPrompt: settings.aiPrompt || cfg.prompt, aiModel: settings.aiModel || cfg.model };
}
