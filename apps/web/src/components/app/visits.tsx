'use client';
import { useRef, useState } from 'react';
import { z } from 'zod';
import {
  checklistLabel,
  DEFICIENCY_LABELS,
  email,
  SERVICE_LABELS,
  TYPE_LABELS,
  VISIT_STATUSES,
  type VisitStatus,
} from '@fip/core';
import { api, query, useGet, usePages, useSend } from '@/lib/api';
import { date, dateTime, humanize, place } from '@/lib/format';
import type { DeficiencyRow, Review as ReviewData, Visit, VisitRow } from '@/lib/types';
import { Area, Field, Filter, Form } from '../form';
import { useToast } from '../providers';
import { useMe } from '../shell';
import {
  Button,
  Card,
  DeficiencyBadge,
  Dialog,
  Empty,
  Facts,
  LinkButton,
  Loaded,
  PagedTable,
  PageHeader,
  Photos,
  Problem,
  SeverityBadge,
  Table,
  TextLink,
  VisitBadge,
} from '../ui';
import { InspectionResult } from './units';

export function Visits() {
  const [status, setStatus] = useState<string>('submitted');
  const pages = usePages<VisitRow>(`/visits/list${query({ status })}`);
  return (
    <>
      <PageHeader title="Visits and reports" />
      <Card flush>
        <div className="px-5 py-4">
          <Filter
            label="Status"
            value={status}
            onChange={setStatus}
            options={VISIT_STATUSES.map((s) => [s, humanize(s)])}
            empty="Every status"
          />
        </div>
        <PagedTable
          pages={pages}
          caption="Visits"
          empty={
            <Empty title={status === 'submitted' ? 'No submitted visits yet' : 'No visits here'}>
              Visits appear here as soon as the phone has synced.
            </Empty>
          }
          columns={[
            { head: 'Date', cell: (v) => <TextLink href={`/app/visits/${v.id}`}>{date(v.scheduledOn)}</TextLink> },
            {
              head: 'Site',
              cell: (v) => (
                <>
                  {v.siteName}
                  <span className="text-ink-2 block text-[13px]">{v.customerName}</span>
                </>
              ),
            },
            { head: 'Technician', cell: (v) => v.technicianName ?? 'Not assigned', wide: true },
            { head: 'Status', cell: (v) => <VisitBadge status={v.status as VisitStatus} /> },
            {
              head: 'Records',
              align: 'right',
              cell: (v) => (
                <>
                  {v.inspections}
                  {v.failed > 0 && <span className="text-overdue-ink block text-[13px]">{v.failed} failed</span>}
                </>
              ),
            },
            {
              head: 'Report',
              cell: (v) =>
                v.reportSentAt ? `Sent ${dateTime(v.reportSentAt)}` : v.status === 'submitted' ? 'Not sent' : '',
              wide: true,
            },
          ]}
        />
      </Card>
    </>
  );
}

/** One or more addresses separated by commas. */
const sendForm = z.object({
  to: z
    .string()
    .transform((text) => text.split(/[,;\s]+/).filter(Boolean))
    .pipe(z.array(email).min(1, 'Enter at least one email address').max(10)),
});
export function SendDialog({
  title,
  path,
  contacts,
  submit,
  onDone,
  onClose,
}: {
  title: string;
  path: string;
  contacts: string[];
  submit: string;
  onDone: () => void;
  onClose: () => void;
}) {
  // The same key for every try from this dialog, so a click after a lost answer cannot send the email twice.
  const key = useRef(crypto.randomUUID());
  const send = useSend((body: object) => api(path, { method: 'POST', body, idempotencyKey: key.current }));
  return (
    <Dialog title={title} onClose={onClose}>
      <Form
        schema={sendForm}
        submit={submit}
        onCancel={onClose}
        onSubmit={async (body) => {
          await send.mutateAsync(body);
          onDone();
          onClose();
        }}
      >
        <Field
          label="Send to"
          name="to"
          defaultValue={contacts.join(', ')}
          hint="Separate several addresses with commas"
          autoFocus
        />
      </Form>
    </Dialog>
  );
}

