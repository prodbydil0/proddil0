import { useEffect, useRef, useState } from 'react';
import { Monitor, Smartphone, Tablet } from 'lucide-react';
import { THEME_PRESETS } from '../types';
import { useAsync } from '../lib/useAsync';
import { Field } from '../components/ui';
import { Loadable, PageHead, useAdmin } from './kit';

type Values = Record<string, string>;
type Kind = 'text' | 'long' | 'toggle';
const COLORS = [['bg_color', 'Background'], ['surface_color', 'Panels'], ['surface_alt_color', 'Raised panels'], ['border_color', 'Lines'], ['text_color', 'Text'], ['muted_text_color', 'Quiet text'], ['accent_color', 'Accent'], ['secondary_accent_color', 'Second accent']] as const;
const GROUPS: Array<{ title: string; fields: Array<[string, string, Kind, string?]> }> = [
  { title: 'Name and menu', fields: [['brand_name', 'Brand name', 'text'], ['tagline', 'Tagline', 'text', 'Shown in the browser tab and in search results.'], ['nav_catalog_label', 'Menu: beats', 'text'], ['nav_licenses_label', 'Menu: licenses', 'text'], ['nav_services_label', 'Menu: services', 'text'], ['nav_orders_label', 'Menu: orders', 'text']] },
  { title: 'Announcement', fields: [['announcement_enabled', 'Show a bar above the menu', 'toggle'], ['announcement_text', 'Text', 'text'], ['announcement_link_label', 'Link text', 'text']] },
  { title: 'First screen', fields: [['hero_kicker', 'Small line above the headline', 'text', 'The number of beats is added after it.'], ['hero_headline', 'Headline', 'text'], ['hero_subheadline', 'Text below', 'long'], ['hero_primary_cta', 'Main button', 'text'], ['hero_secondary_cta', 'Second button', 'text'], ['hero_stat_1_title', 'First point', 'text'], ['hero_stat_1_sub', 'First point, below', 'text'], ['hero_stat_2_title', 'Second point', 'text'], ['hero_stat_2_sub', 'Second point, below', 'text'], ['hero_stat_3_title', 'Third point', 'text'], ['hero_stat_3_sub', 'Third point, below', 'text']] },
  { title: 'Beats', fields: [['show_catalog_section', 'Show on the home page', 'toggle'], ['catalog_headline', 'Headline', 'text'], ['catalog_search_placeholder', 'Search hint', 'text'], ['catalog_empty_text', 'When nothing matches', 'text']] },
  { title: 'Licenses', fields: [['show_licenses_section', 'Show on the home page', 'toggle'], ['licenses_headline', 'Headline', 'text'], ['basic_badge_text', 'Line under Basic Lease', 'text'], ['exclusive_badge_text', 'Line under Exclusive Lease', 'text']] },
  { title: 'Services', fields: [['show_services_section', 'Show on the home page', 'toggle'], ['services_headline', 'Home headline', 'text'], ['services_cta_label', 'Button', 'text'], ['services_page_headline', 'Page headline', 'text'], ['services_page_intro', 'Page intro', 'long']] },
  { title: 'About', fields: [['show_about_section', 'Show on the home page', 'toggle'], ['about_headline', 'Headline', 'text'], ['about_text', 'Text', 'long']] },
  { title: 'Footer and social links', fields: [['footer_copyright_text', 'Bottom line', 'text'], ['footer_services_label', 'Services link', 'text'], ['footer_orders_label', 'Orders link', 'text'], ['instagram_url', 'Instagram', 'text'], ['youtube_url', 'YouTube', 'text'], ['telegram_url', 'Telegram', 'text'], ['beatstars_url', 'BeatStars', 'text'], ['spotify_url', 'Spotify', 'text'], ['soundcloud_url', 'SoundCloud', 'text'], ['discord_url', 'Discord', 'text']] },
];
const EDITABLE = ['theme_preset', 'font_style', 'border_radius_style', 'motion_style', 'hero_image_url', ...COLORS.map(([k]) => k), ...GROUPS.flatMap((g) => g.fields.map(([k]) => k))];
const FRAMES = { phone: [390, 844], tablet: [820, 1100], desktop: [1440, 900] } as const;

