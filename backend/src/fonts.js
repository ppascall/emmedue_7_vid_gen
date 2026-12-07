import { execFile } from 'node:child_process';

// Curated families (all available as Debian packages, see the Dockerfile). `w` / `wu` are the average glyph width of
// body text / bold uppercase title relative to Roboto; libass does no wrapping here, so lines are wrapped from this estimate.
export const FONTS = [
  { id: 'Roboto', label: 'Roboto', kind: 'sans-serif', w: 1, wu: 1 },
  { id: 'Open Sans', label: 'Open Sans', kind: 'sans-serif', w: 1.06, wu: 1.06 },
  { id: 'Lato', label: 'Lato', kind: 'sans-serif', w: 1, wu: 1.05 },
  { id: 'Inter', label: 'Inter', kind: 'sans-serif', w: 1.08, wu: 1.08 },
  { id: 'Quicksand', label: 'Quicksand (rounded)', kind: 'sans-serif', w: 1.05, wu: 1.04 },
  { id: 'Comfortaa', label: 'Comfortaa (rounded, wide)', kind: 'sans-serif', w: 1.18, wu: 1.17 },
  { id: 'Cantarell', label: 'Cantarell', kind: 'sans-serif', w: 1, wu: 1.03 },
  { id: 'DejaVu Sans', label: 'DejaVu Sans (wide)', kind: 'sans-serif', w: 1.15, wu: 1.22 },
  { id: 'EB Garamond', label: 'EB Garamond (serif)', kind: 'serif', w: 0.87, wu: 0.97 },
  { id: 'Liberation Serif', label: 'Liberation Serif (Times-like)', kind: 'serif', w: 0.91, wu: 1.1 },
  { id: 'DejaVu Serif', label: 'DejaVu Serif (wide)', kind: 'serif', w: 1.16, wu: 1.3 },
];

export const DEFAULT_FONT = 'Roboto';
export const fontIds = FONTS.map((f) => f.id);
export const fontById = (id) => FONTS.find((f) => f.id === id) ?? FONTS[0];

// id -> { regular, bold } file paths as reported by fontconfig; empty if fc-list is unavailable (e.g. on a dev machine).
let installed = new Map();

export function loadInstalledFonts() {
  return new Promise((resolve) => {
    execFile('fc-list', ['-f', '%{family}\t%{style}\t%{file}\n'], { timeout: 15000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      const found = new Map();
      if (!err) {
        for (const line of stdout.split('\n')) {
          const [fam, style, file] = line.split('\t');
          if (!file) continue;
          const families = fam.split(',').map((s) => s.trim());
          const styles = style.split(',').map((s) => s.trim().toLowerCase());
          for (const f of FONTS) {
            if (!families.includes(f.id)) continue;
            const entry = found.get(f.id) ?? {};
            if (styles.includes('bold')) entry.bold ??= file;
            else if (styles.includes('regular') || styles.includes('book')) entry.regular ??= file;
            found.set(f.id, entry);
          }
        }
      }
      installed = found;
      resolve();
    });
  });
}

// All curated fonts when fontconfig cannot be queried, otherwise only the ones that are really installed.
export function availableFonts() {
  if (installed.size === 0) return FONTS;
  return FONTS.filter((f) => installed.has(f.id));
}

export function fontFile(id, weight) {
  const entry = installed.get(id);
  return entry?.[weight === 'bold' ? 'bold' : 'regular'] ?? null;
}
