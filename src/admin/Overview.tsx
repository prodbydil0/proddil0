import { useMemo, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useAsync } from '../lib/useAsync';
import { money } from '../lib/format';
import { A, Cover } from '../components/ui';
import { Choice, Loadable, PageHead, Section, Stats, Table, Tag, useAdmin, when } from './kit';
import { STATUS_LABEL, STATUS_TONE } from './Sales';

interface Insights {
  revenue: number; paid_orders: number; checkouts_started: number; failed_payments: number; unique_visitors: number; plays: number; conversion_rate: number | null;
  daily: Array<{ day: string; revenue: number; orders: number }>;
  by_product: Array<{ name: string; orders: number; revenue: number }>;
  most_played: Array<{ id: string; title: string; cover_url: string; status: string; plays: number; sales: number; revenue: number }>;
  catalog: { published: number | null; drafts: number | null; scheduled: number | null; sold: number | null; plays_all_time: number | null };
  active_promo_codes: number;
  best_selling: Array<{ id: string; title: string; cover_url: string; orders: number; revenue: number }>;
  countries: Array<{ country_code: string; country_name: string; visitors: number }>;
  attention: { review: unknown[]; reported: unknown[]; unmatched_payments: number; failed_webhooks: number; failed_emails: number; beats_without_files: number };
}
const RANGES = [['7d', '7 days'], ['30d', '30 days'], ['90d', '90 days'], ['all', 'All time']] as const;

export function Overview() {
  const { call } = useAdmin();
  const [range, setRange] = useState<string>('30d');
  const insights = useAsync(() => call<Insights>(`/insights?range=${range}`), [range]);
  const overview = useAsync(() => call<{ recentOrders: Array<Record<string, string | number>> }>('/overview'), []);
  return (
    <>
      <PageHead title="Overview" note="Everything here is counted from real orders, plays and visits. Test orders are left out.">
        <Choice label="Period" value={range} onChange={setRange} options={RANGES} />
      </PageHead>
      <Loadable state={insights}>{(d) => <Body d={d} range={range} />}</Loadable>
      <Section title="Recent orders" action={<A href="/studio-admin?tab=orders" className="link">All orders</A>}>
        <Loadable state={overview}>{({ recentOrders }) => (
          <Table head={['Order', 'Item', 'Customer', 'Amount', 'Status', 'Date']} count={recentOrders.length} empty="No orders yet.">
            {recentOrders.map((o) => (
              <tr key={o.id}>
                <td className="num font-medium whitespace-nowrap">{o.order_number}</td>
                <td>{o.beat_title ? `${o.beat_title}, ${o.license_name}` : o.service_slug === 'mix_master' ? 'Mix & Master' : 'Custom beat'}</td>
                <td>{o.customer_name}</td>
                <td className="num">{money(Number(o.total_usd))}</td>
                <td><Tag tone={STATUS_TONE[o.payment_status]}>{STATUS_LABEL[o.payment_status]}</Tag></td>
                <td className="num whitespace-nowrap text-muted">{when(String(o.created_at))}</td>
              </tr>
            ))}
          </Table>
        )}</Loadable>
      </Section>
    </>
  );
}

