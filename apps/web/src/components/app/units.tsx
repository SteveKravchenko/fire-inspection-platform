'use client';
import { useSearchParams } from 'next/navigation';
import { useDeferredValue, useState, type ReactNode } from 'react';
import { z } from 'zod';
import {
  addMonths,
  assignTagInput,
  baselineInput,
  bulkUnitInput,
  checklistLabel,
  DEFICIENCY_LABELS,
  DUE_STATUS_LABELS,
  dueStatus,
  EXTINGUISHER_TYPES,
  isoDate,
  SERVICE_LABELS,
  TYPE_LABELS,
  UNIT_STATUS_LABELS,
  unitFields,
  unitInput,
  type RecordableService,
} from '@fip/core';
import { api, download, query, useGet, usePages, useSend } from '@/lib/api';
import { date, dateTime, humanize, place, plural } from '@/lib/format';
import type { History, Inspection, Unit, UnitRow } from '@/lib/types';
import { Area, Choose, Field, Filter, Form, Row, Search } from '../form';
import { useToast } from '../providers';
import { useMe } from '../shell';
import {
  Badge,
  Button,
  Card,
  cx,
  DeficiencyBadge,
  Dialog,
  DUE_LOOK,
  Empty,
  Facts,
  Loaded,
  PagedTable,
  PageHeader,
  PassBadge,
  Photos,
  SeverityBadge,
  Table,
  TextLink,
  UnitBadge,
} from '../ui';

export const TYPE_CHOICES = EXTINGUISHER_TYPES.map((type) => [type, TYPE_LABELS[type]] as const);
const STATUS_CHOICES = [
  ...Object.entries(DUE_STATUS_LABELS),
  ...Object.entries(UNIT_STATUS_LABELS).filter(([key]) => key !== 'in_service'),
] as [string, string][];

export function Units() {
  return (
    <>
      <PageHeader title="Extinguishers" />
      <UnitTable />
    </>
  );
}

