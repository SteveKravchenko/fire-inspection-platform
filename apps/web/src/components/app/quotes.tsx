'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { DEFICIENCY_LABELS, lineTotal, QUOTE_STATUSES, quoteInput, quoteTotal, uuid } from '@fip/core';
import { z } from 'zod';
import { api, query, useGet, usePages, useSend, type Page } from '@/lib/api';
import { date, dateTime, humanize, money } from '@/lib/format';
import type { PriceItem, Quote, QuoteRow, QuoteSuggestion, SiteRow } from '@/lib/types';
import { Area, Choose, Field, Filter, Form } from '../form';
import { useToast } from '../providers';
import {
  Button,
  Card,
  Empty,
  Facts,
  LinkButton,
  Loaded,
  PagedTable,
  PageHeader,
  QuoteBadge,
  Table,
  TextLink,
} from '../ui';
import { SendDialog } from './visits';

export function Quotes() {
  const [status, setStatus] = useState(useSearchParams().get('status') ?? '');
  const pages = usePages<QuoteRow>(`/quotes${query({ status })}`);
  return (
    <>
      <PageHeader
        title="Quotes"
        actions={
          <LinkButton href="/app/quotes/new" look="primary">
            New quote
          </LinkButton>
        }
      />
      <Card flush>
        <div className="px-5 py-4">
          <Filter
            label="Status"
            value={status}
            onChange={setStatus}
            options={QUOTE_STATUSES.map((s) => [s, humanize(s)])}
            empty="Every status"
          />
        </div>
        <PagedTable
          pages={pages}
          caption="Quotes"
          empty={<Empty title="No quotes here">A quote usually starts from the deficiencies of a site.</Empty>}
          columns={[
            { head: 'Number', cell: (q) => <TextLink href={`/app/quotes/${q.id}`}>{q.number}</TextLink> },
            {
              head: 'Site',
              cell: (q) => (
                <>
                  {q.siteName}
                  <span className="text-ink-2 block text-[13px]">{q.customerName}</span>
                </>
              ),
            },
            { head: 'Status', cell: (q) => <QuoteBadge status={q.status} /> },
            { head: 'Expires', cell: (q) => (q.status === 'sent' ? date(q.expiresOn) : ''), wide: true },
            { head: 'Total', align: 'right', cell: (q) => money(q.totalCents) },
          ]}
        />
      </Card>
    </>
  );
}

interface Line {
  key: string;
  deficiencyId: string | null;
  problem: string;
  priceItemId: string | null;
  description: string;
  quantity: string;
  price: string;
}
const blankLine = (): Line => ({
  key: crypto.randomUUID(),
  deficiencyId: null,
  problem: '',
  priceItemId: null,
  description: '',
  quantity: '1',
  price: '',
});
const fill = (line: Line, item: PriceItem | undefined): Line =>
  item
    ? { ...line, priceItemId: item.id, description: item.name, price: (item.unitPriceCents / 100).toFixed(2) }
    : line;
const parseLine = (line: Line) => ({
  deficiencyId: line.deficiencyId,
  priceItemId: line.priceItemId,
  description: line.description,
  quantity: Number(line.quantity),
  unitPriceCents: line.price.trim() === '' ? NaN : Math.round(Number(line.price) * 100),
});

export function NewQuote() {
  const siteId = useSearchParams().get('site');
  return siteId && uuid.safeParse(siteId).success ? <FromSite siteId={siteId} /> : <PickSite />;
}
function PickSite() {
  const router = useRouter();
  const sites = useGet<Page<SiteRow>>('/sites?limit=100');
  return (
    <>
      <PageHeader back={{ href: '/app/quotes', label: 'Quotes' }} title="New quote" />
      <Card className="max-w-lg">
        <Form
          schema={z.object({ siteId: z.uuid('Choose a site') })}
          submit="Continue"
          onSubmit={async ({ siteId }) => router.push(`/app/quotes/new${query({ site: siteId })}`)}
        >
          <Choose
            key={sites.data ? 'ready' : 'loading'}
            label="For which site?"
            name="siteId"
            empty="Choose a site"
            options={(sites.data?.items ?? []).map((s) => [s.id, `${s.name} (${s.customerName})`])}
          />
        </Form>
      </Card>
    </>
  );
}
function FromSite({ siteId }: { siteId: string }) {
  const router = useRouter();
  const suggestion = useGet<QuoteSuggestion>(`/sites/${siteId}/quote-suggestion`);
  const items = useGet<PriceItem[]>('/price-items');
  const create = useSend((body: z.input<typeof quoteInput>) =>
    api<{ id: string }>('/quotes', { method: 'POST', body }),
  );
  return (
    <Loaded
      query={{
        data: suggestion.data && items.data && { ...suggestion.data, items: items.data },
        error: suggestion.error ?? items.error,
        refetch: () => {
          void suggestion.refetch();
          void items.refetch();
        },
      }}
    >
      {(s) => (
        <>
          <PageHeader
            back={{ href: `/app/sites/${siteId}`, label: s.siteName }}
            title={`New quote for ${s.siteName}`}
            sub={s.customerName}
          />
          <Editor
            siteId={siteId}
            items={s.items}
            start={{
              note: '',
              validDays: 30,
              lines: s.deficiencies.map((d) =>
                fill(
                  {
                    ...blankLine(),
                    deficiencyId: d.id,
                    problem: [d.tagCode, DEFICIENCY_LABELS[d.type], d.note].filter(Boolean).join(': '),
                  },
                  s.items.find((item) => item.id === d.suggestedItemId),
                ),
              ),
            }}
            submit="Save draft"
            onSave={async (body) => router.push(`/app/quotes/${(await create.mutateAsync(body)).id}`)}
          />
        </>
      )}
    </Loaded>
  );
}