function Body({ d, range }: { d: Insights; range: string }) {
  const a = d.attention;
  const todo = [
    a.reported.length && [`${a.reported.length} ${a.reported.length === 1 ? 'customer says they have' : 'customers say they have'} paid. Check PayPal and confirm.`, 'payments'],
    a.review.length && [`${a.review.length} ${a.review.length === 1 ? 'payment needs' : 'payments need'} a manual check.`, 'payments'],
    a.unmatched_payments && [`${a.unmatched_payments} PayPal ${a.unmatched_payments === 1 ? 'payment does' : 'payments do'} not match an order.`, 'payments'],
    a.failed_webhooks && [`${a.failed_webhooks} PayPal ${a.failed_webhooks === 1 ? 'message' : 'messages'} could not be processed.`, 'payments'],
    a.failed_emails && [`${a.failed_emails} ${a.failed_emails === 1 ? 'email was' : 'emails were'} not delivered.`, 'emails'],
    a.beats_without_files && [`${a.beats_without_files} published ${a.beats_without_files === 1 ? 'beat has' : 'beats have'} no real master files, so nobody can buy ${a.beats_without_files === 1 ? 'it' : 'them'}.`, 'beats'],
  ].filter(Boolean) as Array<[string, string]>;
  const stats: Array<[string, string, string?]> = [
    ['Revenue', money(d.revenue), 'after refunds'],
    ['Paid orders', String(d.paid_orders), `${d.checkouts_started} started`],
    ['Conversion', d.conversion_rate === null ? 'No visits yet' : `${(d.conversion_rate * 100).toFixed(1)}%`, 'paid orders per visitor'],
    ['Visitors', String(d.unique_visitors)],
    ['Beat plays', String(d.plays), 'longer than 5 seconds'],
    ['Failed payments', String(d.failed_payments)],
  ];
  return (
    <>
      {todo.length > 0 && (
        <ul className="mb-8 border border-accent rounded-theme divide-y divide-line">
          {todo.map(([text, tab]) => (
            <li key={text} className="flex items-center gap-3 px-4 py-2.5"><AlertTriangle size={18} className="text-accent flex-none" /><span className="flex-1">{text}</span><A href={`/studio-admin?tab=${tab}`} className="link py-1.5">Open</A></li>
          ))}
        </ul>
      )}
      <Stats rows={stats} />
      <dl className="mt-3 card px-5 py-3.5 flex flex-wrap gap-x-9 gap-y-2">
        {([['Published beats', d.catalog.published], ['Drafts', d.catalog.drafts], ['Scheduled', d.catalog.scheduled], ['Sold as exclusive', d.catalog.sold], ['Active promo codes', d.active_promo_codes], ['Plays since day one', d.catalog.plays_all_time]] as const).map(([k, n]) => <div key={k} className="flex items-baseline gap-2"><dt className="text-[0.9375rem] text-muted">{k}</dt><dd className="num">{n || 0}</dd></div>)}
      </dl>
      <Section title={range === 'all' ? 'Revenue per day, last 90 days' : 'Revenue per day'}><RevenueChart daily={d.daily} /></Section>
      <Section title="Top beats by plays" note="Plays count once a listener stays for 5 seconds.">
        <Table head={['', 'Beat', 'Plays', 'Sold', 'Revenue', 'State']} count={d.most_played.length} empty="No plays in this period.">
          {d.most_played.map((r, i) => (
            <tr key={r.id}>
              <td className="num text-muted w-10 pl-1">{i + 1}</td>
              <td><span className="flex items-center gap-3.5 min-w-[200px]"><Cover url={r.cover_url} sizes="44px" className="w-11 rounded-[8px]" /><span className="title text-[0.9375rem]">{r.title}</span></span></td>
              <td className="num">{r.plays}</td><td className="num">{r.sales}</td><td className="num">{money(r.revenue)}</td>
              <td><Tag tone={r.status === 'published' ? 'good' : 'wait'}>{({ published: 'For sale', draft: 'Draft', sold_exclusively: 'Sold as exclusive' } as Record<string, string>)[r.status] || 'In the trash'}</Tag></td>
            </tr>
          ))}
        </Table>
      </Section>
      <div className="grid gap-x-12 lg:grid-cols-2">
        <Section title="Revenue by product"><Bars rows={d.by_product.map((r) => ({ key: r.name, label: r.name, value: r.revenue, text: money(r.revenue), note: `${r.orders} sold` }))} empty="No sales in this period." /></Section>
        <Section title="Best-selling beats"><Bars rows={d.best_selling.map((r) => ({ key: r.id, label: r.title, cover: r.cover_url, value: r.revenue, text: money(r.revenue), note: `${r.orders} sold` }))} empty="No beat was sold in this period." /></Section>
        <Section title="Visitors by country"><Bars rows={d.countries.map((r) => ({ key: r.country_code, label: r.country_name, value: r.visitors, text: String(r.visitors) }))} empty="No visits in this period." /></Section>
      </div>
      <div className="h-10" />
    </>
  );
}