/** The register of one site or of the whole company, with bulk edits and label printing. */
export function UnitTable({ siteId }: { siteId?: string }) {
  const params = useSearchParams();
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState(siteId ? '' : (params.get('status') ?? ''));
  const [type, setType] = useState('');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<'bulk' | 'labels' | null>(null);
  const q = useDeferredValue(search.trim());
  const pages = usePages<UnitRow>(`/units${query({ siteId, q, status, type })}`);
  const visible = pages.items ?? [];
  const all = visible.length > 0 && visible.every((u) => chosen.has(u.id));
  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(chosen);
    for (const id of ids)
      if (on) next.add(id);
      else next.delete(id);
    setChosen(next);
  };
  return (
    <Card
      flush
      title={siteId ? 'Extinguishers' : undefined}
      actions={
        siteId && (
          <Button small onClick={() => setOpen('labels')}>
            Print labels
          </Button>
        )
      }
    >
      <div className="flex flex-wrap gap-2 px-5 pt-4 pb-3">
        <Search label="Tag, serial or place" value={search} onChange={setSearch} />
        <Filter label="Status" value={status} onChange={setStatus} options={STATUS_CHOICES} empty="Every status" />
        <Filter label="Type" value={type} onChange={setType} options={TYPE_CHOICES} empty="Every type" />
        {!siteId && (
          <Button onClick={() => setOpen('labels')} className="ml-auto">
            Print labels
          </Button>
        )}
      </div>
      {chosen.size > 0 && (
        <div className="bg-tag-wash flex flex-wrap items-center gap-3 px-5 py-2.5">
          <b>{chosen.size} selected</b>
          <Button small onClick={() => setOpen('bulk')}>
            Change type or place
          </Button>
          <Button small onClick={() => setOpen('labels')}>
            Print labels
          </Button>
          <Button small look="quiet" onClick={() => setChosen(new Set())}>
            Clear
          </Button>
        </div>
      )}
      <PagedTable
        pages={pages}
        caption="Extinguishers"
        empty={
          q || status || type ? (
            <Empty title="Nothing matches these filters" />
          ) : (
            <Empty title="No extinguishers yet">
              Add them here, import a spreadsheet, or let the technician add them on the first visit.
            </Empty>
          )
        }
        columns={[
          {
            head: (
              <input
                type="checkbox"
                className="accent-ink size-4"
                aria-label="Select all shown"
                checked={all}
                onChange={(e) =>
                  toggle(
                    visible.map((u) => u.id),
                    e.target.checked,
                  )
                }
              />
            ),
            cell: (u) => (
              <input
                type="checkbox"
                className="accent-ink size-4"
                aria-label={`Select ${u.tagCode ?? u.serial}`}
                checked={chosen.has(u.id)}
                onChange={(e) => toggle([u.id], e.target.checked)}
              />
            ),
          },
          {
            head: 'Tag',
            cell: (u) => (
              <TextLink href={`/app/units/${u.id}`} className="code">
                {u.tagCode ?? 'No tag'}
              </TextLink>
            ),
          },
          {
            head: 'Type',
            cell: (u) => (
              <>
                {TYPE_LABELS[u.type]}
                {u.size && <span className="text-ink-2">, {u.size}</span>}
              </>
            ),
          },
          {
            head: 'Place',
            cell: (u) => (
              <>
                {!siteId && <span className="block font-medium">{u.siteName}</span>}
                {place(u)}
              </>
            ),
            wide: true,
          },
          {
            head: 'Status',
            cell: (u) => (
              <span className="grid justify-items-start gap-1">
                <UnitBadge status={u.status} due={u.due} />
                {u.openDeficiencies > 0 && (
                  <span className="text-overdue-ink text-[13px]">
                    {plural(u.openDeficiencies, 'deficiency', 'deficiencies')}
                  </span>
                )}
              </span>
            ),
          },
          { head: 'Next due', cell: (u) => (u.status === 'in_service' ? date(u.nextDueOn) : ''), align: 'right' },
        ]}
      />
      {open === 'bulk' && (
        <BulkDialog
          unitIds={[...chosen]}
          onClose={() => setOpen(null)}
          onDone={(changed) => {
            toast(`${plural(changed, 'extinguisher')} changed`);
            setChosen(new Set());
            setOpen(null);
          }}
        />
      )}
      {open === 'labels' && <LabelDialog unitIds={[...chosen]} onClose={() => setOpen(null)} />}
    </Card>
  );
}

const bulkForm = z.object({
  type: z.enum(EXTINGUISHER_TYPES).nullable(),
  building: z.string(),
  floor: z.string(),
  room: z.string(),
});
function BulkDialog({
  unitIds,
  onClose,
  onDone,
}: {
  unitIds: string[];
  onClose: () => void;
  onDone: (changed: number) => void;
}) {
  const save = useSend((body: z.infer<typeof bulkUnitInput>) =>
    api<{ changed: number }>('/units/bulk', { method: 'POST', body }),
  );
  return (
    <Dialog title={`Change ${plural(unitIds.length, 'extinguisher')}`} onClose={onClose}>
      <p className="text-ink-2 mb-4">Fields you leave empty stay as they are.</p>
      <Form
        schema={bulkForm}
        submit="Change all"
        onCancel={onClose}
        onSubmit={async (values) => {
          const changes = Object.fromEntries(Object.entries(values).filter(([, value]) => value));
          if (Object.keys(changes).length === 0) throw new Error('Fill in at least one field');
          onDone((await save.mutateAsync(bulkUnitInput.parse({ unitIds, changes }))).changed);
        }}
      >
        <Choose label="Type" name="type" options={TYPE_CHOICES} empty="Keep" />
        <Field label="Building" name="building" />
        <Row>
          <Field label="Floor" name="floor" />
          <Field label="Room" name="room" />
        </Row>
      </Form>
    </Dialog>
  );
}

