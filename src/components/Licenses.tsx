import { Check } from 'lucide-react';
import type { LicenseConfig, LicenseTerms } from '../types';
import { useStore } from '../lib/store';
import { money } from '../lib/format';

/** Order and names of the contract terms. The words themselves always come from the store's own license settings. */
const ROWS: Array<[keyof LicenseTerms, string]> = [
  ['audio_streams_limit', 'Audio streams'],
  ['distributed_copies_limit', 'Sales and downloads'],
  ['monetized_music_videos_limit', 'Music videos'],
  ['music_video_views_limit', 'Video views'],
  ['license_term_years', 'How long it lasts'],
  ['performance_rights', 'Live shows'],
  ['broadcasting_rights', 'Radio and broadcast'],
  ['producer_credit', 'Producer credit'],
  ['publishing_splits', 'Publishing'],
  ['content_id_policy', 'Content ID'],
  ['renewal_conditions', 'Renewal'],
  ['ownership_clause', 'Who owns the beat'],
  ['prior_leases_clause', 'Earlier buyers'],
];
const SHORT = 5;

function badge(license: LicenseConfig, basic: string, exclusive: string) {
  return license.slug === 'exclusive_lease' ? exclusive : basic;
}

export function LicenseComparison({ full = false }: { full?: boolean }) {
  const Heading = full ? 'h2' : 'h3';
  const { site, licenses } = useStore();
  const rows = (full ? ROWS : ROWS.slice(0, SHORT)).filter(([key]) => licenses.some((l) => l.terms[key]));
  return (
    <div>
      {/* Phones: one license after the other. */}
      <div className="lg:hidden grid gap-14">
        {licenses.map((l) => (
          <article key={l.slug}>
            <Heading className="display text-[length:var(--step-2)]">{l.name}</Heading>
            <p className="num text-2xl mt-2">{money(l.price_usd)} <span className="text-base opacity-70">USD</span></p>
            <p className="mt-1 font-medium">{badge(l, site.basic_badge_text, site.exclusive_badge_text)}</p>
            <Files license={l} />
            <dl className="mt-6 border-t border-current/25">
              {rows.filter(([k]) => l.terms[k]).map(([key, label]) => (
                <div key={key} className="py-3.5 border-b border-current/25">
                  <dt className="text-sm opacity-70">{label}</dt>
                  <dd className="mt-0.5">{l.terms[key]}</dd>
                </div>
              ))}
            </dl>
          </article>
        ))}
      </div>

      <table className="hidden lg:table w-full table-fixed text-left border-collapse">
        <caption className="visually-hidden">What each license includes</caption>
        <colgroup><col className="w-[20%]" /><col /><col /></colgroup>
        <thead>
          <tr className="align-top">
            <td />
            {licenses.map((l) => (
              <th key={l.slug} scope="col" className="font-normal pb-8 pr-10">
                <span className="display block text-[length:var(--step-2)]">{l.name}</span>
                <span className="num block text-3xl mt-3">{money(l.price_usd)} <span className="text-base opacity-70">USD</span></span>
                <span className="block mt-1 font-medium">{badge(l, site.basic_badge_text, site.exclusive_badge_text)}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr className="align-top border-t border-current/25">
            <th scope="row" className="py-5 pr-6 font-semibold">You receive</th>
            {licenses.map((l) => <td key={l.slug} className="py-5 pr-10"><Files license={l} flat /></td>)}
          </tr>
          {rows.map(([key, label]) => (
            <tr key={key} className="align-top border-t border-current/25">
              <th scope="row" className="py-5 pr-6 font-semibold">{label}</th>
              {licenses.map((l) => <td key={l.slug} className="py-5 pr-10 text-pretty">{l.terms[key] || 'Not applicable'}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Files({ license, flat = false }: { license: LicenseConfig; flat?: boolean }) {
  return (
    <ul className={`grid gap-2 ${flat ? '' : 'mt-5'}`}>
      {license.included_files.map((f) => (
        <li key={f} className="flex gap-2.5"><Check size={18} strokeWidth={2.25} className="flex-none mt-[3px]" />{f}</li>
      ))}
    </ul>
  );
}