const detailsForm = z.object({
  note: z.string().max(1000),
  validDays: z.number('Enter a number').int().min(1).max(180),
});
/** Lines are kept in state because they are added and removed. Everything is checked again by the shared schema. */
function Editor({
  siteId,
  items,
  start,
  submit,
  onSave,
  onCancel,
}: {
  siteId: string;
  items: PriceItem[];
  start: { lines: Line[]; note: string; validDays: number };
  submit: string;
  onSave: (body: z.output<typeof quoteInput>) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [lines, setLines] = useState<Line[]>(start.lines.length ? start.lines : [blankLine()]);
  const change = (key: string, next: Partial<Line>) =>
    setLines((all) => all.map((line) => (line.key === key ? { ...line, ...next } : line)));
  const total = quoteTotal(
    lines.map(parseLine).filter((l) => Number.isFinite(l.unitPriceCents) && Number.isFinite(l.quantity)),
  );
  const input = 'border-line-strong bg-paper min-h-10 w-full rounded-md border px-2.5';
  const active = items.filter((item) => item.active);
  return (
    <Card>
      <Form
        schema={detailsForm}
        submit={submit}
        onCancel={onCancel}
        onSubmit={async (details) => {
          const result = quoteInput.safeParse({ siteId, ...details, lines: lines.map(parseLine) });
          if (!result.success) {
            const issue = result.error.issues[0]!;
            const [, index, field] = issue.path;
            throw new Error(
              typeof index === 'number'
                ? `Line ${index + 1}: check the ${{ description: 'description', quantity: 'quantity', unitPriceCents: 'price' }[String(field)] ?? 'values'}`
                : issue.message,
            );
          }
          await onSave(result.data);
        }}
      >
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse">
            <thead>
              <tr className="text-ink-2 text-left text-[13px]">
                <th scope="col" className="pb-1">
                  Work
                </th>
                <th scope="col" className="w-24 pb-1 pl-2">
                  Quantity
                </th>
                <th scope="col" className="w-32 pb-1 pl-2">
                  Price
                </th>
                <th scope="col" className="w-28 pb-1 pl-2 text-right">
                  Amount
                </th>
                <th scope="col" className="w-10">
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line, i) => {
                const amount = lineTotal(parseLine(line));
                return (
                  <tr key={line.key} className="border-line border-t align-top">
                    <td className="py-3">
                      {line.problem && <p className="mb-1.5 font-medium">{line.problem}</p>}
                      <div className="grid gap-2 sm:grid-cols-2">
                        <select
                          aria-label={`Line ${i + 1}, price list`}
                          value={line.priceItemId ?? ''}
                          onChange={(e) =>
                            change(
                              line.key,
                              e.target.value
                                ? fill(
                                    line,
                                    items.find((item) => item.id === e.target.value),
                                  )
                                : { priceItemId: null },
                            )
                          }
                          className={input}
                        >
                          <option value="">Not on the price list</option>
                          {active.map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name}
                            </option>
                          ))}
                        </select>
                        <input
                          aria-label={`Line ${i + 1}, description`}
                          placeholder="Description"
                          value={line.description}
                          onChange={(e) => change(line.key, { description: e.target.value })}
                          className={input}
                        />
                      </div>
                    </td>
                    <td className="py-3 pl-2">
                      <input
                        aria-label={`Line ${i + 1}, quantity`}
                        inputMode="numeric"
                        value={line.quantity}
                        onChange={(e) => change(line.key, { quantity: e.target.value })}
                        className={`${input} ${line.problem ? 'mt-7.5' : ''}`}
                      />
                    </td>
                    <td className="py-3 pl-2">
                      <input
                        aria-label={`Line ${i + 1}, price in dollars`}
                        inputMode="decimal"
                        placeholder="0.00"
                        value={line.price}
                        onChange={(e) => change(line.key, { price: e.target.value })}
                        className={`${input} ${line.problem ? 'mt-7.5' : ''}`}
                      />
                    </td>
                    <td className={`py-5 pl-2 text-right font-semibold ${line.problem ? 'pt-12.5' : ''}`}>
                      {Number.isFinite(amount) ? money(amount) : ''}
                    </td>
                    <td className={`py-3 text-right ${line.problem ? 'pt-10.5' : ''}`}>
                      <button
                        type="button"
                        aria-label={`Remove line ${i + 1}`}
                        onClick={() => setLines(lines.filter((other) => other.key !== line.key))}
                        className="hover:bg-ground rounded-md px-2.5 py-2"
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-ink border-t-2 text-[17px] font-bold">
                <td className="py-3" colSpan={3}>
                  Total
                </td>
                <td className="py-3 text-right">{money(total)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        <div>
          <Button small onClick={() => setLines([...lines, blankLine()])}>
            Add line
          </Button>
        </div>
        <Area label="Note to the customer" name="note" defaultValue={start.note} />
        <Field
          label="Valid for how many days"
          name="validDays"
          as="number"
          defaultValue={start.validDays}
          className="max-w-52"
        />
      </Form>
    </Card>
  );
}