export function Design() {
  const { call } = useAdmin();
  const data = useAsync(() => call<{ settings: Values }>('/settings'), []);
  return <Loadable state={data}>{({ settings }) => <Editor saved={settings} />}</Loadable>;
}

function Editor({ saved }: { saved: Values }) {
  const { call, run, notify } = useAdmin();
  const [base, setBase] = useState(saved);
  const [v, setV] = useState(saved);
  const [device, setDevice] = useState<keyof typeof FRAMES>('desktop');
  const [busy, setBusy] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const changed = EDITABLE.filter((k) => (v[k] ?? '') !== (base[k] ?? ''));
  const set = (patch: Values) => setV((old) => ({ ...old, ...patch }));

  const latest = useRef(v);
  latest.current = v;
  const push = () => frame.current?.contentWindow?.postMessage({ type: 'dil0-preview', settings: Object.fromEntries(EDITABLE.map((k) => [k, latest.current[k] ?? ''])) }, window.location.origin);
  useEffect(push, [v]);
  useEffect(() => {
    const onMessage = (e: MessageEvent) => e.origin === window.location.origin && e.data?.type === 'dil0-preview-ready' && push();
    const warn = (e: BeforeUnloadEvent) => changed.length && e.preventDefault();
    window.addEventListener('message', onMessage);
    window.addEventListener('beforeunload', warn);
    return () => { window.removeEventListener('message', onMessage); window.removeEventListener('beforeunload', warn); };
  });

  const save = async () => {
    setBusy(true);
    const ok = await run(async () => {
      const r = await call<{ settings: Values }>('/settings', { method: 'PATCH', body: Object.fromEntries(changed.map((k) => [k, v[k] ?? ''])) });
      setBase(r.settings);
      setV(r.settings);
    }, 'Published. Visitors see the new design now.');
    if (!ok) notify('Nothing was published. Check the values and try again.', true);
    setBusy(false);
  };
  const upload = async (file?: File) => {
    if (!file) return;
    const form = new FormData();
    form.append('siteImage', file);
    await run(async () => set({ hero_image_url: (await call<{ url: string }>('/site-image', { body: form })).url }), 'Image uploaded. Publish to show it in the store.');
  };

  return (
    <>
      <PageHead title="Design and text" note="The preview shows your changes at once. Visitors see them after you publish.">
        <button type="button" className="btn btn-line" disabled={!changed.length || busy} onClick={() => setV(base)}>Discard</button>
        <button type="button" className="btn btn-primary" disabled={!changed.length || busy} onClick={save}>{changed.length ? `Publish ${changed.length} ${changed.length === 1 ? 'change' : 'changes'}` : 'Published'}</button>
      </PageHead>
      <div className="grid gap-8 xl:grid-cols-[380px_minmax(0,1fr)] items-start">
        <div className="max-xl:order-2">
          <Panel title="Theme" open>
            <div className="grid gap-2">
              {THEME_PRESETS.map((p) => (
                <button key={p.id} type="button" aria-pressed={v.theme_preset === p.id} onClick={() => { const { id, label: _label, ...colors } = p; set({ theme_preset: id, ...colors }); }} className="flex items-center gap-3 px-3 min-h-12 border border-line rounded-theme text-left hover:border-control aria-pressed:border-accent">
                  <span className="flex" aria-hidden="true">{[p.bg_color, p.surface_alt_color, p.text_color, p.accent_color, p.secondary_accent_color].map((c) => <span key={c} className="w-5 h-7" style={{ background: c }} />)}</span>{p.label}
                </button>
              ))}
            </div>
            <Field label="Fonts"><select className="input" value={v.font_style} onChange={(e) => set({ font_style: e.target.value })}><option value="industrial">Industrial: Anton and Inter</option><option value="editorial">Editorial: Syne and Plus Jakarta Sans</option><option value="luxury_serif">Serif: Cormorant Garamond and DM Sans</option><option value="modern_grotesque">Grotesque: Outfit and Manrope</option></select></Field>
            <Field label="Corners"><select className="input" value={v.border_radius_style} onChange={(e) => set({ border_radius_style: e.target.value })}><option value="sharp">Sharp</option><option value="soft">Soft</option><option value="rounded">Round</option></select></Field>
            <Field label="Motion"><select className="input" value={v.motion_style} onChange={(e) => set({ motion_style: e.target.value })}><option value="fluid">Full</option><option value="minimal">Minimal, no animation</option></select></Field>
          </Panel>
          <Panel title="Colors">
            {COLORS.map(([k, label]) => (
              <div key={k} className="flex items-center gap-3">
                <input type="color" aria-label={`${label}, picker`} value={/^#[0-9a-f]{6}$/i.test(v[k] || '') ? v[k] : '#000000'} onChange={(e) => set({ [k]: e.target.value.toUpperCase(), theme_preset: 'custom' })} className="w-12 h-11 bg-transparent flex-none" />
                <span className="flex-1">{label}</span>
                <input className="input num max-w-[116px]" aria-label={`${label}, hex value`} value={v[k] || ''} onChange={(e) => set({ [k]: e.target.value, theme_preset: 'custom' })} />
              </div>
            ))}
          </Panel>
          {GROUPS.map((g) => (
            <Panel key={g.title} title={g.title}>
              {g.fields.map(([k, label, kind, hint]) => kind === 'toggle' ? (
                <label key={k} className="flex gap-3"><input type="checkbox" className="w-5 h-5 mt-0.5 accent-[var(--accent)]" checked={k === 'announcement_enabled' ? v[k] === 'true' : v[k] !== 'false'} onChange={(e) => set({ [k]: String(e.target.checked) })} /><span>{label}{hint && <span className="block text-sm text-muted">{hint}</span>}</span></label>
              ) : <Field key={k} label={label} hint={hint}>{kind === 'long' ? <textarea className="input" maxLength={4000} value={v[k] || ''} onChange={(e) => set({ [k]: e.target.value })} /> : <input className="input" value={v[k] || ''} onChange={(e) => set({ [k]: e.target.value })} />}</Field>)}
              {g.title === 'First screen' && (
                <div><p className="field-label">Hero photo</p><p className="text-sm text-muted mb-2.5">Fills the first screen. A dark landscape photo, 2000 px or wider, works best.</p>
                  <div className="flex flex-wrap items-center gap-2.5">{v.hero_image_url && <img src={v.hero_image_url} alt="" className="w-20 h-14 object-cover" />}<label className="btn btn-sm btn-line focus-within:outline-2 focus-within:outline-accent">Upload<input type="file" accept=".jpg,.jpeg,.png,.webp" className="visually-hidden" onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = ''; }} /></label>{v.hero_image_url !== '/photos/console-1200.webp' && <button type="button" className="btn btn-sm btn-line" onClick={() => set({ hero_image_url: '/photos/console-1200.webp' })}>Use the mixing desk</button>}</div></div>
              )}
            </Panel>
          ))}
        </div>
        <div className="xl:sticky xl:top-6 min-w-0">
          <div role="group" aria-label="Preview size" className="flex justify-end -mt-2 mb-2">
            {([['phone', Smartphone], ['tablet', Tablet], ['desktop', Monitor]] as const).map(([id, Icon]) => <button key={id} type="button" className="icon-btn" aria-pressed={device === id} aria-label={`Preview on ${id}`} onClick={() => setDevice(id)}><Icon size={19} /></button>)}
          </div>
          <Preview frame={frame} size={FRAMES[device]} />
        </div>
      </div>
    </>
  );
}

const Panel = ({ title, open, children }: { title: string; open?: boolean; children: React.ReactNode }) => (
  <details open={open} className="border-t border-line last:border-b group"><summary className="py-3.5 font-semibold flex justify-between list-none [&::-webkit-details-marker]:hidden">{title}<span aria-hidden="true" className="text-muted group-open:rotate-45 transition-transform">+</span></summary><div className="grid gap-4 pb-6">{children}</div></details>
);

/** Shows the real store at a real device width, scaled down to fit. */
function Preview({ frame, size: [w, h] }: { frame: React.RefObject<HTMLIFrameElement | null>; size: readonly [number, number] }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(700);
  useEffect(() => {
    const o = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);
  const scale = Math.min(1, width / w, 760 / h);
  return <div ref={box} style={{ height: h * scale }} className="overflow-hidden"><div className="mx-auto border border-line" style={{ width: w * scale, height: h * scale }}><iframe ref={frame} src="/" title="Store preview" style={{ width: w, height: h, transform: `scale(${scale})`, transformOrigin: '0 0' }} /></div></div>;
}