export function VisitDetail({ id }: { id: string }) {
  const visit = useGet<Visit>(`/visits/${id}`);
  const zone = useMe().company.timezone;
  const toast = useToast();
  const [sending, setSending] = useState(false);
  const [correcting, setCorrecting] = useState<Visit['inspections'][number] | null>(null);
  return (
    <Loaded query={visit}>
      {(v) => {
        const corrected = new Set(v.inspections.map((i) => i.correctsId));
        return (
          <>
            <PageHeader
              back={{ href: '/app/visits', label: 'Visits' }}
              title={v.siteName}
              sub={
                <span className="flex flex-wrap items-center gap-3">
                  <VisitBadge status={v.status} /> {date(v.scheduledOn)}, {v.technicianName ?? 'not assigned'}
                </span>
              }
              actions={
                v.status === 'submitted' && (
                  <>
                    <a
                      href={`/api/v1/visits/${id}/report-preview`}
                      target="_blank"
                      rel="noreferrer"
                      className="border-line-strong bg-paper hover:bg-ground inline-flex min-h-10 items-center rounded-md border px-4 text-[14px] font-semibold"
                    >
                      Preview report
                    </a>
                    <LinkButton href={`/app/quotes/new${query({ site: v.siteId })}`}>New quote</LinkButton>
                    <Button look="primary" onClick={() => setSending(true)}>
                      Send report
                    </Button>
                  </>
                )
              }
            />
            {v.flags.map((flag) => (
              <p key={flag.id} className="bg-due-wash text-due-ink mb-4 rounded-md px-4 py-3">
                {flag.detail}
              </p>
            ))}
            <div className="mb-5 grid items-start gap-5 lg:grid-cols-[1.3fr_1fr]">
              <Card title="On site">
                <Facts
                  items={[
                    ['Address', v.address],
                    ['Checked in', v.checkedInAt && dateTime(v.checkedInAt, zone)],
                    ['Checked out', v.checkedOutAt && dateTime(v.checkedOutAt, zone)],
                    ['Notes', v.notes],
                  ]}
                />
                {v.signatures.length > 0 && (
                  <div className="mt-5 flex flex-wrap gap-6">
                    {v.signatures.map((s) => (
                      <figure key={s.role + s.signedAt}>
                        {s.image ? (
                          <img
                            src={s.image}
                            alt={`Signature of ${s.signerName}`}
                            className="border-line h-20 rounded-sm border bg-white"
                          />
                        ) : (
                          <span className="text-ink-2">Signature still on the phone</span>
                        )}
                        <figcaption className="mt-1 text-[13px]">
                          {s.signerName}, {s.role}
                        </figcaption>
                      </figure>
                    ))}
                  </div>
                )}
              </Card>
              <Card title="Reports sent" flush>
                {v.reports.length === 0 ? (
                  <Empty title="No report yet">
                    {v.status === 'submitted'
                      ? 'It is sent once all photos have arrived.'
                      : 'It is sent when the technician submits the visit.'}
                  </Empty>
                ) : (
                  <Table
                    caption="Reports"
                    rows={v.reports}
                    columns={[
                      {
                        head: 'Version',
                        cell: (r) => (
                          <a
                            className="font-medium underline underline-offset-3"
                            href={`/api/v1/reports/${r.id}/pdf`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Version {r.version}
                          </a>
                        ),
                      },
                      { head: 'Sent', cell: (r) => (r.sentAt ? dateTime(r.sentAt, zone) : 'No contacts') },
                      { head: 'To', cell: (r) => <span className="break-all">{r.sentTo.join(', ')}</span> },
                    ]}
                  />
                )}
              </Card>
            </div>
            <Card title="Services recorded" flush className="mb-5">
              {v.inspections.length === 0 ? (
                <Empty title="Nothing recorded yet" />
              ) : (
                <Table
                  caption="Services recorded"
                  rows={v.inspections}
                  columns={[
                    {
                      head: 'Tag',
                      cell: (i) => (
                        <TextLink href={`/app/units/${i.unitId}`} className="code">
                          {i.tagCode ?? 'No tag'}
                        </TextLink>
                      ),
                    },
                    {
                      head: 'Extinguisher',
                      cell: (i) => (
                        <>
                          {TYPE_LABELS[i.type]}
                          <span className="text-ink-2 block text-[13px]">{place(i)}</span>
                        </>
                      ),
                      wide: true,
                    },
                    {
                      head: 'Service',
                      cell: (i) => (
                        <>
                          {SERVICE_LABELS[i.service]}
                          <span className="text-ink-2 block text-[13px]">{dateTime(i.performedAt, zone)}</span>
                        </>
                      ),
                    },
                    { head: 'Result', cell: (i) => <InspectionResult inspection={i} replaced={corrected.has(i.id)} /> },
                    {
                      head: <span className="sr-only">Actions</span>,
                      align: 'right',
                      cell: (i) =>
                        !corrected.has(i.id) && (
                          <Button small look="quiet" onClick={() => setCorrecting(i)}>
                            Correct
                          </Button>
                        ),
                    },
                  ]}
                />
              )}
            </Card>
            {v.deficiencies.length > 0 && (
              <Card title="Deficiencies" flush>
                <Table
                  caption="Deficiencies"
                  rows={v.deficiencies}
                  columns={[
                    {
                      head: 'Tag',
                      cell: (d) => (
                        <TextLink href={`/app/units/${d.unitId}`} className="code">
                          {d.tagCode ?? 'No tag'}
                        </TextLink>
                      ),
                    },
                    {
                      head: 'Problem',
                      cell: (d) => (
                        <>
                          {DEFICIENCY_LABELS[d.type]}
                          {d.note && <span className="text-ink-2 block">{d.note}</span>}
                          <Photos urls={d.photos} />
                        </>
                      ),
                    },
                    { head: 'Severity', cell: (d) => <SeverityBadge status={d.severity} />, wide: true },
                    { head: 'Status', cell: (d) => <DeficiencyBadge status={d.status} /> },
                  ]}
                />
              </Card>
            )}
            {sending && (
              <SendDialog
                title="Send report"
                submit="Send report"
                path={`/visits/${id}/report`}
                contacts={v.contacts.filter((c) => c.receivesReports).map((c) => c.email)}
                onDone={() => toast('Report sent')}
                onClose={() => setSending(false)}
              />
            )}
            {correcting && <CorrectDialog inspection={correcting} onClose={() => setCorrecting(null)} />}
          </>
        );
      }}
    </Loaded>
  );
}

const reasonForm = z.object({
  reason: z.string().trim().min(1, 'Say why the record is corrected').max(500),
  note: z.string(),
});
function CorrectDialog({ inspection: i, onClose }: { inspection: Visit['inspections'][number]; onClose: () => void }) {
  const toast = useToast();
  const [items, setItems] = useState(i.items);
  const save = useSend((body: object) => api(`/inspections/${i.id}/corrections`, { method: 'POST', body }));
  return (
    <Dialog title={`Correct the record of ${i.tagCode ?? 'this unit'}`} onClose={onClose} wide>
      <p className="text-ink-2 mb-4">
        The original stays in the history. Reports and due dates use the corrected record from now on. Send the report
        again if the customer already has it.
      </p>
      <Form
        schema={reasonForm}
        submit="Save correction"
        onCancel={onClose}
        onSubmit={async (body) => {
          await save.mutateAsync({ ...body, items });
          toast('Correction saved');
          onClose();
        }}
      >
        <fieldset>
          <legend className="mb-1 font-semibold">{SERVICE_LABELS[i.service]}</legend>
          {items.map((item, index) => (
            <div
              key={item.key}
              className="border-line flex flex-wrap items-center justify-between gap-2 border-b py-1.5"
            >
              <span>{checklistLabel(i.service, item.key)}</span>
              <span className="flex gap-4">
                {([true, false] as const).map((passed) => (
                  <label key={String(passed)} className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      name={`_${item.key}`}
                      checked={item.passed === passed}
                      onChange={() => setItems(items.map((other, at) => (at === index ? { ...other, passed } : other)))}
                      className="accent-ink size-4"
                    />
                    {passed ? 'Pass' : 'Fail'}
                  </label>
                ))}
              </span>
            </div>
          ))}
        </fieldset>
        <Field label="Reason for the correction" name="reason" hint="Printed on the report" />
        <Area label="Note" name="note" defaultValue={i.note} />
      </Form>
    </Dialog>
  );
}

export function Deficiencies() {
  const [status, setStatus] = useState('unfixed');
  const pages = usePages<DeficiencyRow>(`/deficiencies${query({ status })}`);
  return (
    <>
      <PageHeader title="Deficiencies" />
      <Card flush>
        <div className="px-5 py-4">
          <Filter
            label="Status"
            value={status}
            onChange={setStatus}
            options={[
              ['unfixed', 'Not fixed'],
              ['open', 'Open, no quote'],
              ['quoted', 'Quoted'],
              ['approved', 'Approved, to do'],
              ['fixed', 'Fixed'],
            ]}
            empty="All"
          />
        </div>
        <PagedTable
          pages={pages}
          caption="Deficiencies"
          empty={<Empty title={status === 'unfixed' ? 'Everything is fixed' : 'Nothing here'} />}
          columns={[
            {
              head: 'Site',
              cell: (d) => (
                <>
                  <TextLink href={`/app/sites/${d.siteId}`}>{d.siteName}</TextLink>
                  <span className="text-ink-2 block text-[13px]">
                    {date(d.recordedAt.slice(0, 10))}, {d.recordedBy}
                  </span>
                </>
              ),
            },
            {
              head: 'Tag',
              cell: (d) => (
                <>
                  <TextLink href={`/app/units/${d.unitId}`} className="code">
                    {d.tagCode ?? 'No tag'}
                  </TextLink>
                  <span className="text-ink-2 block text-[13px]">{place(d)}</span>
                </>
              ),
            },
            {
              head: 'Problem',
              cell: (d) => (
                <>
                  {DEFICIENCY_LABELS[d.type]}
                  {d.note && <span className="text-ink-2 block">{d.note}</span>}
                  <Photos urls={d.photos} />
                </>
              ),
            },
            { head: 'Severity', cell: (d) => <SeverityBadge status={d.severity} />, wide: true },
            {
              head: 'Status',
              cell: (d) => (
                <span className="grid justify-items-start gap-1.5">
                  <DeficiencyBadge status={d.status} />
                  {d.status === 'open' && (
                    <TextLink className="text-[13px]" href={`/app/quotes/new${query({ site: d.siteId })}`}>
                      Write a quote
                    </TextLink>
                  )}
                </span>
              ),
            },
          ]}
        />
      </Card>
    </>
  );
}

export function Review() {
  const toast = useToast();
  const review = useGet<ReviewData>('/review');
  const resolve = useSend(
    (id: string) => api(`/review/${id}/resolve`, { method: 'POST' }),
    () => toast('Marked as done'),
  );
  const done = (id: string) => (
    <Button small busy={resolve.isPending && resolve.variables === id} onClick={() => resolve.mutate(id)}>
      Mark as done
    </Button>
  );
  return (
    <>
      <PageHeader title="To review" />
      {resolve.error && (
        <div className="mb-4">
          <Problem error={resolve.error} />
        </div>
      )}
      <Loaded query={review}>
        {({ flags, requests, work }) => (
          <div className="grid gap-5">
            <Card title="Approved work to schedule" flush>
              {work.length === 0 ? (
                <Empty title="All approved work is scheduled or done" />
              ) : (
                <Table
                  caption="Approved work"
                  rows={work}
                  columns={[
                    { head: 'Site', cell: (w) => <TextLink href={`/app/sites/${w.siteId}`}>{w.siteName}</TextLink> },
                    { head: 'Work', cell: (w) => `${w.quantity} × ${w.description}` },
                    { head: 'Quote', cell: (w) => w.quoteNumber, wide: true },
                    {
                      head: <span className="sr-only">Actions</span>,
                      align: 'right',
                      cell: (w) => (
                        <LinkButton small href={`/app/schedule${query({ site: w.siteId })}`}>
                          Schedule visit
                        </LinkButton>
                      ),
                    },
                  ]}
                />
              )}
            </Card>
            <Card title="Requests from customers" flush>
              {requests.length === 0 ? (
                <Empty title="No open requests" />
              ) : (
                <Table
                  caption="Service requests"
                  rows={requests}
                  columns={[
                    {
                      head: 'Site',
                      cell: (r) => (
                        <>
                          <TextLink href={`/app/sites/${r.siteId}`}>{r.siteName}</TextLink>
                          <span className="text-ink-2 block text-[13px]">{dateTime(r.createdAt)}</span>
                        </>
                      ),
                    },
                    { head: 'Message', cell: (r) => <span className="whitespace-pre-wrap">{r.message}</span> },
                    { head: <span className="sr-only">Actions</span>, align: 'right', cell: (r) => done(r.id) },
                  ]}
                />
              )}
            </Card>
            <Card title="Records to check" flush>
              {flags.length === 0 ? (
                <Empty title="Nothing to check">
                  Records that two people made for the same unit, or a phone with a wrong clock, show up here.
                </Empty>
              ) : (
                <Table
                  caption="Records to check"
                  rows={flags}
                  columns={[
                    {
                      head: 'What happened',
                      cell: (f) => (
                        <>
                          {f.detail}
                          <span className="mt-1 flex gap-3 text-[13px]">
                            {f.unitId && <TextLink href={`/app/units/${f.unitId}`}>Open unit</TextLink>}
                            {f.visitId && <TextLink href={`/app/visits/${f.visitId}`}>Open visit</TextLink>}
                          </span>
                        </>
                      ),
                    },
                    { head: 'When', cell: (f) => dateTime(f.createdAt), wide: true },
                    { head: <span className="sr-only">Actions</span>, align: 'right', cell: (f) => done(f.id) },
                  ]}
                />
              )}
            </Card>
          </div>
        )}
      </Loaded>
    </>
  );
}