const labelForm = z.object({
  format: z.enum(['avery5160', 'avery5163']),
  blanks: z
    .number()
    .int()
    .min(0, 'Use 0 or more')
    .max(300, 'At most 300')
    .nullable()
    .transform((n) => n ?? 0),
});
function LabelDialog({ unitIds, onClose }: { unitIds: string[]; onClose: () => void }) {
  return (
    <Dialog title="Print QR labels" onClose={onClose}>
      <p className="text-ink-2 mb-4">
        {unitIds.length
          ? `Labels for the ${plural(unitIds.length, 'extinguisher')} you selected. Units without a tag get a new code.`
          : 'Nothing is selected, so this prints new codes. Stick them on at the next visit, and scan one to connect it to its extinguisher.'}
      </p>
      <Form
        schema={labelForm}
        submit="Create PDF"
        onCancel={onClose}
        onSubmit={async (body) => {
          await download('/tags/labels', 'tag-labels.pdf', { method: 'POST', body: { ...body, unitIds } });
          onClose();
        }}
      >
        <Choose
          label="Label sheet"
          name="format"
          options={[
            ['avery5160', 'Avery 5160: 30 small labels, 2⅝ × 1 in'],
            ['avery5163', 'Avery 5163: 10 large labels, 4 × 2 in'],
          ]}
        />
        <Field
          label={unitIds.length ? 'Extra new codes' : 'Number of new codes'}
          name="blanks"
          as="number"
          defaultValue={unitIds.length ? 0 : 30}
        />
      </Form>
    </Dialog>
  );
}

const newUnitForm = unitInput.extend({ lastMonthly: isoDate.nullable(), lastAnnual: isoDate.nullable() });
export function UnitDialog({ siteId, unit, onClose }: { siteId: string; unit?: Unit; onClose: () => void }) {
  const toast = useToast();
  const save = useSend((body: object) =>
    api(unit ? `/units/${unit.id}` : '/units', { method: unit ? 'PATCH' : 'POST', body }),
  );
  const fields: ReactNode = (
    <>
      <Choose label="Type" name="type" options={TYPE_CHOICES} defaultValue={unit?.type} />
      <Row>
        <Field label="Size" name="size" placeholder="10 lb" defaultValue={unit?.size} />
        <Field label="Rating" name="rating" placeholder="4-A:80-B:C" defaultValue={unit?.rating} />
        <Field label="Manufacturer" name="manufacturer" defaultValue={unit?.manufacturer} />
        <Field label="Serial number" name="serial" defaultValue={unit?.serial} />
        <Field
          label="Manufactured on"
          name="manufacturedOn"
          type="date"
          as="nullable"
          defaultValue={unit?.manufacturedOn ?? ''}
          hint="Decides the six-year and hydrostatic dates"
        />
        <Field
          label="In service since"
          name="inServiceOn"
          type="date"
          as="nullable"
          defaultValue={unit?.inServiceOn ?? ''}
        />
        <Field label="Building" name="building" defaultValue={unit?.building} />
        <Field label="Floor" name="floor" defaultValue={unit?.floor} />
        <Field label="Room" name="room" defaultValue={unit?.room} />
        <Field label="Spot" name="spot" placeholder="By the exit" defaultValue={unit?.spot} />
      </Row>
    </>
  );
  if (unit)
    return (
      <Dialog title="Edit extinguisher" onClose={onClose} wide>
        <Form
          schema={unitFields}
          submit="Save"
          onCancel={onClose}
          onSubmit={async (body) => {
            await save.mutateAsync(body);
            onClose();
          }}
        >
          {fields}
        </Form>
      </Dialog>
    );
  return (
    <Dialog title="Add extinguisher" onClose={onClose} wide>
      <Form
        schema={newUnitForm}
        extra={{ siteId }}
        submit="Add extinguisher"
        onCancel={onClose}
        onSubmit={async ({ lastMonthly, lastAnnual, ...body }) => {
          const baseline = baselineInput.parse(
            Object.fromEntries(
              Object.entries({ monthly: lastMonthly, annual: lastAnnual }).filter(([, value]) => value),
            ),
          );
          await save.mutateAsync({ ...body, baseline });
          toast('Extinguisher added');
          onClose();
        }}
      >
        <Field
          label="Tag code"
          name="tagCode"
          as="nullable"
          hint="Type or scan the code on the tag. Leave it empty to add a tag later."
          autoFocus
        />
        {fields}
        <Row>
          <Field
            label="Last monthly inspection"
            name="lastMonthly"
            type="date"
            as="nullable"
            hint="From your old records"
          />
          <Field label="Last annual maintenance" name="lastAnnual" type="date" as="nullable" />
        </Row>
      </Form>
    </Dialog>
  );
}

