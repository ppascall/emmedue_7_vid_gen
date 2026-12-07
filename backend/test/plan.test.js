import assert from 'node:assert/strict';
import test from 'node:test';

import { assColor, buildAss } from '../src/ass.js';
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

test('blur is optional, scaled to the output height and applied before dimming and text', async () => {
  const { ffmpegArgs, renderParams } = await import('../src/render.js');
  const filtersOf = (settings, preview = false) => {
    const params = renderParams(settings, buildPlan(settings), { preview });
    const args = ffmpegArgs(settings, params, { assFile: '/tmp/x.ass', outFile: '/tmp/o.mp4' });
    return args[args.indexOf('-vf') + 1];
  };
  const off = normalizeSettings({ title: 'T', blur: 0 });
  assert.ok(!filtersOf(off).includes('gblur'));
  const on = normalizeSettings({ title: 'T', blur: 10 });
  const full = filtersOf(on);
  // 10 px at 720p: shrunk by 3, blurred with sigma 10/3 and scaled back to 1280x720
  assert.match(full, /scale=426:240:flags=area,gblur=sigma=3\.33:steps=2,scale=1280:720:flags=bicubic/);
  assert.match(filtersOf(normalizeSettings({ title: 'T', blur: 4 })), /gblur=sigma=4\.00:steps=2/); // small blurs run at full size
  assert.match(filtersOf(on, true), /gblur=sigma=5\.00/); // the 640x360 preview keeps the same look
  assert.ok(full.indexOf('gblur') < full.indexOf('lutrgb') && full.indexOf('lutrgb') < full.indexOf('ass='));
  assert.equal(normalizeSettings({ blur: 99 }).blur, 20);
  assert.equal(normalizeSettings({ blur: -3 }).blur, 0);
});

test('fonts and colours: validated, normalised and written to the ASS styles', () => {
  const s = normalizeSettings({ title: 'T', text: 'a line', bodyFont: 'EB Garamond', titleFont: 'Lato', bodyColor: '#FFFFFF', titleColor: '#12ab34' });
  assert.equal(s.bodyColor, '#ffffff');
  const ass = buildAss(buildPlan(s), { width: 1280, height: 720, ...s });
  assert.match(ass, /^Style: Body,EB Garamond,\d+,&H00FFFFFF,/m);
  assert.match(ass, /^Style: Title,Lato,\d+,&H0034AB12,/m);
  assert.match(ass, /^Style: Rule,Lato,20,&H0034AB12,/m);
  assert.equal(assColor('#c4b25e'), '&H005EB2C4');
  assert.throws(() => normalizeSettings({ bodyFont: 'Comic Sans' }), ValidationError);
  assert.throws(() => normalizeSettings({ titleFont: 'Roboto,Evil' }), ValidationError);
  assert.throws(() => normalizeSettings({ bodyColor: 'red' }), ValidationError);
  assert.throws(() => normalizeSettings({ titleColor: '#12345' }), ValidationError);
  assert.throws(() => normalizeSettings({ titleColor: { a: 1 } }), ValidationError);
  const d = normalizeSettings({});
  assert.deepEqual([d.bodyFont, d.titleFont, d.bodyColor, d.titleColor], ['Roboto', 'Roboto', '#ede8ce', '#c4b25e']);
});

test('wider fonts wrap earlier than narrow ones', () => {
  const text = 'the quick brown fox jumps over the lazy dog and keeps running through the whole wide world';
  const rowsFor = (bodyFont) => {
    const s = normalizeSettings({ text, bodyFont });
    const ass = buildAss(buildPlan(s), { width: 1280, height: 720, ...s });
    return ass.split('\n').filter((l) => l.startsWith('Dialogue:')).length;
  };
  assert.ok(rowsFor('DejaVu Serif') >= rowsFor('EB Garamond'));
});

test('AI background settings are validated', async () => {
  const s = normalizeSettings({ background: 'ai', aiDuration: 40, aiResolution: '1080p', aiPrompt: '  hello  ' });
  assert.equal(s.aiDuration, 15);
  assert.equal(s.aiPrompt, 'hello');
  assert.throws(() => normalizeSettings({ background: 'video' }), ValidationError);
  assert.throws(() => normalizeSettings({ aiResolution: '8k' }), ValidationError);
  assert.throws(() => normalizeSettings({ aiModel: 'bad model/../' }), ValidationError);
  assert.throws(() => normalizeSettings({ aiPrompt: 'x'.repeat(4001) }), ValidationError);

  const { ffmpegArgs, loopArgs, renderParams } = await import('../src/render.js');
  const plan = buildPlan(s);
  const params = renderParams(s, plan);
  assert.equal(params.steps, 0);
  const args = ffmpegArgs(s, params, { assFile: '/tmp/x.ass', outFile: '/tmp/o.mp4', loopFile: '/tmp/loop.mp4' });
  assert.ok(args.includes('-stream_loop'));
  assert.ok(!args.includes('rawvideo'));
  assert.ok(!args[args.indexOf('-vf') + 1].includes('crop='), 'the loop is already cropped and scaled');
  assert.match(args[args.indexOf('-vf') + 1], /lutyuv=/);
  assert.equal(args[args.indexOf('-t') + 1], params.duration.toFixed(3));

  const loop = loopArgs({ clipFile: '/tmp/c.mp4', clipDuration: 8, outFile: '/tmp/loop.mp4', params });
  assert.ok(loop.includes('-an'));
  assert.match(loop.join(' '), /xfade=transition=fade:duration=1\.500:offset=0/);
});
