import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api } from './api';
import { JobList, useJobs } from './Jobs';
import type { AiConfig, Options, Plan, Settings } from './types';
import { Card, ColorField, Field, formatDuration, formatEstimate, Segmented, Select, Slider } from './ui';

const STORAGE_KEY = 'emmedue7.settings.v1';
const LONG_RENDER_SECONDS = 30 * 60;

function loadSaved(defaults: Settings, options: Options): Settings {
  try {
    const saved = { ...defaults, ...JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') } as Settings;
    const known = new Set(options.fonts.map((f) => f.id));
    if (!known.has(saved.bodyFont)) saved.bodyFont = defaults.bodyFont;
    if (!known.has(saved.titleFont)) saved.titleFont = defaults.titleFont;
    // The prompt lives in ai-video.json on the server, not in the browser
    saved.aiPrompt = '';
    if (saved.background === 'ai' && !options.ai.available) saved.background = 'physarum';
    return saved;
  } catch {
    return defaults;
  }
}

// Distinct family names so the preview faces never replace the UI's own Roboto
const previewFamily = (id: string, kind = 'sans-serif') => `${JSON.stringify(`e7 ${id}`)}, ${JSON.stringify(id)}, ${kind}`;

const fontCss = (options: Options) =>
  options.fonts
    .flatMap((f) => [
      `@font-face{font-family:${JSON.stringify(`e7 ${f.id}`)};font-weight:400;font-display:swap;src:url(${api.fontUrl(f.id, 'regular')})}`,
      `@font-face{font-family:${JSON.stringify(`e7 ${f.id}`)};font-weight:700;font-display:swap;src:url(${api.fontUrl(f.id, 'bold')})}`,
    ])
    .join('\n');

const letter = (i: number) => String.fromCharCode(65 + i);

function audioDurationOf(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const el = new Audio();
    el.preload = 'metadata';
    el.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      Number.isFinite(el.duration) ? resolve(el.duration) : reject(new Error('unknown duration'));
    };
    el.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('This file could not be read as audio.'));
    };
    el.src = url;
  });
}

