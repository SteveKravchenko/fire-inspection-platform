'use client';
import { useRouter } from 'next/navigation';
import { useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { z } from 'zod';
import {
  declineQuoteInput,
  emailInput,
  lineTotal,
  quoteTotal,
  serviceRequestInput,
  TYPE_LABELS,
  type QuoteStatus,
} from '@fip/core';
import { api, query, useGet, useSend } from '@/lib/api';
import { date, dateTime, money, place, plural } from '@/lib/format';
import { useLinkToken } from '@/lib/token';
import type { Counts, PortalQuote, UnitRow } from '@/lib/types';
import { Area, Check, Choose, Field, Form } from './form';
import { useToast } from './providers';
import { Focused } from './public';
import {
  Button,
  Card,
  cx,
  Dialog,
  Empty,
  LinkButton,
  Loaded,
  Loading,
  PageHeader,
  Photos,
  Problem,
  QuoteBadge,
  StatusBar,
  StatusCounts,
  Table,
  TextLink,
  UnitBadge,
} from './ui';

export function PortalLogin() {
  const [sent, setSent] = useState(false);
  return (
    <Focused
      title={sent ? 'Check your email' : 'See your sites and reports'}
      sub={
        sent
          ? 'If your fire-protection company listed that address, a sign-in link is on its way. It works once, for 30 minutes.'
          : 'For customers of a fire-protection company. We email you a link, so there is no password to remember.'
      }
    >
      {sent ? (
        <Button onClick={() => setSent(false)}>Use another address</Button>
      ) : (
        <Form
          schema={emailInput}
          submit="Email me a link"
          wideSubmit
          onSubmit={async (body) => {
            await api('/portal/auth/request', { method: 'POST', body });
            setSent(true);
          }}
        >
          <Field label="Email" name="email" type="email" autoComplete="email" autoFocus />
        </Form>
      )}
    </Focused>
  );
}

/** Signing in takes a click, because mail scanners open links by themselves and would use them up. */
export function PortalEnter() {
  const token = useLinkToken();
  const router = useRouter();
  const enter = useSend(
    () => api('/portal/auth/verify', { method: 'POST', body: { token } }),
    () => router.replace('/portal'),
  );
  if (token === undefined) return <Loading />;
  return (
    <Focused
      title="Sign in to your sites"
      sub={token ? 'You stay signed in on this device for 30 days.' : 'This link is incomplete. Ask for a new one.'}
    >
      {enter.error && (
        <div className="mb-4">
          <Problem error={enter.error} />
        </div>
      )}
      {token && !enter.error ? (
        <Button
          look="primary"
          className="w-full"
          busy={enter.isPending || enter.isSuccess}
          onClick={() => enter.mutate()}
        >
          Sign in
        </Button>
      ) : (
        <LinkButton href="/portal/login" look="primary">
          Ask for a new link
        </LinkButton>
      )}
    </Focused>
  );
}

interface Sites {
  me: { name: string; email: string };
  company: { name: string; phone: string; email: string };
  multiSite: boolean;
  items: {
    id: string;
    name: string;
    address: string;
    counts: Counts;
    openDeficiencies: number;
    nextVisitOn: string | null;
  }[];
}
const NAV = [
  ['/portal', 'Sites'],
  ['/portal/reports', 'Reports'],
] as const;
export function PortalShell({ children, at }: { children: ReactNode; at?: string }) {
  const router = useRouter();
  const sites = useGet<Sites>('/portal/sites');
  const signOut = useSend(
    () => api('/portal/auth/logout', { method: 'POST' }),
    () => router.replace('/portal/login'),
  );
  return (
    <div className="mx-auto max-w-[1040px] px-4 pb-16">
      <header className="border-ink mb-8 flex flex-wrap items-center gap-x-6 gap-y-2 border-b-2 py-4">
        <span className="text-[18px] font-bold">{sites.data?.company.name ?? ' '}</span>
        <nav aria-label="Main" className="flex gap-1">
          {NAV.map(([href, label]) => (
            <LinkButton
              key={href}
              href={href}
              look="quiet"
              aria-current={at === href ? 'page' : undefined}
              className={cx(at === href && 'bg-tag text-ink')}
            >
              {label}
            </LinkButton>
          ))}
        </nav>
        <span className="ml-auto flex items-center gap-3 text-[14px]">
          <span className="text-ink-2 max-sm:hidden">{sites.data?.me.email}</span>
          <Button small busy={signOut.isPending} onClick={() => signOut.mutate()}>
            Sign out
          </Button>
        </span>
      </header>
      <main id="main">{children}</main>
      {sites.data && (sites.data.company.phone || sites.data.company.email) && (
        <footer className="text-ink-2 border-line mt-12 border-t pt-4">
          Questions? Contact {sites.data.company.name}
          {sites.data.company.phone && (
            <>
              {' '}
              at{' '}
              <a className="underline" href={`tel:${sites.data.company.phone}`}>
                {sites.data.company.phone}
              </a>
            </>
          )}
          {sites.data.company.email && (
            <>
              {' '}
              or{' '}
              <a className="underline" href={`mailto:${sites.data.company.email}`}>
                {sites.data.company.email}
              </a>
            </>
          )}
          .
        </footer>
      )}
    </div>
  );
}

export function PortalHome() {
  const sites = useGet<Sites>('/portal/sites');
  const quotes = useGet<{
    items: {
      id: string;
      number: number;
      status: QuoteStatus;
      totalCents: number;
      expiresOn: string | null;
      siteName: string;
    }[];
  }>('/portal/quotes');
  const [asking, setAsking] = useState<string | null>(null);
  return (
    <PortalShell at="/portal">
      <Loaded query={sites}>
        {(data) => {
          const total = data.items.reduce<Counts>((sum, site) => {
            for (const [key, n] of Object.entries(site.counts))
              sum[key as keyof Counts] = (sum[key as keyof Counts] ?? 0) + n;
            return sum;
          }, {});
          return (
            <>
              <PageHeader
                title={data.items.length === 1 ? data.items[0]!.name : 'Your sites'}
                actions={
                  data.items.length > 0 && <Button onClick={() => setAsking(data.items[0]!.id)}>Request service</Button>
                }
              />
              {data.multiSite && data.items.length > 1 && (
                <Card title={`All ${data.items.length} sites`} className="mb-5">
                  <StatusBar counts={total} />
                  <div className="mt-3">
                    <StatusCounts counts={total} />
                  </div>
                </Card>
              )}
              {quotes.data?.items.some((q) => q.status === 'sent') && (
                <Card title="Quotes waiting for your answer" flush className="mb-5">
                  <Table
                    caption="Open quotes"
                    rows={quotes.data.items.filter((q) => q.status === 'sent')}
                    columns={[
                      {
                        head: 'Quote',
                        cell: (q) => <TextLink href={`/portal/quotes/${q.id}`}>Quote {q.number}</TextLink>,
                      },
                      { head: 'Site', cell: (q) => q.siteName },
                      { head: 'Expires', cell: (q) => date(q.expiresOn), wide: true },
                      { head: 'Total', align: 'right', cell: (q) => money(q.totalCents) },
                    ]}
                  />
                </Card>
              )}
              {data.items.length === 0 && (
                <Card>
                  <Empty title="No sites here">
                    Your fire-protection company has not connected a site to {data.me.email}.
                  </Empty>
                </Card>
              )}
              <div className="grid gap-4 md:grid-cols-2">
                {data.items.map((site) => (
                  <Card key={site.id} title={<TextLink href={`/portal/sites/${site.id}`}>{site.name}</TextLink>}>
                    <p className="text-ink-2 mb-3">{site.address}</p>
                    <StatusBar counts={site.counts} />
                    <div className="mt-2.5">
                      <StatusCounts counts={site.counts} />
                    </div>
                    <p className="mt-3">
                      {site.nextVisitOn ? `Next visit: ${date(site.nextVisitOn)}` : 'No visit planned'}
                      {site.openDeficiencies > 0 && (
                        <span className="text-overdue-ink"> · {plural(site.openDeficiencies, 'open problem')}</span>
                      )}
                    </p>
                  </Card>
                ))}
              </div>
              {quotes.data?.items.some((q) => q.status !== 'sent') && (
                <Card title="Earlier quotes" flush className="mt-5">
                  <Table
                    caption="Earlier quotes"
                    rows={quotes.data.items.filter((q) => q.status !== 'sent')}
                    columns={[
                      {
                        head: 'Quote',
                        cell: (q) => <TextLink href={`/portal/quotes/${q.id}`}>Quote {q.number}</TextLink>,
                      },
                      { head: 'Site', cell: (q) => q.siteName, wide: true },
                      { head: 'Status', cell: (q) => <QuoteBadge status={q.status} /> },
                      { head: 'Total', align: 'right', cell: (q) => money(q.totalCents) },
                    ]}
                  />
                </Card>
              )}
              {asking && <RequestDialog sites={data.items} siteId={asking} onClose={() => setAsking(null)} />}
            </>
          );
        }}
      </Loaded>
    </PortalShell>
  );
}

function RequestDialog({
  sites,
  siteId,
  onClose,
}: {
  sites: { id: string; name: string }[];
  siteId: string;
  onClose: () => void;
}) {
  const toast = useToast();
  const send = useSend((body: object) => api('/portal/requests', { method: 'POST', body }));
  return (
    <Dialog title="Request service" onClose={onClose}>
      <Form
        schema={serviceRequestInput}
        submit="Send request"
        onCancel={onClose}
        onSubmit={async (body) => {
          await send.mutateAsync(body);
          toast('Your request was sent');
          onClose();
        }}
      >
        <Choose label="Site" name="siteId" options={sites.map((s) => [s.id, s.name])} defaultValue={siteId} />
        <Area label="What do you need?" name="message" rows={4} autoFocus />
      </Form>
    </Dialog>
  );
}

export function PortalSite({ id }: { id: string }) {
  const site = useGet<{ id: string; name: string; address: string; units: UnitRow[] }>(`/portal/sites/${id}`);
  const [asking, setAsking] = useState(false);
  return (
    <PortalShell at="/portal">
      <Loaded query={site}>
        {(s) => (
          <>
            <PageHeader
              back={{ href: '/portal', label: 'Sites' }}
              title={s.name}
              sub={s.address}
              actions={
                <>
                  <LinkButton href={`/portal/reports${query({ site: id })}`}>Reports</LinkButton>
                  <Button look="primary" onClick={() => setAsking(true)}>
                    Request service
                  </Button>
                </>
              }
            />
            <Card title={plural(s.units.length, 'extinguisher')} flush>
              {s.units.length === 0 ? (
                <Empty title="No extinguishers recorded yet" />
              ) : (
                <Table
                  caption="Extinguishers"
                  rows={s.units}
                  columns={[
                    { head: 'Tag', cell: (u) => <span className="code">{u.tagCode ?? 'No tag'}</span> },
                    { head: 'Place', cell: (u) => place(u) },
                    { head: 'Type', cell: (u) => TYPE_LABELS[u.type], wide: true },
                    { head: 'Status', cell: (u) => <UnitBadge status={u.status} due={u.due} /> },
                    {
                      head: 'Next due',
                      align: 'right',
                      cell: (u) => (u.status === 'in_service' ? date(u.nextDueOn) : ''),
                    },
                  ]}
                />
              )}
            </Card>
            {asking && <RequestDialog sites={[s]} siteId={id} onClose={() => setAsking(false)} />}
          </>
        )}
      </Loaded>
    </PortalShell>
  );
}

export function PortalReports({ siteId }: { siteId?: string }) {
  const reports = useGet<{
    items: { id: string; version: number; siteName: string; siteId: string; visitOn: string; createdAt: string }[];
  }>('/portal/reports');
  return (
    <PortalShell at="/portal/reports">
      <PageHeader title="Inspection reports" />
      <Card flush>
        <Loaded query={reports}>
          {({ items }) => {
            const shown = siteId ? items.filter((r) => r.siteId === siteId) : items;
            return shown.length === 0 ? (
              <Empty title="No reports yet">They appear here after each visit.</Empty>
            ) : (
              <Table
                caption="Inspection reports"
                rows={shown}
                columns={[
                  { head: 'Visit', cell: (r) => date(r.visitOn) },
                  { head: 'Site', cell: (r) => r.siteName },
                  {
                    head: 'Report',
                    align: 'right',
                    cell: (r) => (
                      <a
                        className="font-medium underline underline-offset-3"
                        href={`/api/v1/portal/reports/${r.id}/pdf`}
                      >
                        Download PDF{r.version > 1 && ' (corrected)'}
                      </a>
                    ),
                  },
                ]}
              />
            );
          }}
        </Loaded>
      </Card>
      {siteId && (
        <p className="mt-3">
          <TextLink href="/portal/reports">Show reports of every site</TextLink>
        </p>
      )}
    </PortalShell>
  );
}

/* Quotes: with a portal account, or from the emailed link without one. */

export function LinkedQuote() {
  const token = useLinkToken();
  if (token === undefined) return <Loading />;
  if (token === null)
    return (
      <Focused
        title="This link is incomplete"
        sub="Open the link in the email again, or copy all of it into the address bar."
      >
        <LinkButton href="/portal/login">Sign in instead</LinkButton>
      </Focused>
    );
  return (
    <div className="mx-auto max-w-3xl px-4 py-10">
      <main>
        <Answer base={`/portal/quote-links/${encodeURIComponent(token)}`} />
      </main>
    </div>
  );
}
export const PortalQuotePage = ({ id }: { id: string }) => (
  <PortalShell at="/portal">
    <Answer base={`/portal/quotes/${id}`} />
  </PortalShell>
);

const signForm = z.object({
  signerName: z.string().trim().min(1, 'Type your full name').max(120),
  consent: z.literal(true, 'Confirm that you approve this work'),
});

function Answer({ base }: { base: string }) {
  const quote = useGet<PortalQuote>(base);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [declining, setDeclining] = useState(false);
  // One key for this page: a second click after a lost answer returns the first decision.
  const key = useRef(crypto.randomUUID());
  const send = useSend(({ action, body }: { action: 'approve' | 'decline'; body: object }) =>
    api(`${base}/${action}`, { method: 'POST', body, idempotencyKey: key.current }),
  );
  return (
    <Loaded query={quote}>
      {(q) => {
        const chosen = q.lines.filter((line) => !off.has(line.id));
        const total = q.open ? quoteTotal(chosen) : q.totalCents;
        return (
          <div
            className="border-line bg-paper rounded-md border border-t-8 p-5 sm:p-8"
            style={{ borderTopColor: q.company.brandColor } as CSSProperties}
          >
            <p className="font-bold">{q.company.name}</p>
            <h1 className="mt-1">
              Quote {q.number} for {q.siteName}
            </h1>
            <p className="text-ink-2">{q.address}</p>
            <p className="mt-3 flex flex-wrap items-center gap-3">
              <QuoteBadge status={q.status} />
              {q.open && q.expiresOn && <span>Valid until {date(q.expiresOn)}</span>}
              {q.decidedAt && (
                <span>
                  by {q.decidedBy}, {dateTime(q.decidedAt)}
                </span>
              )}
            </p>
            {q.note && <p className="bg-ground mt-4 rounded-md px-4 py-3 whitespace-pre-wrap">{q.note}</p>}
            {q.open && <p className="mt-5">Untick what you do not want done.</p>}
            <ul className="border-line mt-3 border-t">
              {q.lines.map((line) => {
                const on = q.open ? !off.has(line.id) : line.approved !== false;
                return (
                  <li key={line.id} className={cx('border-line flex gap-3 border-b py-3', !on && 'text-ink-3')}>
                    {q.open && (
                      <input
                        type="checkbox"
                        checked={on}
                        aria-label={`Approve ${line.description}`}
                        onChange={(e) => {
                          const next = new Set(off);
                          if (e.target.checked) next.delete(line.id);
                          else next.add(line.id);
                          setOff(next);
                        }}
                        className="accent-ink mt-1 size-5 shrink-0"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <b className="font-semibold">{line.description}</b>
                      {line.problem && <p className="text-[14px]">{line.problem}</p>}
                      <p className="text-ink-2 text-[14px]">
                        {line.quantity} × {money(line.unitPriceCents, q.currency)}
                        {line.approved === false && ', not approved'}
                      </p>
                      <Photos urls={line.photos} />
                    </div>
                    <b className={cx('whitespace-nowrap', !on && 'line-through')}>
                      {money(lineTotal(line), q.currency)}
                    </b>
                  </li>
                );
              })}
            </ul>
            <p className="flex justify-between py-4 text-[20px] font-bold">
              <span>{q.open && off.size > 0 ? 'Total of what you chose' : 'Total'}</span>
              <span>{money(total, q.currency)}</span>
            </p>
            {q.open ? (
              <div className="border-ink border-t-2 pt-5">
                {chosen.length === 0 ? (
                  <p>Nothing is chosen. To refuse the whole quote, decline it.</p>
                ) : (
                  <Form
                    schema={signForm}
                    submit={
                      off.size
                        ? `Approve ${plural(chosen.length, 'line')} for ${money(total, q.currency)}`
                        : `Approve ${money(total, q.currency)}`
                    }
                    wideSubmit
                    onSubmit={(values) =>
                      send.mutateAsync({
                        action: 'approve',
                        body: { ...values, approvedLineIds: chosen.map((line) => line.id) },
                      })
                    }
                  >
                    <Field label="Your full name" name="signerName" autoComplete="name" />
                    <Check
                      name="consent"
                      label={`I approve this work for ${money(total, q.currency)} and agree that my typed name is my signature.`}
                      hint="We record the time and your IP address with your answer."
                    />
                  </Form>
                )}
                <p className="mt-4 text-center">
                  <Button look="quiet" onClick={() => setDeclining(true)}>
                    Decline this quote
                  </Button>
                </p>
              </div>
            ) : (
              <p className="bg-ground rounded-md px-4 py-3">
                {q.status === 'expired'
                  ? 'This quote has expired.'
                  : q.status === 'declined'
                    ? 'You declined this quote.'
                    : q.status === 'sent'
                      ? 'This quote cannot be answered online.'
                      : 'Thank you. The company was told and will plan the work.'}{' '}
                Questions? Contact {q.company.name}
                {q.company.phone && ` at ${q.company.phone}`}
                {q.company.email && ` or ${q.company.email}`}.
              </p>
            )}
            {declining && (
              <Dialog title="Decline this quote" onClose={() => setDeclining(false)}>
                <Form
                  schema={declineQuoteInput}
                  submit="Decline quote"
                  look="danger"
                  onCancel={() => setDeclining(false)}
                  onSubmit={async (body) => {
                    await send.mutateAsync({ action: 'decline', body });
                    setDeclining(false);
                  }}
                >
                  <Area label="Reason" name="reason" hint="Helps the company to send a better one" />
                  <Field label="Your full name" name="signerName" autoComplete="name" />
                </Form>
              </Dialog>
            )}
          </div>
        );
      }}
    </Loaded>
  );
}
