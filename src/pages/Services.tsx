import { useState } from 'react';
import { FileAudio, Upload, X } from 'lucide-react';
import type { PendingServiceFile, ServiceConfig } from '../types';
import { useStore } from '../lib/store';
import { openCheckout } from '../lib/checkout';
import { fileSize, money } from '../lib/format';
import { Field } from '../components/ui';
import { Photo } from './Home';

export const AUDIO_ACCEPT = '.wav,.mp3,.zip,.flac,.aiff,.aif,.m4a';
const EXTENSIONS = AUDIO_ACCEPT.split(',');
const MAX_BYTES = 150 * 1024 * 1024;

function FilePicker({ files, onChange }: { files: PendingServiceFile[]; onChange: (f: PendingServiceFile[]) => void }) {
  const [error, setError] = useState('');
  const [over, setOver] = useState(false);
  const add = (list: FileList | null) => {
    if (!list?.length) return;
    setError('');
    const ok: PendingServiceFile[] = [];
    for (const file of Array.from(list)) {
      const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
      if (!EXTENSIONS.includes(ext)) setError(`${file.name} was skipped. Use WAV, MP3, ZIP, FLAC, AIFF or M4A.`);
      else if (file.size > MAX_BYTES) setError(`${file.name} is larger than 150 MB. Split it or send it as separate files.`);
      else ok.push({ id: crypto.randomUUID?.() || `${Date.now()}${Math.random()}`, file, fileRole: 'vocal_stems' });
    }
    onChange([...files, ...ok]);
  };
  return (
    <div>
      <p className="field-label">Audio files (optional now)</p>
      <label
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}
        className={`flex items-center gap-4 px-5 py-5 border border-dashed rounded-theme cursor-pointer focus-within:outline-2 focus-within:outline-accent ${over ? 'border-accent bg-raised' : 'border-control hover:border-ink'}`}
      >
        <Upload size={22} strokeWidth={1.75} className="flex-none" />
        <span><span className="font-medium">Choose files or drop them here</span><span className="block text-sm text-muted">Up to 150 MB each. You can also add them later on your order page.</span></span>
        <input type="file" multiple accept={AUDIO_ACCEPT} className="visually-hidden" onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
      </label>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      {files.length > 0 && (
        <ul className="mt-3 border-t border-line">
          {files.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-x-3 border-b border-line py-1.5">
              <FileAudio size={18} strokeWidth={1.75} className="text-muted flex-none" />
              <span className="flex-1 min-w-[8rem] truncate">{f.file.name}</span>
              <span className="num text-sm text-muted">{fileSize(f.file.size)}</span>
              <select aria-label={`What is ${f.file.name}`} className="bg-surface h-11 text-[0.9375rem]" value={f.fileRole} onChange={(e) => onChange(files.map((x) => (x.id === f.id ? { ...x, fileRole: e.target.value as PendingServiceFile['fileRole'] } : x)))}>
                <option value="vocal_stems">Vocals</option>
                <option value="instrumental">Instrumental</option>
                <option value="reference">Reference</option>
              </select>
              <button type="button" className="icon-btn" aria-label={`Remove ${f.file.name}`} onClick={() => onChange(files.filter((x) => x.id !== f.id))}><X size={18} /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type Input = { key: string; label: string; required?: boolean; long?: boolean; hint?: string; max: number; half?: boolean };
const FORMS: Record<ServiceConfig['slug'], Input[]> = {
  mix_master: [
    { key: 'artistName', label: 'Artist name', required: true, max: 120, half: true },
    { key: 'songTitle', label: 'Song title', required: true, max: 160, half: true },
    { key: 'creativeDirection', label: 'How should it sound?', required: true, long: true, hint: 'Vocal level, tuning, effects, how loud the master should be.', max: 2000 },
    { key: 'referenceTracks', label: 'Reference tracks', hint: 'Links or titles.', max: 500 },
    { key: 'additionalNotes', label: 'Anything else', hint: 'BPM, key, which file is which.', max: 1000 },
  ],
  custom_beat: [
    { key: 'artistName', label: 'Artist name', required: true, max: 120, half: true },
    { key: 'preferredGenre', label: 'Genre', required: true, max: 120, half: true },
    { key: 'preferredBpm', label: 'BPM', max: 40, half: true },
    { key: 'preferredKey', label: 'Key', max: 40, half: true },
    { key: 'mood', label: 'Mood', max: 120 },
    { key: 'creativeDirection', label: 'Describe the beat', required: true, long: true, hint: 'Intro, drop, drums, melody, structure.', max: 2000 },
    { key: 'referenceTracks', label: 'Reference tracks', hint: 'Links or titles.', max: 500 },
    { key: 'artistInspiration', label: 'Artists you have in mind', max: 240 },
  ],
};

function ServiceSection({ service }: { service: ServiceConfig }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<PendingServiceFile[]>([]);
  const facts: Array<[string, string]> = [
    ['Turnaround', service.turnaround_text],
    ['Revisions', service.revisions_text],
    ['Files to send', service.supported_formats_text],
    ['Delivery', service.delivery_conditions_text],
    ['Ownership', service.exclusivity_text],
    ['Publishing', service.publishing_terms_text],
  ];
  return (
    <section id={service.slug} aria-labelledby={`${service.slug}-title`} className="wrap border-t border-line pt-10 lg:pt-14 pb-[calc(var(--section)*.8)] grid gap-10 lg:gap-16 lg:grid-cols-2 scroll-mt-[var(--header)]">
      <div>
        <div className="card overflow-hidden aspect-[16/8] mb-8"><div className="slow-photo h-full"><Photo name={service.slug === 'mix_master' ? 'tape' : 'drums'} alt="" sizes="(min-width:1024px) 46vw, 94vw" /></div></div>
        <h2 id={`${service.slug}-title`} className="display text-[length:var(--step-2)]">{service.name}</h2>
        <p className="num text-[1.75rem] text-accent mt-3">{money(service.price_usd)} <span className="text-base text-muted">USD</span></p>
        <p className="mt-5 text-lg prose-measure">{service.description}</p>
        <dl className="mt-8 border-t border-line">
          {facts.filter(([, v]) => v).map(([k, v]) => (
            <div key={k} className="py-4 border-b border-line sm:grid sm:grid-cols-[9rem_1fr] sm:gap-4">
              <dt className="font-medium">{k}</dt><dd className="text-muted">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
      <form
        onSubmit={(e) => { e.preventDefault(); openCheckout({ kind: 'service', service, details: values, files }); }}
        className="card p-5 sm:p-8 self-start grid grid-cols-2 gap-x-4 gap-y-5 content-start"
      >
        {FORMS[service.slug].map((f) => (
          <div key={f.key} className={f.half ? 'col-span-2 sm:col-span-1' : 'col-span-2'}>
            <Field label={f.required ? f.label : `${f.label} (optional)`} hint={f.hint}>
              {f.long ? (
                <textarea className="input" required={f.required} maxLength={f.max} value={values[f.key] || ''} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
              ) : (
                <input className="input" required={f.required} maxLength={f.max} value={values[f.key] || ''} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
              )}
            </Field>
          </div>
        ))}
        <div className="col-span-2"><FilePicker files={files} onChange={setFiles} /></div>
        <button className="btn btn-primary col-span-2 sm:justify-self-start">Continue to checkout, <span className="num">{money(service.price_usd)}</span></button>
      </form>
    </section>
  );
}

export function ServicesPage() {
  const { site, services } = useStore();
  return (
    <>
      <header className="wrap pt-[calc(var(--section)*.6)] pb-[calc(var(--section)*.4)]">
        <h1 className="display text-[length:var(--step-1)] max-w-[18ch]">{site.services_page_headline}</h1>
        <p className="mt-6 text-lg text-muted prose-measure">{site.services_page_intro}</p>
      </header>
      {services.map((s) => <ServiceSection key={s.slug} service={s} />)}
    </>
  );
}
