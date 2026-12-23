'use client';
import { useQueryClient } from '@tanstack/react-query';
import {
  ClipboardCheck,
  FileText,
  Flag,
  LayoutDashboard,
  LogOut,
  Menu,
  ScrollText,
  Search as SearchIcon,
  Settings,
  ShieldCheck,
  CalendarDays,
  Users,
  Building2,
  TriangleAlert,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useDeferredValue, useEffect, useRef, useState, type ReactNode } from 'react';
import { APP_NAME } from '@fip/core';
import { api, query, useGet } from '@/lib/api';
import { date } from '@/lib/format';
import type { Me } from '@/lib/types';
import { cx, Loaded, TextLink } from './ui';

const MeContext = createContext<Me | null>(null);
export function useMe(): Me {
  const me = useContext(MeContext);
  if (!me) throw new Error('useMe outside the app shell');
  return me;
}

const NAV = [
  { href: '/app', label: 'Today', icon: LayoutDashboard, exact: true },
  { href: '/app/schedule', label: 'Schedule', icon: CalendarDays },
  { href: '/app/customers', label: 'Customers and sites', icon: Building2, also: ['/app/sites', '/app/import'] },
  { href: '/app/units', label: 'Extinguishers', icon: ShieldCheck },
  { href: '/app/visits', label: 'Visits and reports', icon: ClipboardCheck },
  { href: '/app/deficiencies', label: 'Deficiencies', icon: TriangleAlert },
  { href: '/app/quotes', label: 'Quotes', icon: FileText },
  { href: '/app/review', label: 'To review', icon: Flag },
  { href: '/app/compliance', label: 'Compliance', icon: ScrollText },
  { href: '/app/team', label: 'Team', icon: Users },
  { href: '/app/settings/company', label: 'Settings', icon: Settings, also: ['/app/settings'] },
];

export const Logo = ({ href = '/' }: { href?: string }) => (
  <Link href={href} className="inline-flex items-center gap-2 text-[19px] font-extrabold tracking-tight">
    <svg viewBox="0 0 32 32" className="size-7" aria-hidden>
      <path d="M9 2h14l6 6v22H3V8z" fill="#ffd02e" />
      <circle cx="16" cy="9" r="3" fill="#15181b" />
      <path d="M9 20l5 5 9-10" fill="none" stroke="#15181b" strokeWidth="3.5" />
    </svg>
    <span style={{ fontStretch: '112%' }}>{APP_NAME}</span>
  </Link>
);

export function AppShell({ children }: { children: ReactNode }) {
  const me = useGet<Me>('/auth/me');
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const office = me.data?.permissions.includes('view_all_records');
  useEffect(() => setOpen(false), [pathname]);
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[232px_1fr]">
      <a href="#main" className="bg-ink sr-only z-50 text-white focus:not-sr-only focus:absolute focus:p-3">
        Skip to content
      </a>
      <div className="border-line bg-paper flex items-center justify-between border-b px-4 py-2 lg:hidden print:hidden">
        <Logo href="/app" />
        <button
          type="button"
          aria-expanded={open}
          aria-controls="nav"
          onClick={() => setOpen(!open)}
          className="rounded-md p-2"
        >
          {open ? <X className="size-6" aria-hidden /> : <Menu className="size-6" aria-hidden />}
          <span className="sr-only">Menu</span>
        </button>
      </div>
      <nav
        id="nav"
        aria-label="Main"
        className={cx(
          'bg-paper border-line flex-col border-r px-3 py-5 lg:sticky lg:top-0 lg:flex lg:h-dvh lg:overflow-y-auto print:hidden',
          open ? 'flex' : 'hidden',
        )}
      >
        <div className="mb-6 px-2 max-lg:hidden">
          <Logo href="/app" />
        </div>
        <ul className="grid gap-0.5">
          {(office === false ? [] : NAV).map(({ href, label, icon: Icon, exact, also }) => {
            const active = exact
              ? pathname === href
              : [href, ...(also ?? [])].some((path) => pathname.startsWith(path));
            return (
              <li key={href}>
                <Link
                  href={href}
                  aria-current={active ? 'page' : undefined}
                  className={cx(
                    'flex min-h-10 items-center gap-3 py-2 pr-3 pl-3 text-[14px] font-medium',
                    active ? 'nav-tag bg-tag font-bold' : 'text-ink-2 hover:bg-ground hover:text-ink rounded-md',
                  )}
                >
                  <Icon className="size-[18px] shrink-0" aria-hidden />
                  {label}
                </Link>
              </li>
            );
          })}
        </ul>
        {me.data && <Account me={me.data} />}
      </nav>
      <div className="min-w-0">
        <Loaded query={me}>
          {(data) => (
            <MeContext value={data}>
              <Notice me={data} />
              <div className="mx-auto max-w-[1240px] px-4 py-5 sm:px-8">
                {office && <QuickSearch />}
                <main id="main" className="pt-6 pb-16">
                  {office ? children : <TechnicianNotice />}
                </main>
              </div>
            </MeContext>
          )}
        </Loaded>
      </div>
    </div>
  );
}

