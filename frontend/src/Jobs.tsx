import { useEffect, useRef, useState } from 'react';

import { api } from './api';
import type { Job } from './types';
import { formatDuration, formatEstimate } from './ui';

const ACTIVE = new Set(['queued', 'running']);

export function useJobs() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number>(0);

  useEffect(() => {
    let stopped = false;
    const tick = async () => {
      try {
        const list = await api.jobs();
        if (stopped) return;
        setJobs(list);
        setError(null);
        timer.current = window.setTimeout(tick, list.some((j) => ACTIVE.has(j.status)) ? 1500 : 8000);
      } catch (e) {
        if (stopped) return;
        setError((e as Error).message);
        timer.current = window.setTimeout(tick, 5000);
      }
    };
    tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer.current);
    };
  }, []);

  const refresh = async () => setJobs(await api.jobs());
  return { jobs, error, refresh };
}

function eta(job: Job): string | null {
  if (job.status !== 'running' || !job.startedAt || job.progress < 0.03) return null;
  const elapsed = (Date.now() - new Date(job.startedAt).getTime()) / 1000;
  const remaining = (elapsed / job.progress) * (1 - job.progress);
  return `${formatEstimate(remaining)} left`;
}

const STATUS_LABEL: Record<string, string> = {
  queued: 'Queued',
  running: 'Rendering',
  done: 'Ready',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

interface Props {
  jobs: Job[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onChanged: () => void;
}

export function JobList({ jobs, selectedId, onSelect, onChanged }: Props) {
  if (!jobs.length) return <p className="hint">Nothing rendered yet. Start with a quick preview.</p>;

  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } finally {
      onChanged();
    }
  };

  return (
    <ul className="jobs">
      {jobs.map((job) => (
        <li key={job.id} className={`job ${job.id === selectedId ? 'selected' : ''}`}>
          <button className="job-main" disabled={job.status !== 'done'} onClick={() => onSelect(job.id)}>
            <strong>{job.title || 'Untitled'}</strong>
            <span className="meta">
              <span className={`badge ${job.kind}`}>{job.kind === 'preview' ? 'preview' : 'video'}</span>
              <span className={`status ${job.status}`}>{STATUS_LABEL[job.status]}</span>
              <span>{formatDuration(job.duration)}</span>
              {job.hasAudio && job.kind === 'video' && <span>♪</span>}
              {job.status === 'running' && job.stage === 'ai' && <span>generating AI clip…</span>}
              {eta(job) && <span>{eta(job)}</span>}
            </span>
          </button>
          {ACTIVE.has(job.status) && (
            <div className={`progress ${job.status === 'running' && job.stage === 'ai' ? 'indeterminate' : ''}`}>
              <div style={{ width: `${Math.round(job.progress * 100)}%` }} />
            </div>
          )}
          {job.error && <p className="error small">{job.error}</p>}
          <div className="job-actions">
            {job.status === 'done' && job.kind === 'video' && (
              <a className="btn small" href={api.downloadUrl(job.id)}>
                Download
              </a>
            )}
            {ACTIVE.has(job.status) && (
              <button className="btn small" onClick={() => act(() => api.cancel(job.id))}>
                Cancel
              </button>
            )}
            {!ACTIVE.has(job.status) && (
              <button className="btn small ghost" onClick={() => act(() => api.remove(job.id))}>
                Delete
              </button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
