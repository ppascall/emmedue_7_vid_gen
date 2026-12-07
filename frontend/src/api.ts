import type { AiConfig, Job, Options, Plan, Settings } from './types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body as T;
}

export const api = {
  options: () => request<Options>('/api/options'),

  plan: (settings: Settings, audioDuration: number | null, signal?: AbortSignal) =>
    request<Plan>('/api/plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings, audioDuration }),
      signal,
    }),

  jobs: () => request<Job[]>('/api/jobs'),

  aiConfig: () => request<AiConfig>('/api/ai/config'),
  saveAiConfig: (prompt: string) =>
    request<AiConfig>('/api/ai/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt }) }),
  resetAiConfig: () => request<AiConfig>('/api/ai/config', { method: 'DELETE' }),
  fontUrl: (id: string, weight: 'regular' | 'bold') => `/api/fonts/${encodeURIComponent(id)}/${weight}`,

  createJob: (settings: Settings, audio: File | null, preview: boolean) => {
    const form = new FormData();
    form.set('settings', JSON.stringify(settings));
    if (preview) form.set('preview', '1');
    if (audio) form.set('audio', audio);
    return request<Job>('/api/jobs', { method: 'POST', body: form });
  },

  cancel: (id: string) => request<Job>(`/api/jobs/${id}/cancel`, { method: 'POST' }),
  remove: (id: string) => request<void>(`/api/jobs/${id}`, { method: 'DELETE' }),
  videoUrl: (id: string) => `/api/jobs/${id}/video`,
  downloadUrl: (id: string) => `/api/jobs/${id}/download`,
};
