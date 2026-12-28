import { useEffect, useRef, useState } from 'react';
import type { VisitorAnalyticsResponse } from '../types';
import { useAsync } from '../lib/useAsync';
import { ago, Choice, Confirm, Loadable, PageHead, placeName, Section, Stats, Table, useAdmin } from './kit';
import { WorldView, type WorldHandle } from './WorldView';

const RANGES = [['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days'], ['all', 'All time']] as const;

export default function Visitors() {
  const { call, run } = useAdmin();
  const [range, setRange] = useState<string>('7d');
  const data = useAsync(() => call<VisitorAnalyticsResponse>(`/visitors?range=${range}`), [range]);
  useEffect(() => {
    const t = window.setInterval(() => document.visibilityState === 'visible' && data.refresh(), 10_000);
    return () => window.clearInterval(t);
  }, []);
  return (
    <>
      <PageHead title="Visitors" note="Who is in your store right now, and where they listen from.">
        <Choice label="Period" value={range} onChange={setRange} options={RANGES} />
      </PageHead>
      <Loadable state={data}>{(d) => <Report d={d} stale={Boolean(data.error)} onClear={() => run(() => call('/visitors', { method: 'DELETE' }), 'Visitor log cleared.').then(data.refresh)} />}</Loadable>
    </>
  );
}

function Report({ d, stale, onClear }: { d: VisitorAnalyticsResponse; stale: boolean; onClear: () => Promise<unknown> }) {
  const world = useRef<WorldHandle>(null);
  const { summary: s, countries, visitors, mapPoints } = d;
  const max = Math.max(1, ...countries.map((c) => c.visitors));
  const spot = (code: string, city?: string) => mapPoints.find((p) => p.country_code === code && (city === undefined || p.city === city)) || mapPoints.find((p) => p.country_code === code);
  const show = (code: string, city?: string) => {
    const p = spot(code, city);
    if (p) world.current?.flyTo(p.longitude, p.latitude, p.id);
  };
  const online = visitors.filter((v) => v.is_active);
  return (
    <>
      <Stats rows={[['Online now', String(s.activeNow), 'in the last 5 minutes', s.activeNow > 0], ['Visitors', String(s.totalVisitors)], ['Page views', String(s.totalPageViews)], ['Countries', String(s.countriesCount), s.unknownLocation ? `${s.unknownLocation} ${s.unknownLocation === 1 ? 'visitor' : 'visitors'} without a location` : undefined]]} />

      <div className="mt-6 grid gap-6 grid-cols-[minmax(0,1fr)] xl:grid-cols-[minmax(0,1.75fr)_minmax(300px,1fr)]">
        <div className="card overflow-hidden flex flex-col">
          <WorldView handle={world} places={mapPoints} countries={countries} />
          <div className="border-t border-line px-5 py-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-muted">
            <span className="inline-flex items-center gap-2"><i className="live-dot" />Online now</span>
            <span className="inline-flex items-center gap-2"><i className="w-2.5 h-2.5 rounded-full border-2 border-accent" />Earlier</span>
            <span className="sm:ml-auto">{stale ? 'No connection. Showing the last known state.' : 'Updates every 10 seconds'}</span>
          </div>
        </div>
        <div className="grid gap-6 content-start grid-cols-[minmax(0,1fr)]">
          <section className="card p-5">
            <h2 className="title text-[1.0625rem]">Online now</h2>
            {online.length ? (
              <ul className="mt-3 max-h-[230px] overflow-y-auto">
                {online.map((v) => (
                  <li key={v.id} className="animate-[fade_.5s]">
                    <button type="button" disabled={!spot(v.country_code)} onClick={() => show(v.country_code, v.city)} className="w-full py-2 flex items-center gap-3 text-left enabled:hover:text-accent">
                      <i className="live-dot flex-none" /><span className="min-w-0 flex-1 truncate">{placeName(v)}</span><span className="text-sm text-muted truncate max-w-[45%]">{v.page_path === '/' ? 'Home' : v.page_path}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="mt-2 text-muted">Nobody is in the store at the moment.</p>}
          </section>
          <section className="card p-5">
            <h2 className="title text-[1.0625rem]">Countries</h2>
            {countries.length ? (
              <ul className="mt-3 max-h-[320px] overflow-y-auto">
                {countries.map((c) => (
                  <li key={c.country_code}>
                    <button type="button" onClick={() => show(c.country_code)} className="w-full text-left py-2 pr-2 hover:text-accent">
                      <span className="flex justify-between gap-4"><span>{c.country_name}</span><span className="num">{c.visitors}</span></span>
                      <span className="block mt-1.5 h-1.5 rounded-full bg-raised"><span className="block h-full bg-accent rounded-full transition-[width] duration-500" style={{ width: `${(c.visitors / max) * 100}%` }} /></span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="mt-2 text-muted">{s.unknownLocation ? 'No country could be worked out yet.' : 'No visits in this period.'}</p>}
          </section>
        </div>
      </div>

      {s.unknownLocation > 0 && <p className="notice mt-6">{s.unknownLocation === 1 ? 'One visitor has' : `${s.unknownLocation} visitors have`} no location. That is normal for visits from your own computer or home network, and for browsers that ask not to be tracked. They still count in the totals.</p>}

      <Section title="Latest visitors" action={visitors.length > 0 ? <Confirm label="Clear log" question="Delete all visitor records?" action="Delete" onConfirm={onClear} /> : undefined}>
        <Table head={['Place', 'Page', 'Device', 'Views', 'Last seen']} count={visitors.length} empty="Nobody visited in this period.">
          {visitors.map((v) => (
            <tr key={v.id}><td className="min-w-[160px]">{placeName(v)}</td><td className="break-all">{v.page_path === '/' ? 'Home' : v.page_path}</td><td className="capitalize">{v.device_type}</td><td className="num">{v.visit_count}</td><td className="whitespace-nowrap">{v.is_active ? <span className="inline-flex items-center gap-2 text-accent"><i className="live-dot" />Online now</span> : <span className="text-muted">{ago(v.last_seen_at)}</span>}</td></tr>
          ))}
        </Table>
        {s.totalVisitors > visitors.length && <p className="mt-3 text-muted">The latest {visitors.length} of {s.totalVisitors} are listed. The totals and the map count everyone.</p>}
      </Section>
      <p className="mt-6 text-sm text-muted">Places are estimated from the IP address, which is only stored as a hash.</p>
    </>
  );
}
