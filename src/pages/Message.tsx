import { A } from '../components/ui';

export function Message({ title, text, action, children }: { title: string; text: string; action?: { href: string; label: string }; children?: React.ReactNode }) {
  return (
    <section className="wrap py-[calc(var(--section)*.8)]">
      <h1 className="display text-[length:var(--step-1)] max-w-[20ch]">{title}</h1>
      <p className="mt-5 text-lg text-muted prose-measure">{text}</p>
      {action && <A href={action.href} className="btn btn-primary mt-8">{action.label}</A>}
      {children}
    </section>
  );
}
