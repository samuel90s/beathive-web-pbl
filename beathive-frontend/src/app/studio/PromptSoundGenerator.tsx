'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

type GenerationStatus = 'idle' | 'submitting' | 'queued' | 'processing' | 'completed' | 'error';

type GenerationResult = {
  id: string;
  prompt: string;
  translated_prompt?: string;
  final_prompt?: string;
  duration: number;
  steps: number;
  guidance_scale: number;
  seed: number;
  source_language?: string;
  source_language_origin?: string;
  source_language_confidence?: number | null;
  generation_time_seconds?: number;
  audio_path?: string;
  audio_url: string;
};

type JobStatusResponse = Partial<GenerationResult> & {
  id: string;
  status: string;
  queue_position?: number;
  error?: string;
  detail?: string;
};

const AUDIOLDM_API_URL = (process.env.NEXT_PUBLIC_AUDIOLDM_API_URL || 'http://localhost:5000').replace(/\/$/, '');
const AUDIOLDM_API_KEY = process.env.NEXT_PUBLIC_AUDIOLDM_API_KEY || '';

const apiHeaders: Record<string, string> = {
  'Content-Type': 'application/json',
  ...(AUDIOLDM_API_KEY ? { 'X-API-Key': AUDIOLDM_API_KEY } : {}),
};

const inputCls = 'w-full px-3 py-2 input-dark rounded-xl text-sm';
const labelCls = 'block text-xs font-medium text-[#6b6f82] mb-1';

const DURATIONS = [2.5, 5, 7.5, 10, 12.5, 15, 17.5, 20];
const SOURCE_LANGUAGES = [
  { value: 'auto', label: 'Auto detect' },
  { value: 'ind_Latn', label: 'Indonesian' },
  { value: 'eng_Latn', label: 'English' },
  { value: 'jav_Latn', label: 'Javanese' },
  { value: 'sun_Latn', label: 'Sundanese' },
  { value: 'zsm_Latn', label: 'Malay' },
];

type Props = {
  onUseGeneratedFile?: (file: File, title: string, description: string) => void;
};

