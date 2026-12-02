// Turns the title + body text into a timeline of "screens". Lines of a screen fade in one after another.

const SENTENCE_END = /[.?!…]["')\]]?$/;
const SOFT_END = /[,;:—-]["')\]]?$/;

export function countWords(s) {
  return (s.match(/\S+/g) || []).length;
}

// Splits n lines into chunks of at most `max` lines, with similar sizes, preferring breaks after punctuation.
function chunkLines(lines, max) {
  if (lines.length <= max) return [lines];
  const parts = Math.ceil(lines.length / max);
  const ideal = lines.length / parts;
  const cuts = [];
  let prev = 0;
  for (let p = 1; p < parts; p++) {
    const target = Math.round(p * ideal);
    let best = target;
    let bestScore = -Infinity;
    for (let c = target - 2; c <= target + 2; c++) {
      if (c <= prev || c > prev + max || c >= lines.length) continue;
      if (lines.length - c > max * (parts - p)) continue; // the remaining lines must still fit
      const last = lines[c - 1];
      const score = (SENTENCE_END.test(last) ? 2 : SOFT_END.test(last) ? 1 : 0) - Math.abs(c - target) * 0.6;
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    cuts.push(best);
    prev = best;
  }
  const out = [];
  let start = 0;
  for (const c of [...cuts, lines.length]) {
    out.push(lines.slice(start, c));
    start = c;
  }
  return out.filter((c) => c.length);
}

export function parseScreens(text, linesPerScreen) {
  const stanzas = text
    .split(/\n[ \t]*\n+/)
    .map((block) =>
      block
        .split('\n')
        .map((l) => l.replace(/\s+/g, ' ').trim())
        .filter(Boolean),
    )
    .filter((b) => b.length);
  return stanzas.flatMap((stanza) => chunkLines(stanza, linesPerScreen));
}

export function buildPlan(settings, audioDuration = null) {
  const s = settings;
  const chunks = parseScreens(s.text, s.linesPerScreen);
  const hasTitle = s.title.length > 0;

  const bodyBase = chunks.map((lines) => {
    const words = lines.reduce((n, l) => n + countWords(l), 0);
    return { lines, words, base: Math.max(s.minScreenSeconds, words / s.wordsPerSecond) };
  });

  const titleBlock = hasTitle ? s.titleSeconds + (chunks.length ? s.gap : 0) : 0;
  const scalableBase = bodyBase.reduce((t, b) => t + b.base, 0) + Math.max(0, bodyBase.length - 1) * s.gap;

  // With an audio track the body is stretched/compressed so that the text spans the recording.
  let stretch = 1;
  if (audioDuration && bodyBase.length) {
    const available = audioDuration - s.leadIn - titleBlock - s.outro;
    stretch = Math.min(5, Math.max(0.4, available / scalableBase));
  }

  const screens = [];
  let t = s.leadIn;

  if (hasTitle) {
    screens.push({ kind: 'title', start: t, end: t + s.titleSeconds, lines: [{ text: s.title, start: t }] });
    t += s.titleSeconds + (chunks.length ? s.gap : 0);
  }

  bodyBase.forEach((b, i) => {
    const dur = b.base * stretch;
    const n = b.lines.length;
    const delay = n > 1 ? Math.min(s.lineDelay, (0.65 * dur) / (n - 1)) : 0;
    screens.push({
      kind: 'body',
      start: t,
      end: t + dur,
      lines: b.lines.map((text, k) => ({ text, start: t + k * delay })),
    });
    t += dur + (i < bodyBase.length - 1 ? s.gap * stretch : 0);
  });

  const textEnd = screens.length ? screens[screens.length - 1].end : s.leadIn;
  let duration = textEnd + s.outro;
  if (audioDuration) duration = Math.max(duration, audioDuration);
  duration = Math.max(duration, 2);

  return {
    screens,
    duration,
    textEnd,
    stretch,
    words: bodyBase.reduce((n, b) => n + b.words, 0) + countWords(s.title),
  };
}
