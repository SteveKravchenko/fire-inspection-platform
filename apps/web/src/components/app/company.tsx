'use client';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { z } from 'zod';
import {
  can,
  canManageRole,
  companyInput,
  EXTINGUISHER_TYPES,
  inviteInput,
  isoDate,
  PLAN_LIMITS,
  PLANS,
  PRICE_KINDS,
  priceItemInput,
  ROLES,
  rulesSchema,
  ruleSetInput,
  SERVICE_LABELS,
  TYPE_LABELS,
  userUpdateInput,
  type Plan,
  type Role,
  type Rule,
  type Rules,
} from '@fip/core';
import { api, download, uploadImage, useGet, usePages, useSend } from '@/lib/api';
import { date, dateTime, humanize, money, plural } from '@/lib/format';
import type { Company, PriceItem, RuleSet, User } from '@/lib/types';
import { Area, Check, Choose, Field, Form, Row } from '../form';
import { useToast } from '../providers';
import { useMe } from '../shell';
import {
  Badge,
  Button,
  Card,
  cx,
  Dialog,
  Empty,
  LinkButton,
  Loaded,
  PagedTable,
  PageHeader,
  Problem,
  Table,
  TextLink,
} from '../ui';

/* Compliance */

interface ComplianceRow {
  id: string;
  name: string;
  sites: number;
  inService: number;
  current: number;
  due: number;
  overdue: number;
  needsInfo: number;
  missing: number;
  openDeficiencies: number;
}
export function Compliance() {
  const [failure, setFailure] = useState<unknown>(null);
  const summary = useGet<{ items: ComplianceRow[] }>('/compliance-summary');
  const save = (path: string, name: string) => () => {
    setFailure(null);
    download(path, name).catch(setFailure);
  };
  return (
    <>
      <PageHeader
        title="Compliance"
        sub="For audits and yearly reviews. The files open in Excel."
        actions={
          <>
            <Button onClick={save('/exports/compliance.csv', 'compliance-summary.csv')}>Export summary</Button>
            <Button onClick={save('/exports/inspections.csv', 'inspections.csv')}>Export all inspections</Button>
          </>
        }
      />
      {failure !== null && (
        <div className="mb-4">
          <Problem error={failure} />
        </div>
      )}
      <Card flush>
        <Loaded query={summary}>
          {({ items }) =>
            items.length === 0 ? (
              <Empty title="No customers yet" />
            ) : (
              <Table
                caption="Compliance by customer"
                rows={items}
                columns={[
                  { head: 'Customer', cell: (r) => <TextLink href={`/app/customers/${r.id}`}>{r.name}</TextLink> },
                  { head: 'In service', align: 'right', cell: (r) => r.inService },
                  {
                    head: 'Current',
                    align: 'right',
                    cell: (r) => (r.inService ? `${Math.floor((r.current / r.inService) * 100)}%` : ''),
                  },
                  { head: 'Due', align: 'right', cell: (r) => r.due, wide: true },
                  {
                    head: 'Overdue',
                    align: 'right',
                    cell: (r) => <span className={cx(r.overdue > 0 && 'text-overdue-ink font-bold')}>{r.overdue}</span>,
                  },
                  { head: 'Needs dates', align: 'right', cell: (r) => r.needsInfo, wide: true },
                  { head: 'Missing', align: 'right', cell: (r) => r.missing, wide: true },
                  { head: 'Deficiencies', align: 'right', cell: (r) => r.openDeficiencies },
                ]}
              />
            )
          }
        </Loaded>
      </Card>
    </>
  );
}

/* Team */