function Bars({ rows, empty }: { rows: Array<{ key: string; label: string; value: number; text: string; note?: string; cover?: string }>; empty: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="card px-5 py-9 text-muted">{empty}</p>;
  return (
    <ul className="grid gap-3.5 border-t border-line pt-4">
      {rows.map((r) => (
        <li key={r.key} className="flex items-center gap-3.5">
          {r.cover && <Cover url={r.cover} sizes="40px" className="w-10" />}
          <div className="flex-1 min-w-0">
            <div className="flex justify-between gap-4"><span className="truncate">{r.label}{r.note && <span className="text-muted">, {r.note}</span>}</span><span className="num font-medium">{r.text}</span></div>
            <div className="mt-1.5 h-1.5 bg-raised"><div className="h-full bg-accent rounded-r-[4px]" style={{ width: `${(r.value / max) * 100}%` }} /></div>
          </div>
        </li>
      ))}
    </ul>
  );
}

const niceMax = (v: number) => {
  if (v <= 0) return 100;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v)!;
};
const dayLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** One series, so no legend. Hover, touch or the arrow keys read single days; the table holds every value. */
function RevenueChart({ daily }: { daily: Insights['daily'] }) {
  const [at, setAt] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const max = useMemo(() => niceMax(Math.max(...daily.map((d) => d.revenue))), [daily]);
  const n = daily.length;
  const total = daily.reduce((s, d) => s + d.revenue, 0);
  const pick = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    setAt(Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - r.left) / r.width) * n))));
  };
  const labels = [0, Math.floor((n - 1) / 2), n - 1];
  const hit = at === null ? null : daily[at];
  return (
    <div>
      <div className="grid grid-cols-[auto_1fr] gap-x-3">
        <div className="num text-sm text-muted flex flex-col justify-between text-right h-[220px] -my-2.5" aria-hidden="true"><span>${max}</span><span>${max / 2}</span><span>$0</span></div>
        <div
          ref={box} tabIndex={0} role="img" aria-label={`Revenue per day from ${dayLabel(daily[0].day)} to ${dayLabel(daily[n - 1].day)}, ${money(total)} in total. Use the arrow keys to read single days.`}
          className="relative h-[200px] touch-pan-y" onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
          onKeyDown={(e) => { const s = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (s) { e.preventDefault(); setAt((v) => Math.max(0, Math.min(n - 1, (v ?? (s > 0 ? -1 : n)) + s))); } }}
        >
          {[0, 50, 100].map((y) => <div key={y} className="absolute inset-x-0 border-t border-line" style={{ top: `${y}%` }} />)}
          <div className="absolute inset-0 flex items-end gap-[2px]">
            {daily.map((d, i) => (
              <div key={d.day} className="flex-1 h-full flex items-end justify-center"><div className={`w-full max-w-[24px] rounded-t-[4px] ${at === i ? 'bg-ink' : 'bg-accent'}`} style={{ height: d.revenue ? `max(3px, ${(d.revenue / max) * 100}%)` : 0 }} /></div>
            ))}
          </div>
          {hit && (
            <div role="status" className="absolute top-0 pointer-events-none bg-ink text-bg px-3 py-2 rounded-theme text-sm whitespace-nowrap" style={(at! + 0.5) / n > 0.5 ? { right: `${(1 - (at! + 0.5) / n) * 100}%`, marginRight: 12 } : { left: `${((at! + 0.5) / n) * 100}%`, marginLeft: 12 }}>
              <strong className="num font-semibold">{money(hit.revenue)}</strong><br />{dayLabel(hit.day)}, {hit.orders} {hit.orders === 1 ? 'order' : 'orders'}
            </div>
          )}
        </div>
        <span />
        <div className="flex justify-between text-sm text-muted mt-2">{labels.map((i) => <span key={i}>{dayLabel(daily[i].day)}</span>)}</div>
      </div>
      {total === 0 && <p className="mt-3 text-muted">No verified revenue in this period.</p>}
      <details className="mt-4"><summary className="link w-fit">Show as table</summary>
        <div className="mt-3 max-h-[300px] overflow-y-auto"><Table head={['Day', 'Revenue', 'Orders']} count={n} empty="">{[...daily].reverse().map((d) => <tr key={d.day}><td>{dayLabel(d.day)}</td><td className="num">{money(d.revenue)}</td><td className="num">{d.orders}</td></tr>)}</Table></div>
      </details>
    </div>
  );
}
