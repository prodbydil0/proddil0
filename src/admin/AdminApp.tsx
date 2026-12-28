import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Activity, ClipboardCheck, CreditCard, DatabaseBackup, Disc3, ExternalLink, Globe2, LayoutDashboard, LockKeyhole, LogOut, Mail, Menu, Palette, Settings2, ShoppingBag, Tag, Ticket, Users, X, type LucideIcon } from 'lucide-react';
import { api } from '../lib/api';
import { navigate, useLocation } from '../lib/router';
import { Field, Mark } from '../components/ui';
import { AdminContext } from './kit';
import { Overview } from './Overview';
import { Beats } from './Beats';
import { Customers, Discounts, Emails, Orders, Payments, Projects } from './Sales';
import { Vaults } from './Vaults';
import { Backups, Prices, Settings } from './Business';
import { Design } from './Design';
import { LaunchCheck } from './LaunchCheck';

const Visitors = lazy(() => import('./Visitors'));

const GROUPS: Array<{ label: string; tabs: Array<[string, string, () => React.ReactNode]> }> = [
  { label: 'Studio', tabs: [['overview', 'Overview', () => <Overview />], ['launch', 'Launch check', () => <LaunchCheck />], ['beats', 'Beats', () => <Beats />], ['vaults', 'Private vaults', () => <Vaults />]] },
  { label: 'Sales', tabs: [['orders', 'Orders', () => <Orders />], ['projects', 'Service projects', () => <Projects />], ['customers', 'Customers', () => <Customers />], ['discounts', 'Promo codes', () => <Discounts />], ['payments', 'Payments', () => <Payments />], ['emails', 'Emails', () => <Emails />]] },
  { label: 'Store', tabs: [['design', 'Design and text', () => <Design />], ['prices', 'Licenses and prices', () => <Prices />], ['visitors', 'Visitors', () => <Visitors />], ['settings', 'Settings', () => <Settings />], ['backups', 'Backup and export', () => <Backups />]] },
];
const ICONS: Record<string, LucideIcon> = { overview: LayoutDashboard, launch: ClipboardCheck, beats: Disc3, vaults: LockKeyhole, orders: ShoppingBag, projects: Activity, customers: Users, discounts: Ticket, payments: CreditCard, emails: Mail, design: Palette, prices: Tag, visitors: Globe2, settings: Settings2, backups: DatabaseBackup };
const TABS = GROUPS.flatMap((g) => g.tabs);
const KEY = 'dil0.admin';

export default function AdminApp() {
  const [token, setToken] = useState(() => {
    try {
      return sessionStorage.getItem(KEY) || '';
    } catch {
      return '';
    }
  });
  const keep = useCallback((value: string) => {
    setToken(value);
    try {
      if (value) sessionStorage.setItem(KEY, value);
      else sessionStorage.removeItem(KEY);
    } catch {
      /* stays signed in until the page is reloaded */
    }
  }, []);
  useEffect(() => {
    document.title = 'Studio | prod.dil0';
  }, []);
  return token ? <Shell token={token} signOut={() => keep('')} /> : <SignIn onToken={keep} />;
}

function SignIn({ onToken }: { onToken: (t: string) => void }) {
  const [status, setStatus] = useState<{ needsInitialSetup: boolean; needsSetupCode: boolean } | null>(null);
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [setupCode, setSetupCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<typeof status>('/api/admin/auth-status').then(setStatus).catch((e: Error) => setError(e.message));
  }, []);
  const first = Boolean(status?.needsInitialSetup);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (first && password !== again) return setError('The two passwords are not the same.');
    setBusy(true);
    setError('');
    try {
      const { token } = await api<{ token: string }>(first ? '/api/admin/bootstrap' : '/api/admin/login', { body: { password, setupCode } });
      onToken(token);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <main className="wrap min-h-svh grid place-items-center py-12">
      <form onSubmit={submit} className="card p-6 sm:p-9 w-full max-w-[440px] grid gap-5">
        <Mark size={44} className="text-accent" />
        <h1 className="title text-[1.5rem]">{first ? 'Choose a studio password' : 'Studio sign in'}</h1>
        {first && <p className="text-muted -mt-2">This is the first start. The password protects your beats, orders and settings.</p>}
        {error && <p role="alert" className="notice notice-bad">{error}</p>}
        {status?.needsSetupCode && (
          <Field label="Setup code" hint="Shown in the server log. It proves that you control this server."><input className="input num" required value={setupCode} onChange={(e) => setSetupCode(e.target.value)} autoComplete="off" /></Field>
        )}
        <Field label="Password" hint={first ? 'At least 10 characters.' : undefined}><input className="input" type="password" required minLength={first ? 10 : 1} autoComplete={first ? 'new-password' : 'current-password'} value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        {first && <Field label="Repeat password"><input className="input" type="password" required autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} /></Field>}
        <button className="btn btn-primary" disabled={busy || !status}>{first ? 'Save and open' : 'Sign in'}</button>
        <a href="/" className="btn btn-quiet justify-self-start text-muted">Back to the store</a>
      </form>
    </main>
  );
}

