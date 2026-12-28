import { AlertTriangle, Check, Copy, X } from 'lucide-react';
import { useAsync } from '../lib/useAsync';
import { A } from '../components/ui';
import { Loadable, PageHead, Section, Tag, useAdmin } from './kit';

type State = 'ready' | 'warning' | 'missing';
interface Item { id: string; group: string; label: string; state: State; detail: string; setting?: string; tab?: string }
interface Launch { score: number; counts: Record<State, number>; webhookUrl: string; webhookEvents: string[]; items: Item[] }
const LOOK: Record<State, { text: string; tone: string; Icon: typeof Check; color: string }> = {
  ready: { text: 'Ready', tone: 'good', Icon: Check, color: 'text-accent' },
  warning: { text: 'Look at this', tone: 'wait', Icon: AlertTriangle, color: 'text-[#F5B84B]' },
  missing: { text: 'Missing', tone: 'bad', Icon: X, color: 'text-danger' },
};

export function LaunchCheck() {
  const { call, notify } = useAdmin();
  const data = useAsync(() => call<Launch>('/launch-check'), []);
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => notify('Copied.'), () => notify('Your browser blocked copying. Select the address and copy it by hand.', true));
  return (
    <>
      <PageHead title="Launch check" note="What is set up and what is left before you open the store. Keys and passwords are never shown here, only whether they exist.">
        <button type="button" className="btn btn-line" onClick={data.refresh} disabled={data.loading}>Check again</button>
      </PageHead>
      <Loadable state={data}>{(d) => (
        <>
          <div className="card p-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <p><span className="num text-[2.5rem] leading-none">{d.score}%</span><span className="ml-2.5 text-muted">ready</span></p>
              <p className="text-muted">{d.counts.ready} ready, {d.counts.warning} to look at, {d.counts.missing} missing</p>
            </div>
            <div className="mt-5 h-2 rounded-full bg-raised overflow-hidden" role="progressbar" aria-label="Launch progress" aria-valuenow={d.score} aria-valuemin={0} aria-valuemax={100}><div className="h-full rounded-full bg-accent animate-[grow_.9s_var(--ease)] origin-left" style={{ width: `${d.score}%` }} /></div>
          </div>
          <Section title="PayPal webhook address" note="Paste it in the PayPal developer dashboard under your live app, Webhooks, then select these events.">
            <div className="card p-4 flex flex-wrap items-center gap-3">
              <code className="num flex-1 min-w-0 break-all">{d.webhookUrl}</code>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => copy(d.webhookUrl)}><Copy size={16} /> Copy</button>
            </div>
            <p className="num mt-3 text-sm text-muted break-words">{d.webhookEvents.join(', ')}</p>
          </Section>
          {[...new Set(d.items.map((i) => i.group))].map((group) => (
            <Section key={group} title={group}>
              <ul className="grid gap-3 md:grid-cols-2">
                {d.items.filter((i) => i.group === group).map((i) => {
                  const { Icon, color, text, tone } = LOOK[i.state];
                  return (
                    <li key={i.id} className="card p-5 flex gap-4">
                      <Icon size={20} className={`flex-none mt-0.5 ${color}`} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-3"><h3 className="font-semibold">{i.label}</h3><Tag tone={tone}>{text}</Tag></div>
                        <p className="mt-1.5 text-[0.9375rem] text-muted text-pretty">{i.detail}</p>
                        {i.setting && i.state !== 'ready' && <p className="num mt-2 text-sm break-all">{i.setting}</p>}
                        {i.tab && i.state !== 'ready' && <A href={`/studio-admin?tab=${i.tab}`} className="link mt-2 inline-block">Open</A>}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </Section>
          ))}
        </>
      )}</Loadable>
    </>
  );
}