export function QuoteDetail({ id }: { id: string }) {
  const toast = useToast();
  const quote = useGet<Quote>(`/quotes/${id}`);
  const items = useGet<PriceItem[]>('/price-items');
  const [mode, setMode] = useState<'edit' | 'send' | null>(null);
  const update = useSend((body: object) => api(`/quotes/${id}`, { method: 'PUT', body }));
  return (
    <Loaded query={quote}>
      {(q) => (
        <>
          <PageHeader
            back={{ href: '/app/quotes', label: 'Quotes' }}
            title={`Quote ${q.number}`}
            sub={
              <span className="flex flex-wrap items-center gap-3">
                <QuoteBadge status={q.status} /> <TextLink href={`/app/sites/${q.siteId}`}>{q.siteName}</TextLink>
              </span>
            }
            actions={
              mode !== 'edit' && (
                <>
                  <a
                    href={`/api/v1/quotes/${id}/pdf`}
                    target="_blank"
                    rel="noreferrer"
                    className="border-line-strong bg-paper hover:bg-ground inline-flex min-h-10 items-center rounded-md border px-4 text-[14px] font-semibold"
                  >
                    Open PDF
                  </a>
                  {q.status === 'draft' && <Button onClick={() => setMode('edit')}>Edit</Button>}
                  {(q.status === 'draft' || q.status === 'sent') && (
                    <Button look="primary" onClick={() => setMode('send')}>
                      {q.status === 'draft' ? 'Send quote' : 'Send again'}
                    </Button>
                  )}
                </>
              )
            }
          />
          {mode === 'edit' && items.data ? (
            <Editor
              siteId={q.siteId}
              items={items.data}
              start={{
                note: q.note,
                validDays: q.validDays,
                lines: q.lines.map((l) => ({
                  key: l.id,
                  deficiencyId: l.deficiencyId,
                  problem: l.problem,
                  priceItemId: l.priceItemId,
                  description: l.description,
                  quantity: String(l.quantity),
                  price: (l.unitPriceCents / 100).toFixed(2),
                })),
              }}
              submit="Save draft"
              onCancel={() => setMode(null)}
              onSave={async (body) => {
                await update.mutateAsync(body);
                toast('Draft saved');
                setMode(null);
              }}
            />
          ) : (
            <div className="grid gap-5">
              <Card title="Answer">
                {q.status === 'draft' ? (
                  <p className="text-ink-2">Not sent yet.</p>
                ) : (
                  <Facts
                    items={[
                      ['Sent', q.sentAt && dateTime(q.sentAt)],
                      ['To', q.sentTo.join(', ')],
                      ['Expires', q.expiresOn && date(q.expiresOn)],
                      ...(q.decidedAt
                        ? ([
                            ['Answered by', q.decidedBy],
                            ['Answered', dateTime(q.decidedAt)],
                            ['From IP address', q.decisionIp],
                          ] as [string, string | null][])
                        : []),
                      ...(q.declineReason ? ([['Reason', q.declineReason]] as [string, string][]) : []),
                    ]}
                  />
                )}
              </Card>
              <Card title={`Total ${money(q.totalCents, q.currency)}`} flush>
                <Table
                  caption="Quote lines"
                  rows={q.lines}
                  columns={[
                    {
                      head: 'Work',
                      cell: (l) => (
                        <>
                          {l.description}
                          {l.problem && <span className="text-ink-2 block text-[13px]">{l.problem}</span>}
                        </>
                      ),
                    },
                    { head: 'Quantity', align: 'right', cell: (l) => l.quantity },
                    { head: 'Price', align: 'right', cell: (l) => money(l.unitPriceCents, q.currency), wide: true },
                    { head: 'Amount', align: 'right', cell: (l) => money(lineTotal(l), q.currency) },
                    { head: 'Approved', cell: (l) => (l.approved === null ? 'Waiting' : l.approved ? 'Yes' : 'No') },
                  ]}
                />
                {q.note && <p className="border-line border-t px-5 py-4 whitespace-pre-wrap">{q.note}</p>}
              </Card>
            </div>
          )}
          {mode === 'send' && (
            <SendDialog
              title={`Send quote ${q.number}`}
              submit="Send quote"
              path={`/quotes/${id}/send`}
              contacts={q.sentTo.length ? q.sentTo : q.contacts.map((c) => c.email)}
              onDone={() => toast('Quote sent')}
              onClose={() => setMode(null)}
            />
          )}
        </>
      )}
    </Loaded>
  );
}
