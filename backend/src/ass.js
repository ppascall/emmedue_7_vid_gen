// Generates an ASS subtitle file (burned in by ffmpeg/libass) from a plan.

import { fontById } from './fonts.js';

// ASS colours are BGR: #ede8ce -> &H00CEE8ED.
export function assColor(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => hex.slice(i, i + 2).toUpperCase());
  return `&H00${b}${g}${r}`;
}

const CHAR_W = 0.53; // average glyph width / font size for Roboto (mixed case); other fonts scale it by `w`
const CHAR_W_UPPER = 0.7; // uppercase with letter spacing, scaled by `wu`

function ts(sec) {
  const cs = Math.max(0, Math.round(sec * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}

function esc(text) {
  return text.replace(/\\/g, '/').replace(/[{}]/g, '');
}

export function wrapText(text, maxChars) {
  const words = text.split(' ');
  const lines = [];
  let cur = '';
  for (const w of words) {
    if (cur && (cur + ' ' + w).length > maxChars) {
      lines.push(cur);
      cur = w;
    } else {
      cur = cur ? cur + ' ' + w : w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function layoutScreens(plan, width, height, fontScale, charW) {
  const boxW = width * 0.84;
  const boxH = height * 0.78;
  let fs = Math.min(height * 0.05, width * 0.062) * fontScale;
  const LINE_H = 1.5;

  for (let guard = 0; guard < 40; guard++) {
    const maxChars = Math.max(8, Math.floor(boxW / (fs * charW)));
    let fits = true;
    for (const sc of plan.screens) {
      if (sc.kind !== 'body') continue;
      let rows = 0;
      for (const l of sc.lines) rows += wrapText(l.text, maxChars).length;
      if (rows * fs * LINE_H > boxH) fits = false;
    }
    if (fits || fs < 18) return { fs, maxChars, lineH: fs * LINE_H };
    fs *= 0.93;
  }
  return { fs, maxChars: Math.floor(boxW / (fs * charW)), lineH: fs * LINE_H };
}

export function buildAss(
  plan,
  { width, height, fontScale = 1, fadeIn = 0.9, fadeOut = 1.1, bodyFont = 'Roboto', titleFont = 'Roboto', bodyColor = '#ede8ce', titleColor = '#c4b25e' },
) {
  const body = fontById(bodyFont);
  const title = fontById(titleFont);
  const BODY = assColor(bodyColor);
  const TITLE = assColor(titleColor);
  const { fs, maxChars, lineH } = layoutScreens(plan, width, height, fontScale, CHAR_W * body.w);
  const titleFs = Math.round(fs * 1.35);
  const titleSpacing = Math.max(2, Math.round(titleFs * 0.12));

  const head = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
WrapStyle: 2
ScaledBorderAndShadow: yes
YCbCr Matrix: None

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Body,${body.id},${Math.round(fs)},${BODY},${BODY},&H00000000,&H88000000,0,0,0,0,100,100,0.4,0,1,0,${Math.max(2, Math.round(fs * 0.05))},5,0,0,0,1
Style: Title,${title.id},${titleFs},${TITLE},${TITLE},&H00000000,&H88000000,-1,0,0,0,100,100,${titleSpacing},0,1,0,${Math.max(2, Math.round(fs * 0.06))},5,0,0,0,1
Style: Rule,${title.id},20,${TITLE},${TITLE},&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const events = [];
  const fi = Math.round(fadeIn * 1000);
  const fo = Math.round(fadeOut * 1000);
  const cx = Math.round(width / 2);
  const slide = Math.round(fs * 0.4);

  for (const sc of plan.screens) {
    if (sc.kind === 'title') {
      const maxTitleChars = Math.max(6, Math.floor((width * 0.84) / (titleFs * CHAR_W_UPPER * title.wu)));
      const rows = wrapText(sc.lines[0].text.toUpperCase(), maxTitleChars);
      const titleLineH = titleFs * 1.3;
      const blockH = rows.length * titleLineH;
      const top = height / 2 - blockH / 2 - fs * 0.5;
      rows.forEach((row, k) => {
        const y = Math.round(top + titleLineH * (k + 0.5));
        events.push(
          `Dialogue: 1,${ts(sc.start)},${ts(sc.end)},Title,,0,0,0,,{\\an5\\move(${cx},${y + slide},${cx},${y},0,${fi})\\fad(${fi},${fo})}${esc(row)}`,
        );
      });
      const ruleW = Math.round(Math.min(width * 0.2, titleFs * 4));
      const ruleY = Math.round(top + blockH + fs * 0.6);
      const x1 = cx - ruleW / 2;
      const x2 = cx + ruleW / 2;
      events.push(
        `Dialogue: 0,${ts(sc.start + 0.4)},${ts(sc.end)},Rule,,0,0,0,,{\\an7\\pos(0,0)\\p1\\fad(${fi},${fo})}m ${x1} ${ruleY} l ${x2} ${ruleY} l ${x2} ${ruleY + 3} l ${x1} ${ruleY + 3}`,
      );
      continue;
    }

    const rows = sc.lines.map((l) => ({ start: l.start, parts: wrapText(l.text, maxChars) }));
    const total = rows.reduce((n, r) => n + r.parts.length, 0);
    const top = height / 2 - ((total - 1) * lineH) / 2;
    let idx = 0;
    for (const r of rows) {
      for (const part of r.parts) {
        const y = Math.round(top + idx * lineH);
        idx++;
        events.push(
          `Dialogue: 1,${ts(r.start)},${ts(sc.end)},Body,,0,0,0,,{\\an5\\move(${cx},${y + slide},${cx},${y},0,${fi})\\fad(${fi},${fo})}${esc(part)}`,
        );
      }
    }
  }

  return head + events.join('\n') + '\n';
}
