import { type ReactNode, useEffect, useState } from 'react';

export function formatDuration(sec: number): string {
  if (!Number.isFinite(sec)) return '–';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export function formatEstimate(sec: number): string {
  if (sec < 90) return `${Math.max(5, Math.round(sec / 5) * 5)} s`;
  if (sec < 5400) return `${Math.round(sec / 60)} min`;
  return `${(sec / 3600).toFixed(1)} h`;
}

export function Card({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="card">
      <header>
        <h2>{title}</h2>
        {hint && <p className="hint">{hint}</p>}
      </header>
      {children}
    </section>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  hint?: string;
  unit?: string;
  zeroLabel?: string;
}

export function Slider({ label, value, min, max, step, onChange, hint, unit = '', zeroLabel }: SliderProps) {
  const shown = value === 0 && zeroLabel ? zeroLabel : `${Number(value.toFixed(2))}${unit}`;
  return (
    <Field label={label} hint={hint}>
      <div className="slider">
        <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
        <output>{shown}</output>
      </div>
    </Field>
  );
}

const SWATCHES = ['#c4b25e', '#ede8ce', '#ffffff', '#f2d27a', '#e8a0a0', '#9fc5e8', '#a8c3a0', '#000000'];
const HEX = /^#[0-9a-fA-F]{6}$/;

export function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  return (
    <div className="field" role="group" aria-label={label}>
      <span className="label">{label}</span>
      <div className="colorfield">
        <input className="picker" type="color" aria-label={`${label}: pick a colour`} value={value} onChange={(e) => onChange(e.target.value)} />
        <input
          type="text"
          className="hex"
          aria-label={`${label}: hex value`}
          value={draft}
          maxLength={7}
          spellCheck={false}
          aria-invalid={!HEX.test(draft)}
          onChange={(e) => {
            const v = e.target.value.trim();
            setDraft(v);
            if (HEX.test(v)) onChange(v.toLowerCase());
          }}
          onBlur={() => setDraft(value)}
        />
        <div className="swatches">
          {SWATCHES.map((c) => (
            <button key={c} type="button" className={`swatch ${c === value.toLowerCase() ? 'on' : ''}`} style={{ background: c }} aria-label={`Use ${c}`} title={c} onClick={() => onChange(c)} />
          ))}
        </div>
      </div>
    </div>
  );
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; disabled?: boolean; hint?: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} disabled={o.disabled} title={o.hint} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Select<T extends string | number>({
  label,
  value,
  options,
  onChange,
  hint,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  hint?: string;
}) {
  return (
    <Field label={label} hint={hint}>
      <select
        value={String(value)}
        onChange={(e) => {
          const picked = options.find((o) => String(o.value) === e.target.value);
          if (picked) onChange(picked.value);
        }}
      >
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );
}