const ROLE_LABELS: Record<Role, string> = { owner: 'Owner', office: 'Office', technician: 'Technician' };
export function Team() {
  const me = useMe();
  const toast = useToast();
  const users = useGet<User[]>('/users');
  const [editing, setEditing] = useState<User | 'new' | null>(null);
  const resend = useSend(
    (id: string) => api(`/users/${id}/resend-invite`, { method: 'POST' }),
    () => toast('Invitation sent again'),
  );
  const soon = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  const technicians = users.data?.filter((u) => u.active && u.role === 'technician').length ?? 0;
  const office = users.data?.filter((u) => u.active && u.role !== 'technician').length ?? 0;
  return (
    <>
      <PageHeader
        title="Team"
        sub={
          users.data &&
          `${technicians} of ${plural(me.plan.technicians, 'technician')} and ${office} of ${plural(me.plan.officeUsers, 'office user')} in the ${me.plan.name} plan`
        }
        actions={
          <Button look="primary" onClick={() => setEditing('new')}>
            Invite someone
          </Button>
        }
      />
      {resend.error && (
        <div className="mb-4">
          <Problem error={resend.error} />
        </div>
      )}
      <Card flush>
        <Loaded query={users}>
          {(rows) => (
            <Table
              caption="Team"
              rows={rows}
              columns={[
                {
                  head: 'Name',
                  cell: (u) => (
                    <>
                      <b className="font-semibold">{u.name}</b>
                      <span className="text-ink-2 block break-all">{u.email}</span>
                    </>
                  ),
                },
                { head: 'Role', cell: (u) => ROLE_LABELS[u.role] },
                {
                  head: 'License',
                  cell: (u) =>
                    u.licenseNumber ? (
                      <>
                        {u.licenseNumber}
                        {u.licenseExpiresOn && (
                          <span
                            className={cx(
                              'block text-[13px]',
                              u.licenseExpiresOn <= soon ? 'text-overdue-ink font-semibold' : 'text-ink-2',
                            )}
                          >
                            Expires {date(u.licenseExpiresOn)}
                          </span>
                        )}
                      </>
                    ) : (
                      ''
                    ),
                  wide: true,
                },
                {
                  head: 'Status',
                  cell: (u) =>
                    !u.active ? (
                      <Badge tone="plain">Turned off</Badge>
                    ) : u.pending ? (
                      <Badge tone="due">Invited</Badge>
                    ) : (
                      <Badge tone="ok">Active</Badge>
                    ),
                },
                { head: 'Last seen', cell: (u) => dateTime(u.lastSeenAt), wide: true },
                {
                  head: <span className="sr-only">Actions</span>,
                  align: 'right',
                  cell: (u) =>
                    canManageRole(me.role, u.role) && (
                      <span className="flex justify-end gap-1">
                        {u.pending && u.active && (
                          <Button
                            small
                            busy={resend.isPending && resend.variables === u.id}
                            onClick={() => resend.mutate(u.id)}
                          >
                            Send again
                          </Button>
                        )}
                        <Button small look="quiet" onClick={() => setEditing(u)}>
                          Edit
                        </Button>
                      </span>
                    ),
                },
              ]}
            />
          )}
        </Loaded>
      </Card>
      {editing && <UserDialog user={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

const inviteForm = inviteInput.extend({ licenseNumber: z.string(), licenseExpiresOn: isoDate.nullable() });
function UserDialog({ user, onClose }: { user: User | null; onClose: () => void }) {
  const me = useMe();
  const toast = useToast();
  const save = useSend((body: object) =>
    api(user ? `/users/${user.id}` : '/users', { method: user ? 'PATCH' : 'POST', body }),
  );
  const signOut = useSend(
    () => api(`/users/${user!.id}/sign-out`, { method: 'POST' }),
    () => {
      toast(`${user!.name} was signed out on every device`);
      onClose();
    },
  );
  const roles = ROLES.filter((role) => canManageRole(me.role, role)).map((role) => [role, ROLE_LABELS[role]] as const);
  const license = (
    <Row>
      <Field label="License number" name="licenseNumber" defaultValue={user?.licenseNumber} hint="Printed on reports" />
      <Field
        label="License expires on"
        name="licenseExpiresOn"
        type="date"
        as="nullable"
        defaultValue={user?.licenseExpiresOn ?? ''}
        hint="You get a reminder 30 days before"
      />
    </Row>
  );
  if (!user)
    return (
      <Dialog title="Invite someone" onClose={onClose}>
        <Form
          schema={inviteForm}
          submit="Send invitation"
          onCancel={onClose}
          onSubmit={async (body) => {
            await save.mutateAsync(body);
            toast('Invitation sent');
            onClose();
          }}
        >
          <Field label="Name" name="name" autoFocus />
          <Field label="Email" name="email" type="email" />
          <Choose
            label="Role"
            name="role"
            options={roles}
            defaultValue="technician"
            hint="Technicians use the phone app and see only their own visits. Office users see everything."
          />
          {license}
        </Form>
      </Dialog>
    );
  return (
    <Dialog title={user.name} onClose={onClose}>
      <Form
        schema={userUpdateInput}
        submit="Save"
        onCancel={onClose}
        onSubmit={async (body) => {
          await save.mutateAsync(body);
          toast('Saved');
          onClose();
        }}
      >
        <Field label="Name" name="name" defaultValue={user.name} />
        <Choose label="Role" name="role" options={roles} defaultValue={user.role} />
        {license}
        <Check
          name="active"
          label="Can sign in"
          defaultChecked={user.active}
          hint="Turning this off signs the person out everywhere and frees the seat. Their records stay."
        />
      </Form>
      <div className="border-line mt-5 border-t pt-4">
        <Button small busy={signOut.isPending} onClick={() => signOut.mutate()}>
          Sign out on every device
        </Button>
        <p className="text-ink-2 mt-1 text-[13px]">
          For a lost phone. The app also deletes the records stored on it as soon as it is online.
        </p>
      </div>
    </Dialog>
  );
}

/* Settings */

const TABS = [
  ['company', 'Company'],
  ['rules', 'Inspection rules'],
  ['prices', 'Price list'],
  ['billing', 'Plan and billing'],
  ['audit', 'Audit log'],
] as const;
export function Settings({ tab }: { tab: string }) {
  const me = useMe();
  const tabs = TABS.filter(([key]) => key !== 'billing' || can(me.role, 'manage_billing'));
  return (
    <>
      <PageHeader title="Settings" />
      <nav aria-label="Settings" className="border-line mb-5 flex gap-1 overflow-x-auto border-b">
        {tabs.map(([key, label]) => (
          <LinkButton
            key={key}
            href={`/app/settings/${key}`}
            look="quiet"
            aria-current={tab === key ? 'page' : undefined}
            className={cx(
              'rounded-none border-0 border-b-3 text-[15px]',
              tab === key ? 'border-b-ink text-ink' : 'border-b-transparent',
            )}
          >
            {label}
          </LinkButton>
        ))}
      </nav>
      {tab === 'company' && <CompanyTab />}
      {tab === 'rules' && <RulesTab />}
      {tab === 'prices' && <PricesTab />}
      {tab === 'billing' && <BillingTab />}
      {tab === 'audit' && <AuditTab />}
    </>
  );
}

function CompanyTab() {
  const me = useMe();
  const toast = useToast();
  const company = useGet<Company>('/company');
  const rules = useGet<RuleSet[]>('/rule-sets');
  const save = useSend(
    (body: object) => api('/company', { method: 'PATCH', body }),
    () => toast('Saved'),
  );
  const logo = useSend(
    async (file: File | null) =>
      api('/company/logo', { method: 'PUT', body: { fileId: file && (await uploadImage('logo', file)) } }),
    () => toast('Logo changed'),
  );
  return (
    <Loaded
      query={{
        data: company.data && rules.data && { c: company.data, sets: rules.data },
        error: company.error ?? rules.error,
        refetch: () => {
          void company.refetch();
          void rules.refetch();
        },
      }}
    >
      {({ c, sets }) => (
        <div className="grid items-start gap-5 lg:grid-cols-[1.6fr_1fr]">
          <Card title="Details on reports and quotes">
            <Form schema={companyInput} submit="Save" onSubmit={(body) => save.mutateAsync(body)}>
              <Field label="Company name" name="name" defaultValue={c.name} />
              <Area label="Address" name="address" rows={2} defaultValue={c.address} />
              <Row>
                <Field label="Phone" name="phone" type="tel" defaultValue={c.phone} />
                <Field
                  label="Email"
                  name="email"
                  type="email"
                  defaultValue={c.email}
                  hint="Customers’ replies go here"
                />
              </Row>
              <Field label="Company license numbers" name="licenseNumbers" defaultValue={c.licenseNumbers} />
              <Row>
                <Choose
                  label="Time zone"
                  name="timezone"
                  options={Intl.supportedValuesOf('timeZone').map((zone) => [zone, zone.replaceAll('_', ' ')])}
                  defaultValue={c.timezone}
                  hint="Decides when a day starts for due dates"
                />
                <Choose
                  label="Default inspection rules"
                  name="defaultRuleSetId"
                  options={sets.map((s) => [s.id, `${s.name} (${s.codeEdition})`])}
                  defaultValue={c.defaultRuleSetId ?? sets[0]?.id}
                />
              </Row>
              <Field label="Color on reports" name="brandColor" type="color" defaultValue={c.brandColor} />
              <Check
                name="visitReminders"
                label="Email customers the day before a visit"
                defaultChecked={c.visitReminders}
              />
            </Form>
          </Card>
          <Card title="Logo">
            {c.logoUrl ? (
              <img src={c.logoUrl} alt="Your logo" className="border-line max-h-28 max-w-full rounded-sm border p-2" />
            ) : (
              <p className="text-ink-2">No logo yet. Reports show your company name instead.</p>
            )}
            {me.plan.customBranding ? (
              <>
                <div className="mt-4 flex gap-2">
                  <label className="border-line-strong hover:bg-ground focus-within:outline-ink inline-flex min-h-10 cursor-pointer items-center rounded-md border px-4 text-[14px] font-semibold focus-within:outline-2 focus-within:outline-offset-2">
                    {logo.isPending ? 'Uploading…' : c.logoUrl ? 'Replace logo' : 'Upload logo'}
                    <input
                      type="file"
                      accept="image/png,image/jpeg"
                      className="sr-only"
                      disabled={logo.isPending}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) logo.mutate(file);
                        event.target.value = '';
                      }}
                    />
                  </label>
                  {c.logoUrl && (
                    <Button look="quiet" onClick={() => logo.mutate(null)}>
                      Remove
                    </Button>
                  )}
                </div>
                <p className="text-ink-2 mt-2 text-[13px]">PNG or JPEG, up to 8 MB</p>
              </>
            ) : (
              <p className="mt-3">Your own logo and color come with the Team plan.</p>
            )}
            {logo.error && (
              <div className="mt-3">
                <Problem error={logo.error} />
              </div>
            )}
          </Card>
        </div>
      )}
    </Loaded>
  );
}

const interval = ({ every }: Rule) =>
  every.unit === 'day'
    ? plural(every.count, 'day')
    : every.count % 12 === 0
      ? plural(every.count / 12, 'year')
      : plural(every.count, 'month');
function RulesTab() {
  const toast = useToast();
  const sets = useGet<RuleSet[]>('/rule-sets');
  const [editing, setEditing] = useState<{ set: RuleSet; copy: boolean } | null>(null);
  if (editing)
    return (
      <RuleEditor
        {...editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          toast('Rules saved. Due dates were calculated again.');
          setEditing(null);
        }}
      />
    );
  return (
    <Loaded query={sets}>
      {(list) => (
        <div className="grid gap-5">
          <p className="text-ink-2 max-w-[75ch]">
            The rules decide when each extinguisher is due. The default follows NFPA 10. Your local fire authority may
            use another edition or stricter intervals, so check them before you rely on the dates.
          </p>
          {list.map((set) => (
            <Card
              key={set.id}
              title={set.name}
              flush
              actions={
                <span className="flex gap-2">
                  <Button small onClick={() => setEditing({ set, copy: true })}>
                    Copy
                  </Button>
                  <Button small onClick={() => setEditing({ set, copy: false })}>
                    Edit
                  </Button>
                </span>
              }
            >
              <p className="text-ink-2 px-5 pb-3">
                {set.source}, edition {set.codeEdition}. Version {set.version}.
              </p>
              <Table
                caption={`Rules of ${set.name}`}
                rows={EXTINGUISHER_TYPES.map((type) => ({ id: type, rules: set.rules[type] ?? [] }))}
                columns={[
                  { head: 'Extinguisher type', cell: (r) => TYPE_LABELS[r.id] },
                  {
                    head: 'Services',
                    cell: (r) =>
                      r.rules.length ? (
                        r.rules.map((rule) => (
                          <span key={rule.service} className="mr-4 inline-block">
                            {SERVICE_LABELS[rule.service]}: <b>{interval(rule)}</b>
                          </span>
                        ))
                      ) : (
                        <span className="text-overdue-ink">No rules, so nothing is ever due</span>
                      ),
                  },
                ]}
              />
            </Card>
          ))}
        </div>
      )}
    </Loaded>
  );
}
const rulesForm = ruleSetInput.omit({ rules: true });
function RuleEditor({
  set,
  copy,
  onClose,
  onSaved,
}: {
  set: RuleSet;
  copy: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [rules, setRules] = useState<Rules>(set.rules);
  const save = useSend((body: object) =>
    api(copy ? '/rule-sets' : `/rule-sets/${set.id}`, { method: copy ? 'POST' : 'PUT', body }),
  );
  const change = (type: (typeof EXTINGUISHER_TYPES)[number], at: number, next: Partial<Rule>) =>
    setRules((all) => ({ ...all, [type]: all[type]!.map((rule, i) => (i === at ? { ...rule, ...next } : rule)) }));
  const input = 'border-line-strong bg-paper min-h-9 rounded-md border px-2';
  return (
    <Card title={copy ? `Copy of ${set.name}` : `Edit ${set.name}`}>
      <Form
        schema={rulesForm}
        submit="Save rules"
        onCancel={onClose}
        onSubmit={async (values) => {
          const checked = rulesSchema.safeParse(rules);
          if (!checked.success) {
            const [type, at] = checked.error.issues[0]!.path as [(typeof EXTINGUISHER_TYPES)[number], number];
            const rule = rules[type]?.[at];
            throw new Error(
              `${TYPE_LABELS[type]}${rule ? `, ${SERVICE_LABELS[rule.service].toLowerCase()}` : ''}: check the numbers and the source`,
            );
          }
          await save.mutateAsync({ ...values, rules: checked.data });
          onSaved();
        }}
      >
        <Row>
          <Field label="Name" name="name" defaultValue={copy ? `${set.name} (copy)` : set.name} />
          <Field label="Code edition" name="codeEdition" defaultValue={set.codeEdition} />
        </Row>
        <Field
          label="Source"
          name="source"
          defaultValue={set.source}
          hint="The standard or local rule these intervals come from. Printed on reports."
        />
        {EXTINGUISHER_TYPES.map((type) => (
          <fieldset key={type} className="border-line rounded-md border px-4 pb-3">
            <legend className="px-1 font-semibold">{TYPE_LABELS[type]}</legend>
            {(rules[type] ?? []).length === 0 && <p className="text-overdue-ink">No rules, so nothing is ever due.</p>}
            {(rules[type] ?? []).map((rule, i) => (
              <div
                key={rule.service}
                className="border-line flex flex-wrap items-center gap-x-3 gap-y-2 border-b py-2 last:border-0"
              >
                <span className="min-w-44 flex-1 font-medium">{SERVICE_LABELS[rule.service]}</span>
                <label className="flex items-center gap-2">
                  every
                  <input
                    type="number"
                    min={1}
                    aria-label={`${SERVICE_LABELS[rule.service]}, interval`}
                    value={rule.every.count || ''}
                    onChange={(e) => change(type, i, { every: { ...rule.every, count: Number(e.target.value) } })}
                    className={cx(input, 'w-20')}
                  />
                </label>
                <select
                  aria-label={`${SERVICE_LABELS[rule.service]}, unit of the interval`}
                  value={rule.every.unit}
                  onChange={(e) =>
                    change(type, i, { every: { ...rule.every, unit: e.target.value as 'day' | 'month' } })
                  }
                  className={input}
                >
                  <option value="day">days</option>
                  <option value="month">months</option>
                </select>
                <label className="flex items-center gap-2">
                  warn
                  <input
                    type="number"
                    min={0}
                    aria-label={`${SERVICE_LABELS[rule.service]}, warn how many days before`}
                    value={rule.dueSoonDays}
                    onChange={(e) => change(type, i, { dueSoonDays: Number(e.target.value) })}
                    className={cx(input, 'w-18')}
                  />{' '}
                  days before
                </label>
                <input
                  aria-label={`${SERVICE_LABELS[rule.service]}, source`}
                  value={rule.source}
                  onChange={(e) => change(type, i, { source: e.target.value })}
                  className={cx(input, 'min-w-56 flex-1')}
                />
                <Button
                  small
                  look="quiet"
                  onClick={() => setRules((all) => ({ ...all, [type]: all[type]!.filter((_, at) => at !== i) }))}
                >
                  Remove
                </Button>
              </div>
            ))}
            {(set.rules[type] ?? []).some((rule) => !rules[type]?.some((other) => other.service === rule.service)) && (
              <Button small className="mt-2" onClick={() => setRules((all) => ({ ...all, [type]: set.rules[type] }))}>
                Undo changes for this type
              </Button>
            )}
          </fieldset>
        ))}
      </Form>
    </Card>
  );
}

const KIND_LABELS = { part: 'Part', service: 'Service', labor: 'Labor' };
function PricesTab() {
  const toast = useToast();
  const items = useGet<PriceItem[]>('/price-items');
  const [editing, setEditing] = useState<PriceItem | 'new' | null>(null);
  const current = editing === 'new' ? null : editing;
  const save = useSend((body: object) =>
    api(current ? `/price-items/${current.id}` : '/price-items', { method: current ? 'PUT' : 'POST', body }),
  );
  return (
    <Card
      title="Price list"
      flush
      actions={
        <Button small onClick={() => setEditing('new')}>
          Add item
        </Button>
      }
    >
      <Loaded query={items}>
        {(rows) =>
          rows.length === 0 ? (
            <Empty title="No prices yet">
              Add what you sell and the work you do. Quotes fill in these prices for you.
            </Empty>
          ) : (
            <Table
              caption="Price list"
              rows={rows}
              columns={[
                {
                  head: 'Item',
                  cell: (p) => (
                    <span className={cx(!p.active && 'text-ink-3')}>
                      {p.name}
                      {!p.active && ' (not in use)'}
                    </span>
                  ),
                },
                { head: 'Kind', cell: (p) => KIND_LABELS[p.kind] },
                { head: 'Price', align: 'right', cell: (p) => money(p.unitPriceCents) },
                {
                  head: <span className="sr-only">Actions</span>,
                  align: 'right',
                  cell: (p) => (
                    <Button small look="quiet" onClick={() => setEditing(p)}>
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
        <Dialog title={current ? 'Edit price' : 'Add item'} onClose={() => setEditing(null)}>
          <Form
            schema={priceItemInput}
            submit={current ? 'Save' : 'Add item'}
            onCancel={() => setEditing(null)}
            onSubmit={async (body) => {
              await save.mutateAsync(body);
              toast('Price list saved');
              setEditing(null);
            }}
          >
            <Field label="Name" name="name" defaultValue={current?.name} autoFocus />
            <Row>
              <Choose
                label="Kind"
                name="kind"
                options={PRICE_KINDS.map((kind) => [kind, KIND_LABELS[kind]])}
                defaultValue={current?.kind}
              />
              <Field
                label="Price in dollars"
                name="unitPriceCents"
                as="cents"
                defaultValue={current ? (current.unitPriceCents / 100).toFixed(2) : ''}
              />
            </Row>
            <Check
              name="active"
              label="In use"
              defaultChecked={current?.active ?? true}
              hint="Quotes you already sent keep their prices."
            />
          </Form>
        </Dialog>
      )}
    </Card>
  );
}

function BillingTab() {
  const company = useGet<Company>('/company');
  const done = useSearchParams().get('done') === '1';
  const [yearly, setYearly] = useState(false);
  const go = useSend(
    ({ path, body }: { path: string; body?: object }) => api<{ url: string }>(path, { method: 'POST', body }),
    ({ url }) => location.assign(url),
  );
  return (
    <Loaded query={company}>
      {(c) => (
        <div className="grid gap-5">
          {done && !c.hasSubscription && (
            <p role="status" className="bg-ok-wash text-ok-ink rounded-md px-4 py-3">
              Thank you. The payment is being confirmed. This usually takes less than a minute.
            </p>
          )}
          {go.error && <Problem error={go.error} />}
          <Card title="Your plan">
            {c.hasSubscription ? (
              <>
                <p>
                  <b>{PLAN_LIMITS[c.plan].name}</b>.{' '}
                  {c.subscriptionStatus === 'past_due'
                    ? 'The last payment failed. Update your card to keep full access.'
                    : c.subscriptionStatus === 'canceled'
                      ? 'Canceled.'
                      : c.currentPeriodEnd
                        ? `Renews on ${date(c.currentPeriodEnd.slice(0, 10))}.`
                        : 'Active.'}
                </p>
                <Button
                  className="mt-4"
                  look="primary"
                  busy={go.isPending}
                  onClick={() => go.mutate({ path: '/billing/portal-session' })}
                >
                  Change plan, card or invoices
                </Button>
              </>
            ) : (
              <p>
                {new Date(c.trialEndsAt) > new Date()
                  ? `Free trial until ${dateTime(c.trialEndsAt, c.timezone)}, with everything in the ${PLAN_LIMITS[c.plan].name} plan.`
                  : 'Your trial has ended. Your records are safe. Choose a plan to change them again.'}
              </p>
            )}
          </Card>
          {!c.hasSubscription && (
            <>
              <div role="radiogroup" aria-label="Pay by" className="flex gap-2">
                {([false, true] as const).map((value) => (
                  <Button
                    key={String(value)}
                    role="radio"
                    aria-checked={yearly === value}
                    look={yearly === value ? 'primary' : 'secondary'}
                    onClick={() => setYearly(value)}
                  >
                    {value ? 'Yearly, two months free' : 'Monthly'}
                  </Button>
                ))}
              </div>
              <div className="grid gap-4 md:grid-cols-3">
                {PLANS.map((key: Plan) => {
                  const plan = PLAN_LIMITS[key];
                  return (
                    <Card key={key} title={plan.name}>
                      <p>
                        <b className="text-[26px]">
                          {money(yearly ? plan.yearlyCents : plan.monthlyCents).replace('.00', '')}
                        </b>{' '}
                        a {yearly ? 'year' : 'month'}
                      </p>
                      <p className="text-ink-2 mt-2 mb-4">
                        {plural(plan.technicians, 'technician')}, {plural(plan.officeUsers, 'office user')}
                        {plan.calendarAndAgreements ? ', calendar, agreements and online approval' : ''}
                        {plan.portalMultiSite ? ', customers with many sites' : ''}
                      </p>
                      <Button
                        look="primary"
                        busy={go.isPending}
                        onClick={() =>
                          go.mutate({
                            path: '/billing/checkout-session',
                            body: { plan: key, interval: yearly ? 'year' : 'month' },
                          })
                        }
                      >
                        Choose {plan.name}
                      </Button>
                    </Card>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}
    </Loaded>
  );
}

interface AuditRow {
  id: string;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
  createdAt: string;
}
function AuditTab() {
  const pages = usePages<AuditRow>('/audit-log');
  return (
    <Card title="Who changed what" flush>
      <PagedTable
        pages={pages}
        caption="Audit log"
        empty={<Empty title="Nothing recorded yet" />}
        columns={[
          { head: 'When', cell: (r) => dateTime(r.createdAt) },
          {
            head: 'Who',
            cell: (r) => (
              <>
                {r.actorName}
                {r.ip && <span className="text-ink-2 block text-[13px]">{r.ip}</span>}
              </>
            ),
          },
          {
            head: 'What',
            cell: (r) => (
              <>
                {humanize(r.action)}
                {(r.before !== null || r.after !== null) && (
                  <details className="text-[13px]">
                    <summary className="text-ink-2 cursor-pointer">Details</summary>
                    <pre className="bg-ground mt-1 max-w-[60ch] overflow-x-auto rounded-sm p-2">
                      {JSON.stringify({ before: r.before ?? undefined, after: r.after ?? undefined }, null, 2)}
                    </pre>
                  </details>
                )}
              </>
            ),
          },
        ]}
      />
    </Card>
  );
}
