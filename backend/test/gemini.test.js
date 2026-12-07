import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'emmedue7-test-'));
process.env.DATA_DIR = tmp;
process.env.GEMINI_API_KEY = 'test-key';
process.env.GEMINI_POLL_MS = '10';

const requests = [];
let mode = 'inline';
let polls = 0;
const VIDEO = Buffer.alloc(4096, 7);

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    requests.push({ method: req.method, url: req.url, key: req.headers['x-goog-api-key'], body: body ? JSON.parse(body) : null });
    const json = (code, obj) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(obj));
    const base = `http://127.0.0.1:${server.address().port}/v1beta`;
    if (req.method === 'POST' && req.url === '/v1beta/interactions') {
      polls = 0;
      if (mode === 'forbidden') return json(403, { error: { message: 'denied' } });
      return json(200, { id: 'abc', status: 'in_progress' });
    }
    if (req.method === 'DELETE') return json(200, {});
    if (req.method === 'GET' && req.url === '/v1beta/interactions/abc') {
      polls++;
      if (polls < 2) return json(200, { id: 'abc', status: 'in_progress' });
      if (mode === 'failed') return json(200, { id: 'abc', status: 'failed', errors: [{ message: 'blocked by safety filters' }] });
      const part = mode === 'inline' ? { type: 'video', mime_type: 'video/mp4', data: VIDEO.toString('base64') } : { type: 'video', uri: mode === 'evil' ? 'https://evil.example/x.mp4' : `${base}/files/xyz:download?alt=media` };
      return json(200, { id: 'abc', status: 'completed', steps: [{ type: 'thought', content: [] }, { type: 'model_output', content: [part] }] });
    }
    if (req.method === 'GET' && req.url === '/v1beta/files/xyz') return json(200, { state: 'ACTIVE' });
    if (req.method === 'GET' && req.url.startsWith('/v1beta/files/xyz:download')) return res.writeHead(200).end(VIDEO);
    return json(404, { error: { message: 'not found' } });
  });
});

let gemini;
before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.GEMINI_API_BASE = `http://127.0.0.1:${server.address().port}/v1beta`;
  gemini = await import('../src/gemini.js');
});
after(() => {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const opts = { prompt: 'calm gold filaments', model: 'gemini-omni-1.2-flash', aspect: '16:9', resolution: '720p', duration: 8 };

test('generateClip polls the interaction and decodes inline video data', async () => {
  mode = 'inline';
  requests.length = 0;
  const bytes = await gemini.generateClip(opts);
  assert.ok(bytes.equals(VIDEO));
  const create = requests[0];
  assert.equal(create.method, 'POST');
  assert.equal(create.key, 'test-key');
  assert.ok(!create.url.includes('test-key'), 'the key must not be part of the URL');
  assert.deepEqual(create.body.response_format, { type: 'video', aspect_ratio: '16:9', resolution: '720p', duration: '8s' });
  assert.equal(create.body.input, opts.prompt);
  assert.equal(create.body.background, true);
  assert.ok(requests.filter((r) => r.method === 'GET').length >= 2, 'polled more than once');
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(requests.some((r) => r.method === 'DELETE'), 'interaction is deleted afterwards');
});

test('generateClip downloads hosted videos, but only from the API host', async () => {
  mode = 'uri';
  assert.ok((await gemini.generateClip(opts)).equals(VIDEO));
  mode = 'evil';
  await assert.rejects(gemini.generateClip(opts), /unexpected host/);
});

test('generateClip reports failures from the API', async () => {
  mode = 'failed';
  await assert.rejects(gemini.generateClip(opts), /blocked by safety filters/);
});

test('generateClip explains rejected keys without leaking them', async () => {
  mode = 'forbidden';
  await assert.rejects(gemini.generateClip(opts), (e) => /403/.test(e.message) && /GEMINI_API_KEY/.test(e.message) && !e.message.includes('test-key'));
});

test('generateClip can be cancelled', async () => {
  mode = 'inline';
  const ctrl = new AbortController();
  const p = gemini.generateClip({ ...opts, signal: ctrl.signal });
  setTimeout(() => ctrl.abort(), 5);
  await assert.rejects(p, (e) => e.cancelled === true);
});

test('ensureClip caches by prompt and options', async () => {
  mode = 'inline';
  requests.length = 0;
  const a = await gemini.ensureClip({ ...opts, variant: 1 });
  assert.equal(a.cached, false);
  const n = requests.length;
  const b = await gemini.ensureClip({ ...opts, variant: 1 });
  assert.equal(b.cached, true);
  assert.equal(requests.length, n);
  assert.equal(gemini.clipCached({ ...opts, variant: 1 }), true);
  assert.equal(gemini.clipCached({ ...opts, variant: 2 }), false);
  assert.equal(gemini.clipCached({ ...opts, variant: 1, prompt: 'another prompt' }), false);
});

test('aspectFor maps formats to the ratios Gemini supports', () => {
  assert.equal(gemini.aspectFor({ width: 1920, height: 1080 }), '16:9');
  assert.equal(gemini.aspectFor({ width: 1080, height: 1920 }), '9:16');
  assert.equal(gemini.aspectFor({ width: 1080, height: 1080 }), '16:9');
});

test('AI prompt config: defaults, saving, validation and reset', async () => {
  const cfg = await import('../src/aiconfig.js');
  const initial = await cfg.readAiConfig();
  assert.match(initial.model, /^gemini-/);
  const saved = await cfg.writeAiConfig({ prompt: '  a new prompt  ' });
  assert.equal(saved.prompt, 'a new prompt');
  assert.equal((await cfg.readAiConfig()).prompt, 'a new prompt');
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'ai-video.json'), 'utf8')).prompt, 'a new prompt');
  await assert.rejects(cfg.writeAiConfig({ prompt: '   ' }), /must not be empty/);
  await assert.rejects(cfg.writeAiConfig({ prompt: 'x'.repeat(5000) }), /too long/);
  const filled = await cfg.withAiDefaults({ background: 'ai', aiPrompt: '', aiModel: '' });
  assert.equal(filled.aiPrompt, 'a new prompt');
  assert.equal((await cfg.withAiDefaults({ background: 'physarum', aiPrompt: '' })).aiPrompt, '');
  assert.equal((await cfg.resetAiConfig()).prompt, initial.prompt);
  assert.equal((await cfg.readAiConfig()).prompt, initial.prompt);
});