const statusForm = z.object({ status: z.enum(['out_of_service', 'in_service', 'removed', 'found']), note: z.string() });
export function UnitDetail({ id }: { id: string }) {
  const unit = useGet<Unit>(`/units/${id}`);
  const history = useGet<History>(`/units/${id}/history`);
  const me = useMe();
  const toast = useToast();
  const [open, setOpen] = useState<'edit' | 'tag' | 'status' | null>(null);
  const close = () => setOpen(null);
  const setTag = useSend((body: object) => api(`/units/${id}/tag`, { method: 'PUT', body }));
  const setStatus = useSend((body: object) => api(`/units/${id}/status`, { method: 'POST', body }));
  return (
    <Loaded query={unit}>
      {(u) => (
        <>
          <PageHeader
            back={{ href: `/app/sites/${u.siteId}`, label: u.siteName }}
            title={<span className="code text-[28px]">{u.tagCode ?? 'No tag'}</span>}
            sub={
              <span className="flex flex-wrap items-center gap-3">
                <UnitBadge status={u.status} due={u.due} /> {TYPE_LABELS[u.type]}, {place(u)}
              </span>
            }
            actions={
              u.status !== 'removed' && (
                <>
                  <Button onClick={() => setOpen('status')}>Change status</Button>
                  <Button onClick={() => setOpen('tag')}>{u.tagCode ? 'Replace tag' : 'Assign tag'}</Button>
                  <Button look="primary" onClick={() => setOpen('edit')}>
                    Edit
                  </Button>
                </>
              )
            }
          />
          <div className="grid items-start gap-5 lg:grid-cols-[1fr_1.3fr]">
            <Card title="Details">
              <Facts
                items={[
                  ['Size', u.size],
                  ['Rating', u.rating],
                  ['Manufacturer', u.manufacturer],
                  ['Serial number', u.serial],
                  ['Manufactured', u.manufacturedOn && date(u.manufacturedOn)],
                  ['In service since', u.inServiceOn && date(u.inServiceOn)],
                ]}
              />
              <Photos urls={u.photos} />
            </Card>
            <Card title="What is due" flush>
              {u.services.length === 0 ? (
                <Empty
                  title={
                    u.status === 'in_service' ? 'No rules for this type' : 'Nothing is due while it is out of service'
                  }
                />
              ) : (
                <Table
                  caption="Services and due dates"
                  rows={u.services.map((s) => ({ ...s, id: s.service }))}
                  columns={[
                    { head: 'Service', cell: (s) => SERVICE_LABELS[s.service] },
                    { head: 'Last done', cell: (s) => (s.lastDoneOn ? date(s.lastDoneOn) : 'No record') },
                    { head: 'Due', cell: (s) => date(s.dueOn) },
                    {
                      head: 'Status',
                      cell: (s) => {
                        const state = dueStatus(s, u.today);
                        return (
                          <Badge tone={DUE_LOOK[state].tone} icon={DUE_LOOK[state].icon}>
                            {DUE_STATUS_LABELS[state]}
                          </Badge>
                        );
                      },
                    },
                  ]}
                />
              )}
            </Card>
          </div>
          <Loaded query={history}>
            {(h) => (
              <>
                <MonthTag inspections={h.inspections} today={u.today} timeZone={me.company.timezone} />
                <HistoryCards history={h} />
              </>
            )}
          </Loaded>
          {open === 'edit' && <UnitDialog siteId={u.siteId} unit={u} onClose={close} />}
          {open === 'tag' && (
            <Dialog title={u.tagCode ? 'Replace tag' : 'Assign tag'} onClose={close}>
              <Form
                schema={assignTagInput}
                submit="Assign tag"
                onCancel={close}
                onSubmit={async (body) => {
                  await setTag.mutateAsync(body);
                  toast('Tag assigned');
                  close();
                }}
              >
                <Field
                  label="New tag code"
                  name="tagCode"
                  autoFocus
                  hint={
                    u.tagCode
                      ? `${u.tagCode} is retired and can never be used again.`
                      : 'Type or scan the code on the tag.'
                  }
                />
              </Form>
            </Dialog>
          )}
          {open === 'status' && (
            <Dialog title="Change status" onClose={close}>
              <Form
                schema={statusForm}
                submit="Record change"
                onCancel={close}
                onSubmit={async (body) => {
                  await setStatus.mutateAsync(body);
                  toast('Status recorded');
                  close();
                }}
              >
                <Choose
                  label="What happened?"
                  name="status"
                  options={[
                    ...(u.status === 'missing' ? ([['found', 'It was found again']] as const) : []),
                    ...(u.status === 'out_of_service' ? ([['in_service', 'It is back in service']] as const) : []),
                    ...(u.status === 'in_service'
                      ? ([['out_of_service', 'It was taken out for service']] as const)
                      : []),
                    ['removed', 'It was removed for good'],
                  ]}
                  hint="A unit that is removed for good keeps its history but cannot come back."
                />
                <Area label="Note" name="note" />
              </Form>
            </Dialog>
          )}
        </>
      )}
    </Loaded>
  );
}