function Shell({ token, signOut }: { token: string; signOut: () => void }) {
  const { params } = useLocation();
  const [menu, setMenu] = useState(false);
  const [toast, setToast] = useState<{ message: string; bad: boolean } | null>(null);
  const timer = useRef(0);
  const notify = useCallback((message: string, bad = false) => {
    window.clearTimeout(timer.current);
    setToast({ message, bad });
    timer.current = window.setTimeout(() => setToast(null), bad ? 9000 : 4000);
  }, []);
  const current = TABS.find(([id]) => id === params.get('tab')) || TABS[0];
  const go = (id: string) => {
    setMenu(false);
    navigate(`/studio-admin?tab=${id}`);
  };

  const icon = (id: string) => {
    const Icon = ICONS[id];
    return <Icon size={18} strokeWidth={1.75} className="flex-none group-aria-[current=page]:text-accent" />;
  };

  const nav = (
    <nav aria-label="Studio" className="grid gap-6">
      {GROUPS.map((g) => (
        <div key={g.label}>
          <p className="px-3 mb-1 text-sm text-muted">{g.label}</p>
          {g.tabs.map(([id, label]) => (
            <button key={id} type="button" onClick={() => go(id)} aria-current={current[0] === id ? 'page' : undefined} className="group flex w-full items-center gap-3 text-left px-3 min-h-10 rounded-theme text-[0.9375rem] text-muted transition-colors hover:bg-raised hover:text-ink aria-[current=page]:bg-accent/15 aria-[current=page]:text-ink aria-[current=page]:font-medium">
              {icon(id)}{label}
            </button>
          ))}
        </div>
      ))}
      <div className="border-t border-line pt-4">
        <a href="/" target="_blank" rel="noopener" className="flex items-center gap-2.5 px-3 min-h-10 text-[0.9375rem] text-ink/80 hover:text-ink"><ExternalLink size={16} /> Open the store</a>
        <button type="button" onClick={signOut} className="flex items-center gap-2.5 px-3 min-h-10 text-[0.9375rem] text-ink/80 hover:text-ink"><LogOut size={16} /> Sign out</button>
      </div>
    </nav>
  );

  return (
    <AdminContext.Provider value={{ token, signOut, notify }}>
      <div className="lg:grid lg:grid-cols-[232px_minmax(0,1fr)] min-h-svh">
        <aside className="hidden lg:block border-r border-line bg-surface">
          <div className="sticky top-0 max-h-svh overflow-y-auto p-4">
            <div className="flex items-center gap-2.5 px-3 h-12 mb-4"><Mark size={24} className="text-accent" /><span className="title">Studio</span></div>
            {nav}
          </div>
        </aside>
        <div className="lg:hidden sticky top-0 z-40 bg-surface border-b border-line flex items-center justify-between px-4 h-14">
          <span className="flex items-center gap-2.5 font-semibold"><Mark size={22} className="text-accent" />{current[1]}</span>
          <button type="button" className="icon-btn" aria-label={menu ? 'Close menu' : 'Open menu'} aria-expanded={menu} onClick={() => setMenu(!menu)}>{menu ? <X size={22} /> : <Menu size={22} />}</button>
        </div>
        {menu && <div className="lg:hidden fixed inset-x-0 top-14 bottom-0 z-40 bg-surface overflow-y-auto p-4">{nav}</div>}
        <main className="min-w-0 px-4 sm:px-8 xl:px-12 py-8 lg:py-10">
          <div className="max-w-[1320px]"><Suspense fallback={<p className="text-muted">Loading</p>}>{current[2]()}</Suspense></div>
        </main>
      </div>
      <div role="status" aria-live="polite" className="fixed z-[70] bottom-5 inset-x-4 sm:left-auto sm:right-6 sm:max-w-[420px]">
        {toast && (
          <div className={`flex items-start gap-3 rounded-theme px-4 py-3 ${toast.bad ? 'bg-accent-2 text-on-accent-2' : 'bg-ink text-bg'}`}>
            <span className="flex-1">{toast.message}</span>
            <button type="button" aria-label="Dismiss" onClick={() => setToast(null)}><X size={18} /></button>
          </div>
        )}
      </div>
    </AdminContext.Provider>
  );
}