export default function PromptSoundGenerator({ onUseGeneratedFile }: Props) {
  const [prompt, setPrompt] = useState('');
  const [duration, setDuration] = useState(5);
  const [steps, setSteps] = useState(200);
  const [guidanceScale, setGuidanceScale] = useState(2.5);
  const [seed, setSeed] = useState(42);
  const [translate, setTranslate] = useState(true);
  const [enhance, setEnhance] = useState(true);
  const [sourceLanguage, setSourceLanguage] = useState('auto');

  const [status, setStatus] = useState<GenerationStatus>('idle');
  const [jobId, setJobId] = useState<string | null>(null);
  const [queuePosition, setQueuePosition] = useState<number | null>(null);
  const [result, setResult] = useState<GenerationResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeJobRef = useRef<string | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    activeJobRef.current = null;
  }, []);

  const pollJob = useCallback(async (id: string) => {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      const res = await fetch(`${AUDIOLDM_API_URL}/api/v1/jobs/${id}`, {
        headers: apiHeaders,
        signal: controller.signal,
      });
      clearTimeout(timeout);

      const data = (await res.json().catch(() => ({}))) as JobStatusResponse;
      if (!res.ok) throw new Error(data.error || `Polling gagal (${res.status})`);

      if (data.status === 'completed') {
        setResult(data as GenerationResult);
        setStatus('completed');
        setQueuePosition(null);
        activeJobRef.current = null;
        return;
      }

      if (data.status === 'failed') {
        setError(data.detail || data.error || 'AudioLDM gagal membuat audio.');
        setStatus('error');
        activeJobRef.current = null;
        return;
      }

      setStatus(data.status === 'queued' ? 'queued' : 'processing');
      setQueuePosition(data.queue_position ?? null);

      if (activeJobRef.current === id) {
        pollTimerRef.current = setTimeout(() => pollJob(id), 2_500);
      }
    } catch (err: any) {
      if (activeJobRef.current !== id) return;
      setError(err?.name === 'AbortError' ? 'Polling timeout. Silakan coba generate ulang.' : err?.message || 'Gagal memeriksa status job.');
      setStatus('error');
      activeJobRef.current = null;
    }
  }, []);

  useEffect(() => () => stopPolling(), [stopPolling]);

  const handleGenerate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!prompt.trim()) {
      setError('Prompt wajib diisi.');
      return;
    }

    stopPolling();
    setResult(null);
    setError(null);
    setJobId(null);
    setQueuePosition(null);
    setStatus('submitting');

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      const res = await fetch(`${AUDIOLDM_API_URL}/api/v1/generate`, {
        method: 'POST',
        headers: apiHeaders,
        body: JSON.stringify({
          prompt: prompt.trim().slice(0, 500),
          duration,
          steps,
          guidance_scale: guidanceScale,
          seed,
          translate,
          enhance,
          source_language: sourceLanguage,
          n_candidate_gen_per_text: 1,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeout);

      const data = (await res.json().catch(() => ({}))) as { status?: string; id?: string; queue_position?: number; error?: string };
      if (!res.ok) throw new Error(data.error || `Generate gagal (${res.status})`);
      if (!data.id) throw new Error('Respons generate tidak valid.');

      const newJobId = data.id;
      activeJobRef.current = newJobId;
      setJobId(newJobId);
      setStatus(data.status === 'queued' ? 'queued' : 'processing');
      setQueuePosition(data.queue_position ?? null);
      pollTimerRef.current = setTimeout(() => pollJob(newJobId), 2_000);
    } catch (err: any) {
      setError(err?.name === 'AbortError' ? 'Request generate timeout. AudioLDM mungkin masih loading model.' : err?.message || 'Gagal mengirim prompt.');
      setStatus('error');
      activeJobRef.current = null;
    }
  };

  const handleUseInUpload = async () => {
    if (!result) return;
    setImporting(true);
    setError(null);

    try {
      const res = await fetch(result.audio_url);
      if (!res.ok) throw new Error(`Gagal mengunduh audio (${res.status})`);
      const blob = await res.blob();
      const file = new File([blob], `${result.id}.wav`, { type: blob.type || 'audio/wav' });
      const title = result.prompt.trim().slice(0, 120) || `AI Sound ${result.id.slice(0, 6)}`;
      onUseGeneratedFile?.(file, title, result.prompt.trim());
    } catch (err: any) {
      setError(err?.message === 'Failed to fetch' ? 'Gagal mengambil audio. Pastikan Flask AudioLDM sudah mengizinkan CORS.' : err?.message || 'Gagal menyiapkan file untuk upload.');
    } finally {
      setImporting(false);
    }
  };

  const handleReset = () => {
    stopPolling();
    setResult(null);
    setError(null);
    setJobId(null);
    setQueuePosition(null);
    setStatus('idle');
  };

  const isBusy = status === 'submitting' || status === 'queued' || status === 'processing';

  return (
    <div className="card rounded-2xl border border-rim p-6">
      <div className="flex items-start gap-3 mb-6">
        <div className="w-11 h-11 rounded-2xl bg-accent/10 border border-accent/20 flex items-center justify-center flex-shrink-0">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#F7941D" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3L12 3Z"/>
          </svg>
        </div>
        <div>
          <h2 className="text-base font-semibold text-white">AI Sound Effect Generator</h2>
          <p className="text-xs text-[#5a5d72] mt-1 leading-relaxed">
            Tulis deskripsi suara dalam bahasa Indonesia atau Inggris, lalu AudioLDM akan membuatkan file WAV untuk kamu.
          </p>
        </div>
      </div>

      {error && (
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          <svg className="w-4 h-4 mt-0.5 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleGenerate} className="space-y-5">
        <div>
          <label htmlFor="ai-prompt" className={labelCls}>
            Prompt <span className="text-[#4a4d5e] font-normal">({prompt.length}/500)</span>
          </label>
          <textarea
            id="ai-prompt"
            value={prompt}
            onChange={e => setPrompt(e.target.value.slice(0, 500))}
            rows={3}
            placeholder="Contoh: whoosh cepat untuk transisi logo, suara hujan deras di atap seng, magical sparkle notification"
            className={`${inputCls} resize-none`}
            disabled={isBusy}
            required
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className={labelCls}>Durasi</label>
            <select value={duration} onChange={e => setDuration(Number(e.target.value))} className={`${inputCls} bg-lift`} disabled={isBusy}>
              {DURATIONS.map(d => <option key={d} value={d}>{d} detik</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls}>Bahasa Sumber</label>
            <select value={sourceLanguage} onChange={e => setSourceLanguage(e.target.value)} className={`${inputCls} bg-lift`} disabled={isBusy}>
              {SOURCE_LANGUAGES.map(lang => <option key={lang.value} value={lang.value}>{lang.label}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls}>Steps <span className="text-[#4a4d5e] font-normal">({steps})</span></label>
            <input type="range" min={10} max={200} step={10} value={steps} onChange={e => setSteps(Number(e.target.value))} disabled={isBusy} className="w-full accent-[#F7941D]" />
          </div>
          <div>
            <label className={labelCls}>Guidance Scale <span className="text-[#4a4d5e] font-normal">({guidanceScale})</span></label>
            <input type="range" min={1} max={10} step={0.5} value={guidanceScale} onChange={e => setGuidanceScale(Number(e.target.value))} disabled={isBusy} className="w-full accent-[#F7941D]" />
          </div>
          <div>
            <label className={labelCls}>Seed</label>
            <input type="number" min={0} step={1} value={seed} onChange={e => setSeed(Number(e.target.value))} className={inputCls} disabled={isBusy} />
          </div>
        </div>

        <div className="flex flex-wrap gap-3">
          <label className="flex items-center gap-2 text-xs text-[#c4c6d8]">
            <input type="checkbox" checked={translate} onChange={e => setTranslate(e.target.checked)} disabled={isBusy} className="accent-[#F7941D]" />
            Terjemahkan ke Inggris
          </label>
          <label className="flex items-center gap-2 text-xs text-[#c4c6d8]">
            <input type="checkbox" checked={enhance} onChange={e => setEnhance(e.target.checked)} disabled={isBusy} className="accent-[#F7941D]" />
            Enhance recording quality
          </label>
        </div>

        <button
          type="submit"
          disabled={isBusy}
          className="w-full py-3 btn-accent rounded-xl text-sm font-semibold disabled:opacity-50 flex items-center justify-center gap-2"
        >
          {isBusy ? <><div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" /> Generating...</> : 'Generate Sound Effect'}
        </button>
      </form>

      {isBusy && (
        <div className="mt-5 rounded-xl border border-accent/20 bg-accent/[0.06] px-4 py-3 text-sm text-accent-bright">
          {status === 'submitting' && 'Mengirim prompt ke AudioLDM...'}
          {status === 'queued' && `Menunggu antrean${queuePosition !== null ? ` (posisi ${queuePosition + 1})` : '...'}`}
          {status === 'processing' && 'AudioLDM sedang membuat audio. Proses ini bisa memakan waktu beberapa menit.'}
          {jobId && <span className="ml-2 text-xs text-[#6b6f82]">Job ID: {jobId}</span>}
        </div>
      )}

      {result && status === 'completed' && (
        <div className="mt-5 rounded-xl border border-teal-500/20 bg-teal-500/10 p-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-teal-500/15 border border-teal-500/25 flex items-center justify-center flex-shrink-0">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#00A79D" strokeWidth="2.5" strokeLinecap="round"><polyline points="20 6 9 17 4 12"/></svg>
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-white">Audio berhasil dibuat</p>
              <p className="text-xs text-[#6b6f82] mt-0.5">Prompt: {result.prompt}</p>
              {result.translated_prompt && <p className="text-xs text-[#6b6f82] mt-0.5">Translated: {result.translated_prompt}</p>}
            </div>
          </div>

          <audio controls src={result.audio_url} className="mt-4 w-full" preload="metadata" />

          <div className="mt-3 grid grid-cols-2 gap-2 text-[11px] text-[#5a5d72]">
            <span>Durasi: {result.duration} detik</span>
            <span>Steps: {result.steps}</span>
            <span>Seed: {result.seed}</span>
            <span>Guidance: {result.guidance_scale}</span>
            {typeof result.generation_time_seconds === 'number' && (
              <span className="col-span-2">Waktu generate: {result.generation_time_seconds} detik</span>
            )}
          </div>

          <div className="mt-4 flex flex-col sm:flex-row gap-2">
            <a
              href={result.audio_url}
              download={`${result.id}.wav`}
              className="flex-1 py-2.5 rounded-xl border border-rim text-[#c4c6d8] hover:border-white/15 hover:bg-white/[0.04] text-sm font-medium flex items-center justify-center gap-2 transition-colors"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              Download WAV
            </a>
            {onUseGeneratedFile && (
              <button
                type="button"
                onClick={handleUseInUpload}
                disabled={importing}
                className="flex-1 py-2.5 btn-accent rounded-xl text-sm font-medium disabled:opacity-50 flex items-center justify-center gap-2"
              >
                {importing ? <><div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" /> Menyiapkan...</> : 'Lanjutkan ke Upload'}
              </button>
            )}
          </div>
        </div>
      )}

      {status === 'completed' && (
        <button type="button" onClick={handleReset} className="mt-4 text-xs text-[#6b6f82] hover:text-white transition-colors">
          Buat sound effect lain
        </button>
      )}
    </div>
  );
}
