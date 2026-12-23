'use client';
import { CircleCheck, Circle } from 'lucide-react';
import Link from 'next/link';
import { DUE_STATUS_LABELS } from '@fip/core';
import { useGet } from '@/lib/api';
import { date, money, plural } from '@/lib/format';
import type { Dashboard as Data, RuleSet, User } from '@/lib/types';
import { useMe } from '../shell';
import { Card, cx, DUE_LOOK, Empty, LinkButton, Loaded, PageHeader, StatusBar, Table, VisitBadge } from '../ui';

export function Dashboard() {
  const query = useGet<Data>('/dashboard');
  return <Loaded query={query}>{(data) => (data.hasCustomers ? <Today data={data} /> : <Setup />)}</Loaded>;
}

function Today({ data }: { data: Data }) {
  const states = [
    { key: 'overdue', count: data.overdue },
    { key: 'needs_info', count: data.needsInfo },
    { key: 'due', count: data.due },
    { key: 'current', count: data.inService - data.overdue - data.needsInfo - data.due },
  ] as const;
  const todo = [
    {
      count: data.missing,
      text: plural(data.missing, 'extinguisher is', 'extinguishers are') + ' missing',
      href: '/app/units?status=missing',
    },
    {
      count: data.openDeficiencies,
      text: plural(data.openDeficiencies, 'deficiency', 'deficiencies') + ' not fixed yet',
      href: '/app/deficiencies',
    },
    {
      count: data.workToSchedule,
      text: plural(data.workToSchedule, 'approved job') + ' to schedule',
      href: '/app/review',
    },
    {
      count: data.quotesWaiting,
      text: `${plural(data.quotesWaiting, 'quote')} waiting for an answer, ${money(data.quotesWaitingCents)}`,
      href: '/app/quotes?status=sent',
    },
    {
      count: data.serviceRequests,
      text: plural(data.serviceRequests, 'service request') + ' from customers',
      href: '/app/review',
    },
    { count: data.toReview, text: plural(data.toReview, 'record') + ' to check', href: '/app/review' },
  ].filter((item) => item.count > 0);
  return (
    <>
      <PageHeader
        title="Today"
        sub={date(data.today)}
        actions={
          <LinkButton href="/app/schedule" look="primary">
            Plan visits
          </LinkButton>
        }
      />
      <Card title={`${plural(data.inService, 'extinguisher')} in service`}>
        <StatusBar counts={Object.fromEntries(states.map((s) => [s.key, s.count]))} />
        <ul className="mt-4 grid grid-cols-2 gap-y-4 md:grid-cols-4">
          {states.map(({ key, count }) => {
            const Icon = DUE_LOOK[key].icon;
            return (
              <li key={key}>
                <Link href={`/app/units?status=${key}`} className="group block">
                  <span className="flex items-center gap-1.5 text-[14px]">
                    <Icon className={cx('size-4', DUE_LOOK[key].ink)} aria-hidden /> {DUE_STATUS_LABELS[key]}
                  </span>{' '}
                  <b className="block text-[30px] leading-tight group-hover:underline">
                    {count.toLocaleString('en-US')}
                  </b>
                </Link>
              </li>
            );
          })}
        </ul>
      </Card>
      <div className="mt-5 grid items-start gap-5 lg:grid-cols-[1.4fr_1fr]">
        <Card title="Today’s visits" flush>
          {data.visits.length === 0 ? (
            <Empty title="No visits today">
              <LinkButton href="/app/schedule" small className="mt-2">
                See what is due
              </LinkButton>
            </Empty>
          ) : (
            <Table
              caption="Today’s visits"
              rows={data.visits}
              columns={[
                {
                  head: 'Site',
                  cell: (v) => (
                    <Link href={`/app/visits/${v.id}`} className="font-semibold hover:underline">
                      {v.siteName}
                    </Link>
                  ),
                },
                { head: 'Technician', cell: (v) => v.technicianName ?? 'Not assigned' },
                { head: 'Status', cell: (v) => <VisitBadge status={v.status} /> },
              ]}
            />
          )}
        </Card>
        <Card title="Needs your attention" flush>
          {todo.length === 0 ? (
            <Empty title="Nothing is waiting for you" />
          ) : (
            <ul className="border-line border-t">
              {todo.map((item) => (
                <li key={item.text} className="border-line border-b last:border-0">
                  <Link href={item.href} className="hover:bg-ground flex justify-between gap-4 px-5 py-3 font-medium">
                    {item.text} <span aria-hidden>→</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}

/** The first steps after signing up, until there is a customer to work for. */
function Setup() {
  const me = useMe();
  const rules = useGet<RuleSet[]>('/rule-sets');
  const users = useGet<User[]>('/users');
  const steps = [
    {
      done: true,
      title: 'Create your company',
      text: me.company.name,
      href: '/app/settings/company',
      action: 'Edit details',
    },
    {
      done: false,
      title: 'Check the inspection rules',
      text: `${rules.data?.[0]?.name ?? 'The default set'} follows NFPA 10. Compare it with what your fire authority enforces.`,
      href: '/app/settings/rules',
      action: 'Open rules',
    },
    {
      done: false,
      title: 'Add your customers and extinguishers',
      text: 'Import a spreadsheet, or add the first customer by hand.',
      href: '/app/import',
      action: 'Import a spreadsheet',
      primary: true,
    },
    {
      done: (users.data?.length ?? 0) > 1,
      title: 'Invite your technicians',
      text: 'They get an email with a link to set a password, then sign in on the phone app.',
      href: '/app/team',
      action: 'Invite',
    },
  ];
  return (
    <>
      <PageHeader title={`Welcome, ${me.name.split(' ')[0]}`} sub="Four steps to your first inspection." />
      <Card flush>
        <ol>
          {steps.map((step) => (
            <li
              key={step.title}
              className="border-line flex flex-wrap items-center gap-4 border-b px-5 py-4 last:border-0"
            >
              {step.done ? (
                <CircleCheck className="text-ok size-6" aria-label="Done" />
              ) : (
                <Circle className="text-line-strong size-6" aria-label="To do" />
              )}
              <div className="min-w-60 flex-1">
                <h2>{step.title}</h2>
                <p className="text-ink-2">{step.text}</p>
              </div>
              <LinkButton href={step.href} look={step.primary ? 'primary' : 'secondary'}>
                {step.action}
              </LinkButton>
            </li>
          ))}
        </ol>
      </Card>
    </>
  );
}