export default function App() {
  const [options, setOptions] = useState<Options | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [audio, setAudio] = useState<{ file: File; duration: number } | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [showScreens, setShowScreens] = useState(false);
  const [aiSaved, setAiSaved] = useState<AiConfig | null>(null);
  const [promptText, setPromptText] = useState('');
  const [promptNote, setPromptNote] = useState<{ ok: boolean; text: string } | null>(null);
  const { jobs, error: jobsError, refresh } = useJobs();
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api
      .options()
      .then((o) => {
        setOptions(o);
        setSettings(loadSaved(o.defaults, o));
      })
      .catch((e: Error) => setLoadError(e.message));
    api
      .aiConfig()
      .then((c) => {
        setAiSaved(c);
        setPromptText(c.prompt);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (settings) localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...settings, aiPrompt: '' }));
  }, [settings]);

  // What is sent to the server: the settings plus the prompt currently in the editor
  const effective = useMemo(() => (settings ? { ...settings, aiPrompt: promptText.trim() } : null), [settings, promptText]);

  // Live timeline / duration estimate (debounced)
  useEffect(() => {
    if (!effective) return;
    const ctrl = new AbortController();
    const t = window.setTimeout(() => {
      api
        .plan(effective, audio?.duration ?? null, ctrl.signal)
        .then((p) => {
          setPlan(p);
          setPlanError(null);
        })
        .catch((e: Error) => e.name !== 'AbortError' && setPlanError(e.message));
    }, 350);
    return () => {
      window.clearTimeout(t);
      ctrl.abort();
    };
  }, [effective, audio]);

  // Show a freshly finished job in the player
  useEffect(() => {
    if (!pendingId) return;
    const job = jobs.find((j) => j.id === pendingId);
    if (job?.status === 'done') {
      setSelectedId(job.id);
      setPendingId(null);
    } else if (job && (job.status === 'failed' || job.status === 'cancelled')) {
      setPendingId(null);
    }
  }, [jobs, pendingId]);

  const set = useCallback(<K extends keyof Settings>(key: K, value: Settings[K]) => setSettings((s) => (s ? { ...s, [key]: value } : s)), []);

  const wordCount = useMemo(() => (settings?.text.match(/\S+/g) || []).length, [settings?.text]);
  const selectedJob = jobs.find((j) => j.id === selectedId) ?? null;

  if (loadError) return <main className="page"><p className="error">Could not reach the server: {loadError}</p></main>;
  if (!options || !settings) return <main className="page"><p className="hint">Loading…</p></main>;

  const hasContent = settings.title.trim() !== '' || settings.text.trim() !== '';
  const ai = settings.background === 'ai';
  const promptEmpty = ai && promptText.trim() === '';
  const promptDirty = aiSaved !== null && promptText.trim() !== aiSaved.prompt;
  const canSubmit = hasContent && !submitting && !promptEmpty;
  const pointOptions = Array.from({ length: options.pointCount }, (_, i) => ({ value: i, label: `Point ${letter(i)}` }));
  const fontOptions = options.fonts.map((f) => ({ value: f.id, label: f.label }));
  const fontKind = (id: string) => options.fonts.find((f) => f.id === id)?.kind ?? 'sans-serif';
  const sampleTitle = settings.title.trim() || 'On conscience and cloning';
  const sampleBody = settings.text.split('\n').filter((l) => l.trim()).slice(0, 2);

  const submit = async (preview: boolean) => {
    if (!effective) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const job = await api.createJob(effective, audio?.file ?? null, preview);
      setPendingId(job.id);
      await refresh();
    } catch (e) {
      setSubmitError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const savePrompt = async () => {
    setPromptNote(null);
    try {
      const saved = await api.saveAiConfig(promptText.trim());
      setAiSaved(saved);
      setPromptText(saved.prompt);
      setPromptNote({ ok: true, text: 'Saved as the default prompt (ai-video.json).' });
    } catch (e) {
      setPromptNote({ ok: false, text: (e as Error).message });
    }
  };

  const restorePrompt = async (builtIn: boolean) => {
    setPromptNote(null);
    try {
      const cfg = builtIn ? await api.resetAiConfig() : aiSaved;
      if (!cfg) return;
      setAiSaved(cfg);
      setPromptText(cfg.prompt);
      if (builtIn) setPromptNote({ ok: true, text: 'Restored the built-in prompt.' });
    } catch (e) {
      setPromptNote({ ok: false, text: (e as Error).message });
    }
  };

  const onTextFile = async (file: File) => {
    const raw = (await file.text()).replace(/\r\n?/g, '\n').trim();
    const [first, ...rest] = raw.split('\n');
    // "title, blank line, body" is the format of the example text
    if (rest[0] !== undefined && rest[0].trim() === '' && first.length <= 120) {
      setSettings((s) => (s ? { ...s, title: first.trim(), text: rest.join('\n').trim() } : s));
    } else {
      set('text', raw);
    }
  };

  const onAudioFile = async (file: File | undefined) => {
    setAudioError(null);
    if (!file) return;
    try {
      setAudio({ file, duration: await audioDurationOf(file) });
    } catch (e) {
      setAudio(null);
      setAudioError((e as Error).message);
    }
  };

  const longRender = plan && plan.estimatedRenderSeconds > LONG_RENDER_SECONDS;
  const audioShort = plan && audio && plan.stretch <= 0.4 + 1e-6;

  return (
    <main className="page">
      <style>{fontCss(options)}</style>
      <header className="top">
        <h1>emmedue<span>7</span></h1>
        <p>Turn words into slow, living video.</p>
      </header>

      <div className="layout">
        <div className="col">
          <Card title="Text" hint="A title and the main text. A blank line starts a new screen; long passages are split automatically.">
            <Field label="Title">
              <input type="text" value={settings.title} maxLength={200} placeholder="on conscience and cloning" onChange={(e) => set('title', e.target.value)} />
            </Field>
            <Field label={`Main text · ${wordCount} words`}>
              <textarea rows={12} value={settings.text} placeholder={'you speak with a voice\nthat is the voice of your thoughts,\n…'} onChange={(e) => set('text', e.target.value)} />
            </Field>
            <div className="row">
              <button className="btn small" type="button" onClick={() => document.getElementById('txt-input')?.click()}>
                Load .txt file
              </button>
              <input id="txt-input" type="file" accept=".txt,text/plain" hidden onChange={(e) => e.target.files?.[0] && onTextFile(e.target.files[0])} />
              <span className="hint">First line is used as the title if it is followed by a blank line.</span>
            </div>
          </Card>

          <Card title="Audio (optional)" hint="Upload an mp3 (or other audio). The text is stretched to span the recording and the audio fades in and out.">
            <div className="row">
              <button className="btn small" type="button" onClick={() => fileInput.current?.click()}>
                {audio ? 'Replace audio' : 'Choose audio file'}
              </button>
              <input ref={fileInput} type="file" accept="audio/*,.mp3,.m4a,.wav,.ogg,.flac" hidden onChange={(e) => onAudioFile(e.target.files?.[0])} />
              {audio && (
                <>
                  <span>
                    {audio.file.name} · {formatDuration(audio.duration)}
                  </span>
                  <button
                    className="btn small ghost"
                    type="button"
                    onClick={() => {
                      setAudio(null);
                      if (fileInput.current) fileInput.current.value = '';
                    }}
                  >
                    Remove
                  </button>
                </>
              )}
            </div>
            {audioError && <p className="error small">{audioError}</p>}
            {audio && plan && <p className="hint">Text speed adjusted ×{(1 / plan.stretch).toFixed(2)} to match the audio.</p>}
            {audioShort && <p className="warn small">The audio is much shorter than the text needs; the video will be longer than the audio.</p>}
          </Card>

          <Card title="Text appearance" hint="Font and colour of the title and of the main text. The preview uses the same fonts as the video.">
            <div className="grid2">
              <Select label="Title font" value={settings.titleFont} options={fontOptions} onChange={(v) => set('titleFont', v)} />
              <ColorField label="Title colour" value={settings.titleColor} onChange={(v) => set('titleColor', v)} />
              <Select label="Text font" value={settings.bodyFont} options={fontOptions} onChange={(v) => set('bodyFont', v)} />
              <ColorField label="Text colour" value={settings.bodyColor} onChange={(v) => set('bodyColor', v)} />
            </div>
            <div className="textpreview" aria-label="Preview of the text style">
              <div className="tp-title" style={{ fontFamily: previewFamily(settings.titleFont, fontKind(settings.titleFont)), color: settings.titleColor }}>
                {sampleTitle}
              </div>
              <div className="tp-body" style={{ fontFamily: previewFamily(settings.bodyFont, fontKind(settings.bodyFont)), color: settings.bodyColor }}>
                {(sampleBody.length ? sampleBody : ['you speak with a voice', 'that is the voice of your thoughts,']).map((l, i) => (
                  <p key={i}>{l}</p>
                ))}
              </div>
            </div>
          </Card>

          <Card title="Background" hint="What runs behind the text: the living physarum simulation, or a looping video generated by Gemini.">
            <Segmented
              label="Background type"
              value={settings.background}
              onChange={(v) => set('background', v)}
              options={[
                { value: 'physarum', label: 'Physarum simulation' },
                { value: 'ai', label: 'AI video (Gemini)', disabled: !options.ai.available, hint: options.ai.available ? undefined : 'Set GEMINI_API_KEY to enable' },
              ]}
            />
            {!options.ai.available && (
              <p className="hint">
                AI video is off: add your Gemini API key as <code>GEMINI_API_KEY</code> in the <code>.env</code> file and restart (see the README).
              </p>
            )}

            {ai ? (
              <>
                <Field label="Prompt" hint="Describes the background clip. Stored in ai-video.json, so it is the default for every video.">
                  <textarea rows={7} value={promptText} maxLength={4000} onChange={(e) => setPromptText(e.target.value)} aria-invalid={promptEmpty} />
                </Field>
                <div className="row">
                  <button className="btn small" type="button" disabled={promptEmpty || !promptDirty} onClick={savePrompt}>
                    Save as default
                  </button>
                  <button className="btn small ghost" type="button" disabled={!promptDirty} onClick={() => restorePrompt(false)}>
                    Undo changes
                  </button>
                  <button className="btn small ghost" type="button" onClick={() => restorePrompt(true)}>
                    Built-in prompt
                  </button>
                </div>
                {promptNote && <p className={`small ${promptNote.ok ? 'hint' : 'error'}`}>{promptNote.text}</p>}
                {promptEmpty && <p className="error small">The prompt must not be empty.</p>}
                <div className="grid2">
                  <Slider
                    label="Clip length"
                    min={options.ai.minDuration}
                    max={options.ai.maxDuration}
                    step={1}
                    value={settings.aiDuration}
                    onChange={(v) => set('aiDuration', v)}
                    unit=" s"
                    hint="Looped seamlessly to the length of the video. Longer clips repeat less often."
                  />
                  <Select label="Clip resolution" value={settings.aiResolution} options={options.ai.resolutions.map((r) => ({ value: r, label: r }))} onChange={(v) => set('aiResolution', v)} hint="Higher resolution takes longer to generate." />
                </div>
                <div className="row">
                  <button className="btn small" type="button" onClick={() => set('aiVariant', settings.aiVariant + 1)}>
                    🎲 New variation
                  </button>
                  <span className="hint">The same prompt and settings reuse the clip you already generated. Use this to get a different one.</span>
                </div>
              </>
            ) : (
              <>
                <div className="grid2">
                  <Select label="Colors" value={settings.colorMode} options={options.colorModes.map((c) => ({ value: c.id, label: c.label }))} onChange={(v) => set('colorMode', v)} />
                  <Select
                    label="Motion style"
                    value={settings.speed}
                    options={[
                      { value: 1, label: 'Calm (slow motion)' },
                      { value: 2, label: 'Original speed' },
                      { value: 3, label: 'Fast' },
                    ]}
                    onChange={(v) => set('speed', v)}
                    hint="Faster looks livelier but renders slower."
                  />
                  <Select label="Pen behaviour (near the pen)" value={settings.penPoint} options={pointOptions} onChange={(v) => set('penPoint', v)} />
                  <Select label="Background behaviour" value={settings.bgPoint} options={pointOptions} onChange={(v) => set('bgPoint', v)} />
                </div>
                <Slider label="Pen size" min={0.1} max={0.85} step={0.01} value={settings.penSize} onChange={(v) => set('penSize', v)} hint="Size of the area where the pen behaviour applies." />
                <Slider label="Pen movement" min={0} max={3} step={0.05} value={settings.motion} onChange={(v) => set('motion', v)} zeroLabel="still" hint="How fast the invisible pen wanders around." />
                <Slider label="Ripple every" min={0} max={30} step={1} value={settings.waveEvery} onChange={(v) => set('waveEvery', v)} unit=" s" zeroLabel="off" />
                <Slider label="Change behaviour every" min={0} max={120} step={5} value={settings.morphEvery} onChange={(v) => set('morphEvery', v)} unit=" s" zeroLabel="never" hint="Cycles through the behaviour points and re-seeds particles." />
                <div className="row">
                  <Field label="Random seed">
                    <input type="number" min={0} value={settings.seed} onChange={(e) => set('seed', Number(e.target.value) || 0)} />
                  </Field>
                  <button className="btn small" type="button" onClick={() => set('seed', Math.floor(Math.random() * 1_000_000))}>
                    🎲 New seed
                  </button>
                </div>
              </>
            )}

            <div className="grid2">
              <Slider label="Darken for legibility" min={0} max={0.8} step={0.05} value={settings.dim} onChange={(v) => set('dim', v)} />
              <Slider label="Blur" min={0} max={20} step={0.5} value={settings.blur} onChange={(v) => set('blur', v)} zeroLabel="off" hint="Gaussian blur of the background only, in pixels at 720p. The text stays sharp." />
            </div>
          </Card>

          <Card title="Text timing & style" hint="Lines of a screen fade in one after another. Reading time is based on the number of words.">
            <Slider label="Reading speed" min={0.8} max={4} step={0.1} value={settings.wordsPerSecond} onChange={(v) => set('wordsPerSecond', v)} unit=" words/s" />
            <Slider label="Max lines per screen" min={1} max={12} step={1} value={settings.linesPerScreen} onChange={(v) => set('linesPerScreen', v)} />
            <Slider label="Delay between lines" min={0.2} max={3} step={0.1} value={settings.lineDelay} onChange={(v) => set('lineDelay', v)} unit=" s" />
            <div className="grid2">
              <Slider label="Fade in" min={0.2} max={2.5} step={0.1} value={settings.fadeIn} onChange={(v) => set('fadeIn', v)} unit=" s" />
              <Slider label="Fade out" min={0.2} max={2.5} step={0.1} value={settings.fadeOut} onChange={(v) => set('fadeOut', v)} unit=" s" />
              <Slider label="Minimum per screen" min={1} max={10} step={0.5} value={settings.minScreenSeconds} onChange={(v) => set('minScreenSeconds', v)} unit=" s" />
              <Slider label="Pause between screens" min={0} max={3} step={0.1} value={settings.gap} onChange={(v) => set('gap', v)} unit=" s" />
              <Slider label="Title duration" min={2} max={12} step={0.5} value={settings.titleSeconds} onChange={(v) => set('titleSeconds', v)} unit=" s" />
              <Slider label="Intro (visuals only)" min={0} max={10} step={0.5} value={settings.leadIn} onChange={(v) => set('leadIn', v)} unit=" s" />
              <Slider label="Outro (visuals only)" min={0} max={10} step={0.5} value={settings.outro} onChange={(v) => set('outro', v)} unit=" s" />
              <Slider label="Text size" min={0.6} max={1.4} step={0.05} value={settings.fontScale} onChange={(v) => set('fontScale', v)} unit="×" />
            </div>
          </Card>

          <Card title="Output">
            <div className="grid2">
              <Select label="Format" value={settings.format} options={options.formats.map((f) => ({ value: f.id, label: f.label }))} onChange={(v) => set('format', v)} hint={ai ? 'Gemini renders 16:9 or 9:16; the clip is cropped to fit other formats.' : undefined} />
              {!ai && <Select label="Simulation quality" value={settings.quality} options={options.qualities.map((q) => ({ value: q.id, label: q.label }))} onChange={(v) => set('quality', v)} hint="Higher quality = finer veins, much longer rendering on CPU." />}
            </div>
            {!ai && <Slider label="Particle density" min={2} max={8} step={0.5} value={settings.density} onChange={(v) => set('density', v)} hint="Particles per pixel. Lower is faster but sparser." />}
          </Card>
        </div>

        <aside className="col sticky">
          <Card title="Your video">
            {plan ? (
              <dl className="stats">
                <div>
                  <dt>Length</dt>
                  <dd>{formatDuration(plan.duration)}</dd>
                </div>
                <div>
                  <dt>Screens</dt>
                  <dd>{plan.screens.length}</dd>
                </div>
                <div>
                  <dt>Render time</dt>
                  <dd>≈ {formatEstimate(plan.estimatedRenderSeconds)}</dd>
                </div>
              </dl>
            ) : (
              <p className="hint">Calculating…</p>
            )}
            {planError && <p className="error small">{planError}</p>}
            {longRender && !ai && <p className="warn small">This will take a long time on CPU. Consider “Draft” quality, fewer particles, or a shorter text.</p>}
            {ai && plan?.ai && (
              <p className="hint">
                {plan.ai.cached
                  ? 'This clip was generated before and is reused, so no new Gemini request is made.'
                  : 'A new clip is generated with Gemini (uses your API quota). The preview and the final video then share it.'}
              </p>
            )}
            <div className="row">
              <button className="btn" disabled={!canSubmit} onClick={() => submit(true)}>
                Quick preview (6 s)
              </button>
              <button className="btn primary" disabled={!canSubmit} onClick={() => submit(false)}>
                Generate video
              </button>
            </div>
            {submitError && <p className="error small">{submitError}</p>}
            {plan && plan.screens.length > 0 && (
              <>
                <button className="link" type="button" onClick={() => setShowScreens((v) => !v)}>
                  {showScreens ? 'Hide' : 'Show'} timeline
                </button>
                {showScreens && (
                  <ol className="timeline">
                    {plan.screens.map((s, i) => (
                      <li key={i}>
                        <time>
                          {formatDuration(s.start)}–{formatDuration(s.end)}
                        </time>
                        <span>{s.lines.slice(0, 2).join(' / ')}{s.lines.length > 2 ? ' …' : ''}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </>
            )}
          </Card>

          {selectedJob && (
            <Card title={selectedJob.kind === 'preview' ? 'Preview' : 'Result'}>
              <video key={selectedJob.id} className="player" src={api.videoUrl(selectedJob.id)} controls autoPlay loop={selectedJob.kind === 'preview'} />
            </Card>
          )}

          <Card title="Renders">
            {jobsError && <p className="error small">{jobsError}</p>}
            <JobList jobs={jobs} selectedId={selectedId} onSelect={setSelectedId} onChanged={refresh} />
          </Card>
        </aside>
      </div>
    </main>
  );
}
