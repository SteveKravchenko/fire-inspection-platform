'use client';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { z } from 'zod';
import {
  addDays,
  agreementInput,
  FREQUENCIES,
  isoDate,
  localDate,
  SERVICE_LABELS,
  uuid,
  visitInput,
  type Service,
} from '@fip/core';
import { api, query, useGet, useSend, type Page } from '@/lib/api';
import { date, humanize, plural, shortDay, weekStart } from '@/lib/format';
import type { Agreement, CalendarVisit, DueSite, Site, SiteRow, User } from '@/lib/types';
import { Area, Check, Choose, Field, Filter, Form, Row, type Choice } from '../form';
import { useToast } from '../providers';
import { useMe } from '../shell';
import { Badge, Button, Card, cx, Dialog, Empty, Loaded, PageHeader, Table, TextLink, VisitBadge } from '../ui';

const TABS = [
  ['due', 'What is due'],
  ['calendar', 'Calendar'],
  ['agreements', 'Service agreements'],
] as const;

export function Schedule() {
  const params = useSearchParams();
  const siteId = params.get('site');
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('due');
  const [planning, setPlanning] = useState(siteId !== null);
  return (
    <>
      <PageHeader
        title="Schedule"
        actions={
          <Button look="primary" onClick={() => setPlanning(true)}>
            Schedule visit
          </Button>
        }
      />
      <div role="tablist" aria-label="Schedule" className="border-line mb-5 flex gap-1 border-b">
        {TABS.map(([key, label]) => (
          <button
            key={key}
            role="tab"
            type="button"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={cx(
              '-mb-px border-b-3 px-4 py-2 font-semibold',
              tab === key ? 'border-ink' : 'text-ink-2 hover:text-ink border-transparent',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'due' && <DueList />}
      {tab === 'calendar' && <Calendar />}
      {tab === 'agreements' && <Agreements />}
      {planning && <VisitDialog siteId={siteId} onClose={() => setPlanning(false)} />}
    </>
  );
}

export function useTechnicians(): Choice[] {
  const users = useGet<User[]>('/users').data ?? [];
  return users.filter((user) => user.active && !user.pending).map((user) => [user.id, user.name]);
}
export const useToday = () => localDate(new Date(), useMe().company.timezone);

const bulkForm = z.object({ technicianId: uuid.nullable(), scheduledOn: isoDate });
function DueList() {
  const toast = useToast();
  const today = useToday();
  const technicians = useTechnicians();
  const [days, setDays] = useState('30');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState(false);
  const due = useGet<{ items: DueSite[] }>(`/due?days=${days}`);
  const create = useSend((body: object) => api<{ created: number }>('/visits/bulk', { method: 'POST', body }));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(chosen);
    if (on) next.add(id);
    else next.delete(id);
    setChosen(next);
  };
  return (
    <Card flush>
      <div className="flex flex-wrap items-center gap-3 px-5 py-4">
        <Filter
          label="Time span"
          value={days}
          onChange={setDays}
          options={[
            ['30', 'Due in 30 days'],
            ['60', 'Due in 60 days'],
            ['90', 'Due in 90 days'],
          ]}
        />
        <p className="text-ink-2">Includes everything overdue.</p>
        {chosen.size > 0 && (
          <Button look="primary" className="ml-auto" onClick={() => setOpen(true)}>
            Schedule {plural(chosen.size, 'site')}
          </Button>
        )}
      </div>
      <Loaded query={due}>
        {({ items }) =>
          items.length === 0 ? (
            <Empty title={`Nothing is due in the next ${days} days`} />
          ) : (
            <Table
              caption="Sites with work due"
              rows={items.map((item) => ({ ...item, id: item.siteId }))}
              columns={[
                {
                  head: <span className="sr-only">Select</span>,
                  cell: (s) => (
                    <input
                      type="checkbox"
                      className="accent-ink size-4"
                      aria-label={`Select ${s.siteName}`}
                      checked={chosen.has(s.id)}
                      onChange={(e) => toggle(s.id, e.target.checked)}
                    />
                  ),
                },
                {
                  head: 'Site',
                  cell: (s) => (
                    <>
                      <TextLink href={`/app/sites/${s.id}`}>{s.siteName}</TextLink>
                      <span className="text-ink-2 block text-[13px]">{s.customerName}</span>
                    </>
                  ),
                },
                {
                  head: 'Work',
                  wide: true,
                  cell: (s) =>
                    Object.entries(s.services).map(([service, count]) => (
                      <span key={service} className="block text-[13px]">
                        {count} × {SERVICE_LABELS[service as Service].toLowerCase()}
                      </span>
                    )),
                },
                { head: 'Units', align: 'right', cell: (s) => s.units },
                {
                  head: 'Earliest',
                  cell: (s) => (
                    <span className="grid justify-items-start gap-1">
                      {s.earliest ? date(s.earliest) : 'Unknown'}
                      {s.overdue > 0 && <Badge tone="overdue">{s.overdue} overdue</Badge>}
                      {s.needsInfo > 0 && <Badge tone="info">{s.needsInfo} without dates</Badge>}
                    </span>
                  ),
                },
                {
                  head: 'Next visit',
                  wide: true,
                  cell: (s) =>
                    s.nextVisitOn ? date(s.nextVisitOn) : <span className="text-ink-2">Not scheduled</span>,
                },
              ]}
            />
          )
        }
      </Loaded>
      {open && (
        <Dialog title={`Schedule ${plural(chosen.size, 'visit')}`} onClose={() => setOpen(false)}>
          <Form
            schema={bulkForm}
            submit="Schedule"
            onCancel={() => setOpen(false)}
            onSubmit={async (body) => {
              const { created } = await create.mutateAsync({ ...body, siteIds: [...chosen] });
              toast(`${plural(created, 'visit')} scheduled`);
              setChosen(new Set());
              setOpen(false);
            }}
          >
            <Field label="Date" name="scheduledOn" type="date" min={today} defaultValue={today} />
            <Choose
              key={technicians.length}
              label="Technician"
              name="technicianId"
              options={technicians}
              empty="Decide later"
            />
          </Form>
        </Dialog>
      )}
    </Card>
  );
}

const visitForm = visitInput.extend({ siteId: z.uuid('Choose a site') });
function VisitDialog({ siteId, onClose }: { siteId: string | null; onClose: () => void }) {
  const toast = useToast();
  const today = useToday();
  const technicians = useTechnicians();
  const site = useGet<Site>(siteId && `/sites/${siteId}`);
  const sites = useGet<Page<SiteRow>>(siteId ? null : '/sites?limit=100');
  const create = useSend((body: object) => api('/visits', { method: 'POST', body }));
  return (
    <Dialog title={site.data ? `Schedule a visit to ${site.data.name}` : 'Schedule a visit'} onClose={onClose}>
      <Form
        schema={visitForm}
        extra={siteId ? { siteId } : undefined}
        submit="Schedule visit"
        onCancel={onClose}
        onSubmit={async (body) => {
          await create.mutateAsync(body);
          toast('Visit scheduled');
          onClose();
        }}
      >
        {!siteId && (
          <Choose
            key={sites.data ? 'ready' : 'loading'}
            label="Site"
            name="siteId"
            empty="Choose a site"
            options={(sites.data?.items ?? []).map((s) => [s.id, `${s.name} (${s.customerName})`])}
            hint={
              sites.data?.nextCursor
                ? 'The first 100 sites. For others, open the site and choose Schedule visit.'
                : undefined
            }
          />
        )}
        <Row>
          <Field label="Date" name="scheduledOn" type="date" defaultValue={today} />
          <Choose
            key={technicians.length}
            label="Technician"
            name="technicianId"
            options={technicians}
            empty="Decide later"
          />
        </Row>
        <Area label="Notes for the technician" name="notes" />
      </Form>
    </Dialog>
  );
}

const moveForm = z.object({ technicianId: uuid.nullable(), scheduledOn: isoDate });
function Calendar() {
  const toast = useToast();
  const today = useToday();
  const technicians = useTechnicians();
  const [from, setFrom] = useState(weekStart(today));
  const [editing, setEditing] = useState<CalendarVisit | null>(null);
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const visits = useGet<{ items: CalendarVisit[] }>(`/visits${query({ from, to: days[6] })}`);
  const update = useSend((input: { id: string; body: object }) =>
    api(`/visits/${input.id}`, { method: 'PATCH', body: input.body }),
  );
  const route = useSend(
    (body: { technicianId: string; date: string }) =>
      api<{ order: string[]; withoutLocation: number }>('/visits/suggest-route', { method: 'POST', body }),
    ({ withoutLocation }) =>
      toast(
        withoutLocation
          ? `Route ordered. ${plural(withoutLocation, 'site')} without coordinates went last.`
          : 'Route ordered',
      ),
  );
  return (
    <Card flush>
      <div className="flex flex-wrap items-center gap-2 px-5 py-4">
        <Button small onClick={() => setFrom(addDays(from, -7))}>
          ← Week before
        </Button>
        <Button small onClick={() => setFrom(weekStart(today))}>
          This week
        </Button>
        <Button small onClick={() => setFrom(addDays(from, 7))}>
          Week after →
        </Button>
        <h2 className="ml-2">
          {date(from)} to {date(days[6])}
        </h2>
      </div>
      <Loaded query={visits}>
        {({ items }) => {
          const rows: Choice[] = [
            ...technicians.filter(([id]) => items.some((v) => v.technicianId === id)),
            ...(items.some((v) => !v.technicianId) ? [['', 'Not assigned'] as const] : []),
          ];
          if (rows.length === 0) return <Empty title="No visits this week" />;
          return (
            <div className="relative overflow-x-auto" tabIndex={0} role="region" aria-label="Week calendar">
              <table className="w-full min-w-[960px] table-fixed border-collapse text-[13px]">
                <thead>
                  <tr className="border-line border-y text-left">
                    <th scope="col" className="w-32 px-3 py-2 pl-5">
                      Technician
                    </th>
                    {days.map((day) => (
                      <th key={day} scope="col" className={cx('px-2 py-2', day === today && 'bg-tag')}>
                        {shortDay(day)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map(([technicianId, name]) => (
                    <tr key={technicianId} className="border-line border-b align-top last:border-0">
                      <th scope="row" className="px-3 py-3 pl-5 text-left text-[14px]">
                        {name}
                      </th>
                      {days.map((day) => {
                        const list = items.filter(
                          (v) => (v.technicianId ?? '') === technicianId && v.scheduledOn === day,
                        );
                        return (
                          <td key={day} className="border-line border-l p-1.5">
                            <div className="grid gap-1.5">
                              {list.map((v) => (
                                <button
                                  key={v.id}
                                  type="button"
                                  onClick={() => setEditing(v)}
                                  className={cx(
                                    'border-line hover:border-ink rounded-sm border border-l-4 px-2 py-1.5 text-left',
                                    v.status === 'submitted'
                                      ? 'border-l-ok'
                                      : v.status === 'in_progress'
                                        ? 'border-l-due'
                                        : 'border-l-ink',
                                  )}
                                >
                                  <span className="block font-semibold">{v.siteName}</span>
                                  <span className="text-ink-2">
                                    {humanize(v.status)}
                                    {v.fromAgreement && ', agreement'}
                                  </span>
                                </button>
                              ))}
                              {technicianId && list.filter((v) => v.status === 'scheduled').length > 2 && (
                                <Button
                                  small
                                  look="quiet"
                                  busy={route.isPending}
                                  onClick={() => route.mutate({ technicianId, date: day })}
                                >
                                  Order route
                                </Button>
                              )}
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }}
      </Loaded>
      {editing && (
        <Dialog title={editing.siteName} onClose={() => setEditing(null)}>
          <p className="mb-4 flex flex-wrap items-center gap-3">
            <VisitBadge status={editing.status} /> {editing.address}
          </p>
          {editing.status === 'scheduled' ? (
            <>
              <Form
                schema={moveForm}
                submit="Save"
                onCancel={() => setEditing(null)}
                onSubmit={async (body) => {
                  await update.mutateAsync({ id: editing.id, body });
                  toast('Visit changed');
                  setEditing(null);
                }}
              >
                <Row>
                  <Field label="Date" name="scheduledOn" type="date" defaultValue={editing.scheduledOn} />
                  <Choose
                    label="Technician"
                    name="technicianId"
                    options={technicians}
                    empty="Decide later"
                    defaultValue={editing.technicianId ?? ''}
                  />
                </Row>
              </Form>
              <div className="border-line mt-5 border-t pt-4">
                <Button
                  look="danger"
                  small
                  busy={update.isPending}
                  onClick={() =>
                    update.mutate(
                      { id: editing.id, body: { status: 'cancelled' } },
                      {
                        onSuccess: () => {
                          toast('Visit cancelled');
                          setEditing(null);
                        },
                      },
                    )
                  }
                >
                  Cancel this visit
                </Button>
              </div>
            </>
          ) : (
            <TextLink href={`/app/visits/${editing.id}`}>Open the visit</TextLink>
          )}
        </Dialog>
      )}
    </Card>
  );
}

const FREQUENCY_CHOICES = FREQUENCIES.map(
  (f) =>
    [
      f,
      { monthly: 'Every month', quarterly: 'Every 3 months', semiannual: 'Every 6 months', annual: 'Every year' }[f],
    ] as const,
);
const agreementForm = agreementInput.extend({ siteId: z.uuid('Choose a site') });
function Agreements() {
  const toast = useToast();
  const today = useToday();
  const technicians = useTechnicians();
  const agreements = useGet<{ items: Agreement[] }>('/service-agreements');
  const [editing, setEditing] = useState<Agreement | 'new' | null>(null);
  const sites = useGet<Page<SiteRow>>(editing === 'new' ? '/sites?limit=100' : null);
  const current = editing === 'new' ? null : editing;
  const save = useSend(({ siteId, ...body }: { siteId: string }) =>
    api(current ? `/service-agreements/${current.id}` : '/service-agreements', {
      method: current ? 'PUT' : 'POST',
      body: current ? body : { ...body, siteId },
    }),
  );
  return (
    <Card flush>
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <p className="text-ink-2">Visits from an agreement appear in the calendar five weeks ahead.</p>
        <Button onClick={() => setEditing('new')}>Add agreement</Button>
      </div>
      <Loaded query={agreements}>
        {({ items }) =>
          items.length === 0 ? (
            <Empty title="No service agreements yet">Add one for each site you visit on a fixed schedule.</Empty>
          ) : (
            <Table
              caption="Service agreements"
              rows={items}
              columns={[
                {
                  head: 'Site',
                  cell: (a) => (
                    <>
                      <TextLink href={`/app/sites/${a.siteId}`}>{a.siteName}</TextLink>
                      <span className="text-ink-2 block text-[13px]">{a.customerName}</span>
                    </>
                  ),
                },
                { head: 'How often', cell: (a) => FREQUENCY_CHOICES.find(([key]) => key === a.frequency)?.[1] },
                { head: 'Next visit to plan', cell: (a) => (a.active ? date(a.nextVisitOn) : 'Paused') },
                { head: 'Technician', cell: (a) => a.technicianName ?? 'Decide later', wide: true },
                {
                  head: <span className="sr-only">Actions</span>,
                  align: 'right',
                  cell: (a) => (
                    <Button small look="quiet" onClick={() => setEditing(a)}>
                      Edit
                    </Button>
                  ),
                },
              ]}
            />
          )
        }
      </Loaded>
      {editing && (
        <Dialog
          title={current ? `Agreement for ${current.siteName}` : 'Add service agreement'}
          onClose={() => setEditing(null)}
        >
          <Form
            schema={agreementForm}
            extra={current ? { siteId: current.siteId } : undefined}
            submit={current ? 'Save' : 'Add agreement'}
            onCancel={() => setEditing(null)}
            onSubmit={async (body) => {
              await save.mutateAsync(body);
              toast('Agreement saved');
              setEditing(null);
            }}
          >
            {!current && (
              <Choose
                key={sites.data ? 'ready' : 'loading'}
                label="Site"
                name="siteId"
                empty="Choose a site"
                options={(sites.data?.items ?? []).map((s) => [s.id, `${s.name} (${s.customerName})`])}
              />
            )}
            <Row>
              <Choose
                label="How often"
                name="frequency"
                options={FREQUENCY_CHOICES}
                defaultValue={current?.frequency}
              />
              <Field
                label="Next visit on"
                name="nextVisitOn"
                type="date"
                defaultValue={current?.nextVisitOn ?? today}
              />
            </Row>
            <Choose
              key={technicians.length}
              label="Technician"
              name="technicianId"
              options={technicians}
              empty="Decide later"
              defaultValue={current?.technicianId ?? ''}
            />
            <Area label="Notes" name="notes" defaultValue={current?.notes} />
            <Check
              name="active"
              label="Active"
              defaultChecked={current?.active ?? true}
              hint="A paused agreement creates no new visits."
            />
          </Form>
        </Dialog>
      )}
    </Card>
  );
}