/** The last twelve months the way a paper tag shows them: a hole for every month that was inspected. */
function MonthTag({ inspections, today, timeZone }: { inspections: Inspection[]; today: string; timeZone: string }) {
  const corrected = new Set(inspections.map((i) => i.correctsId));
  const monthOf = (at: string) =>
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' }).format(new Date(at)).slice(0, 7);
  const months = Array.from({ length: 12 }, (_, i) => addMonths(`${today.slice(0, 7)}-01`, i - 11)).map((first) => {
    const found = inspections.filter(
      (i) =>
        !corrected.has(i.id) &&
        ['monthly', 'annual'].includes(i.service) &&
        monthOf(i.performedAt) === first.slice(0, 7),
    );
    const name = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' }).format(
      new Date(`${first}T00:00:00Z`),
    );
    // The newest record of the month counts, as in the due dates.
    return { key: first, name, state: found.length === 0 ? 'none' : found[0]!.passed ? 'passed' : 'failed' } as const;
  });
  return (
    <section aria-label="Inspections in the last 12 months" className="bg-tag month-tag my-5 px-5 py-4 pl-14">
      <h2>Last 12 months</h2>
      <ol className="mt-2 grid grid-cols-6 gap-x-2 gap-y-3 sm:grid-cols-12">
        {months.map(({ key, name, state }) => (
          <li key={key} className="grid justify-items-center gap-1 text-[13px] font-semibold">
            <span
              className={cx(
                'grid size-8 place-items-center rounded-full',
                state === 'none' ? 'border-ink/60 border border-dashed' : 'border-ink bg-ground border-2',
                state === 'failed' && 'text-overdue-ink',
              )}
              aria-hidden
            >
              {state === 'failed' && '✕'}
            </span>
            <span>
              {name}
              <span className="sr-only">
                : {{ none: 'no inspection recorded', passed: 'inspected, passed', failed: 'inspected, failed' }[state]}
              </span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function HistoryCards({ history: h }: { history: History }) {
  const corrections = new Map(h.inspections.filter((i) => i.correctsId).map((i) => [i.correctsId, i]));
  return (
    <div className="grid gap-5">
      <Card title="Inspections" flush>
        {h.inspections.length === 0 ? (
          <Empty title="Not inspected yet" />
        ) : (
          <Table
            caption="Inspections"
            rows={h.inspections}
            columns={[
              {
                head: 'When',
                cell: (i) =>
                  i.visitId ? (
                    <TextLink href={`/app/visits/${i.visitId}`}>{dateTime(i.performedAt)}</TextLink>
                  ) : (
                    dateTime(i.performedAt)
                  ),
              },
              { head: 'Service', cell: (i) => SERVICE_LABELS[i.service] },
              { head: 'Result', cell: (i) => <InspectionResult inspection={i} replaced={corrections.has(i.id)} /> },
              { head: 'Technician', cell: (i) => i.technicianName, wide: true },
            ]}
          />
        )}
      </Card>
      {h.deficiencies.length > 0 && (
        <Card title="Deficiencies" flush>
          <Table
            caption="Deficiencies"
            rows={h.deficiencies}
            columns={[
              { head: 'Recorded', cell: (d) => dateTime(d.recordedAt) },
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
      <Card title="Everything that happened" flush>
        <Table
          caption="History"
          rows={h.events}
          columns={[
            { head: 'When', cell: (e) => dateTime(e.occurredAt) },
            {
              head: 'What',
              cell: (e) => (
                <>
                  {humanize(e.kind)}
                  {e.summary && <span className="text-ink-2 block">{e.summary}</span>}
                </>
              ),
            },
            { head: 'Who', cell: (e) => e.actorName },
          ]}
        />
      </Card>
      {h.edits.length > 0 && (
        <Card title="Changed fields" flush>
          <Table
            caption="Changed fields"
            rows={h.edits}
            columns={[
              { head: 'When', cell: (e) => dateTime(e.changedAt) },
              { head: 'Field', cell: (e) => humanize(e.field.replaceAll(/([A-Z])/g, ' $1').toLowerCase()) },
              { head: 'From', cell: (e) => e.oldValue || 'Empty' },
              {
                head: 'To',
                cell: (e) => (
                  <>
                    {e.newValue || 'Empty'}
                    {!e.applied && <span className="text-ink-2 block">Not used, because a later edit won</span>}
                  </>
                ),
              },
              { head: 'Who', cell: (e) => e.changedBy, wide: true },
            ]}
          />
        </Card>
      )}
    </div>
  );
}

export function InspectionResult({
  inspection: i,
  replaced,
}: {
  inspection: {
    passed: boolean;
    items: Inspection['items'];
    note: string;
    service: RecordableService;
    correctsId: string | null;
    correctionReason: string | null;
  };
  replaced: boolean;
}) {
  const failed = i.items.filter((item) => !item.passed);
  return (
    <div className={cx(replaced && 'text-ink-3 line-through decoration-1')}>
      <PassBadge passed={i.passed} />
      {failed.length > 0 && (
        <ul className="mt-1 text-[13px]">
          {failed.map((item) => (
            <li key={item.key}>
              Not met: {checklistLabel(i.service, item.key).toLowerCase()}
              {item.note && ` (${item.note})`}
            </li>
          ))}
        </ul>
      )}
      {i.note && <p className="text-ink-2 mt-1 text-[13px]">{i.note}</p>}
      {i.correctsId && <p className="mt-1 text-[13px]">Corrected record. Reason: {i.correctionReason}</p>}
    </div>
  );
}