const TechnicianNotice = () => (
  <div className="max-w-[60ch]">
    <h1>Your work is in the phone app</h1>
    <p className="text-ink-2 mt-2">
      Technicians inspect and sync from the {APP_NAME} app. The office pages need an office or owner account.
    </p>
  </div>
);

function Account({ me }: { me: Me }) {
  const router = useRouter();
  const client = useQueryClient();
  async function signOut() {
    await api('/auth/logout', { method: 'POST', body: {} }).catch(() => undefined);
    client.clear();
    router.push('/login');
  }
  return (
    <div className="border-line mt-auto border-t px-2 pt-4">
      <p className="truncate font-semibold">{me.name}</p>
      <p className="text-ink-2 truncate text-[13px]">{me.company.name}</p>
      <button
        type="button"
        onClick={() => void signOut()}
        className="text-ink-2 hover:text-ink mt-2 flex items-center gap-2 text-[13px] font-medium"
      >
        <LogOut className="size-4" aria-hidden /> Sign out
      </button>
    </div>
  );
}

function Notice({ me }: { me: Me }) {
  const { status, trialEndsAt } = me.plan;
  const days = Math.ceil((Date.parse(trialEndsAt) - Date.now()) / 86_400_000);
  const plans = <TextLink href="/app/settings/billing">Choose a plan</TextLink>;
  if (me.readOnly)
    return (
      <p role="status" className="bg-overdue-wash text-overdue-ink px-4 py-2.5 text-center">
        Your {status === 'trialing' ? 'trial' : 'subscription'} has ended, so the account is read-only. Phones can still
        send finished inspections. {plans}
      </p>
    );
  if (status === 'past_due')
    return (
      <p role="status" className="bg-due-wash text-due-ink px-4 py-2.5 text-center">
        The last payment did not go through.{' '}
        <TextLink href="/app/settings/billing">Update your payment method</TextLink>
      </p>
    );
  if (status === 'trialing' && days <= 5)
    return (
      <p role="status" className="bg-tag-wash px-4 py-2.5 text-center">
        Your trial ends on {date(trialEndsAt.slice(0, 10))}. {plans}
      </p>
    );
  return null;
}

interface Found {
  units: { id: string; tagCode: string | null; serial: string; siteName: string }[];
  sites: { id: string; name: string; address: string }[];
  customers: { id: string; name: string }[];
}
/** Finds a tag, a serial number, a site or a customer from any page. */
function QuickSearch() {
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const wanted = useDeferredValue(text.trim());
  const found = useGet<Found>(wanted.length >= 2 ? `/search${query({ q: wanted })}` : null);
  const pathname = usePathname();
  useEffect(() => setText(''), [pathname]);
  const results = [
    ...(found.data?.units ?? []).map((u) => ({
      href: `/app/units/${u.id}`,
      title: u.tagCode ?? u.serial,
      sub: `Extinguisher at ${u.siteName}`,
    })),
    ...(found.data?.sites ?? []).map((s) => ({ href: `/app/sites/${s.id}`, title: s.name, sub: s.address })),
    ...(found.data?.customers ?? []).map((c) => ({ href: `/app/customers/${c.id}`, title: c.name, sub: 'Customer' })),
  ];
  return (
    <div
      ref={box}
      className="relative max-w-md print:hidden"
      onFocus={() => setFocused(true)}
      onBlur={(event) => !box.current?.contains(event.relatedTarget) && setFocused(false)}
      onKeyDown={(event) => event.key === 'Escape' && setText('')}
    >
      <SearchIcon className="text-ink-3 pointer-events-none absolute top-3 left-3 size-4" aria-hidden />
      <input
        type="search"
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="Find a tag, serial number, site or customer"
        aria-label="Find a tag, serial number, site or customer"
        className="bg-paper border-line-strong min-h-10 w-full rounded-md border pr-3 pl-9"
      />
      {focused && wanted.length >= 2 && found.data && (
        <ul className="bg-paper border-line absolute inset-x-0 top-full z-40 mt-1 max-h-96 overflow-y-auto rounded-md border py-1 shadow-lg">
          {results.length === 0 && <li className="text-ink-2 px-4 py-3">Nothing matches “{wanted}”.</li>}
          {results.map((result) => (
            <li key={result.href}>
              <Link href={result.href} className="hover:bg-ground focus-visible:bg-ground block px-4 py-2">
                <span className="block font-semibold">{result.title}</span>
                <span className="text-ink-2 block text-[13px]">{result.sub}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
