import assert from 'node:assert/strict';
import test from 'node:test';

import { buildAss } from '../src/ass.js';
import { buildPlan, parseScreens } from '../src/plan.js';
import { normalizeSettings, ValidationError } from '../src/settings.js';

test('parseScreens splits on blank lines and chunks long stanzas', () => {
  const text = 'a one\nb two\n\nc three\nd four.\ne five\nf six\ng seven\nh eight.\ni nine';
  const screens = parseScreens(text, 4);
  assert.deepEqual(screens[0], ['a one', 'b two']);
  assert.ok(screens.length >= 3);
  assert.ok(screens.every((s) => s.length <= 4));
  assert.equal(screens.flat().length, 9);
});

test('buildPlan: title first, lines staggered, screens do not overlap', () => {
  const s = normalizeSettings({ title: 'On conscience', text: 'one two three\nfour five\n\nsix seven eight nine ten' });
  const plan = buildPlan(s);
  assert.equal(plan.screens[0].kind, 'title');
  assert.equal(plan.screens[0].start, s.leadIn);
  for (let i = 1; i < plan.screens.length; i++) assert.ok(plan.screens[i].start >= plan.screens[i - 1].end);
  const body = plan.screens[1];
  assert.ok(body.lines[1].start > body.lines[0].start);
  assert.ok(body.lines[1].start < body.end);
  assert.ok(plan.duration >= plan.textEnd + s.outro - 1e-9);
});

test('buildPlan stretches the body to fit an audio track', () => {
  const s = normalizeSettings({ title: 'T', text: Array.from({ length: 30 }, (_, i) => `line number ${i}`).join('\n') });
  const natural = buildPlan(s);
  const audio = natural.duration * 2;
  const fitted = buildPlan(s, audio);
  assert.ok(fitted.stretch > 1.5);
  assert.ok(Math.abs(fitted.duration - audio) < 0.5);
  assert.ok(fitted.textEnd <= audio);
});

test('buildPlan with only a title works', () => {
  const plan = buildPlan(normalizeSettings({ title: 'Only a title' }));
  assert.equal(plan.screens.length, 1);
});

test('normalizeSettings clamps and validates', () => {
  assert.equal(normalizeSettings({ penSize: 99 }).penSize, 1);
  assert.equal(normalizeSettings({ speed: '2' }).speed, 2);
  assert.throws(() => normalizeSettings({ format: 'nope' }), ValidationError);
  assert.equal(normalizeSettings({ colorMode: 77 }).colorMode, 10);
});

test('buildAss emits valid-looking dialogue lines with Roboto', () => {
  const s = normalizeSettings({ title: 'Title', text: 'first line\nsecond line {with braces}' });
  const ass = buildAss(buildPlan(s), { width: 1280, height: 720 });
  assert.match(ass, /Fontname|Roboto/);
  const dialogues = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
  assert.ok(dialogues.length >= 4);
  assert.ok(!ass.includes('{with'));
  assert.match(dialogues[0], /^Dialogue: 1,0:00:02\.00,/);
});

test('ffmpeg arguments: audio is padded to the video length and frame count is not forced', async () => {
  const { ffmpegArgs, renderParams } = await import('../src/render.js');
  const s = normalizeSettings({ title: 'T', text: 'a\nb' });
  const params = renderParams(s, buildPlan(s, 20));
  const args = ffmpegArgs(s, params, { assFile: '/tmp/x.ass', audioFile: '/tmp/a.mp3', outFile: '/tmp/o.mp4' });
  assert.ok(args.some((a) => a.includes('apad=whole_dur=')));
  assert.ok(!args.includes('-frames:v'));
  assert.equal(args[args.indexOf('-t') + 1], params.duration.toFixed(3));
});
