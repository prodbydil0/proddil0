import { useEffect, useState } from 'react';
import type { VisitorAnalyticsResponse } from '../types';
import { useAsync } from '../lib/useAsync';
import { Loadable, PageHead, useAdmin } from './kit';
import { LiveVisitorsGlobe } from './LiveVisitorsGlobe';

type Range = '24h' | '7d' | '30d' | 'all';
export default function Visitors() {
  const { call, run } = useAdmin();
  const [range, setRange] = useState<Range>('7d');
  const data = useAsync(() => call<VisitorAnalyticsResponse>(`/visitors?range=${range}`), [range]);
  useEffect(() => {
    const t = window.setInterval(() => document.visibilityState === 'visible' && data.refresh(), 30_000);
    return () => window.clearInterval(t);
  }, []);
  return (
    <>
      <PageHead title="Visitors" note="Locations are estimated from the IP address. The address itself is stored only as a hash." />
      <Loadable state={data}>{(d) => <LiveVisitorsGlobe data={d} loading={data.loading} range={range} onRangeChange={setRange} onRefresh={data.refresh} onClear={() => void run(() => call('/visitors', { method: 'DELETE' }), 'Visitor log cleared.').then(data.refresh)} />}</Loadable>
    </>
  );
}
