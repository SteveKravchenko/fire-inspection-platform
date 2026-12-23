'use client';
import { useRouter } from 'next/navigation';
import { useDeferredValue, useState } from 'react';
import { contactInput, customerInput, siteInput } from '@fip/core';
import { api, query, useGet, usePages, useSend } from '@/lib/api';
import { plural } from '@/lib/format';
import type { Contact, Customer, CustomerRow, RuleSet, Site, SiteRow } from '@/lib/types';
import { Area, Check, Choose, Field, Form, Row, Search } from '../form';
import { useToast } from '../providers';
import {
  Button,
  Card,
  Dialog,
  Empty,
  Facts,
  LinkButton,
  Loaded,
  PagedTable,
  PageHeader,
  StatusBar,
  StatusCounts,
  Table,
  TextLink,
} from '../ui';
import { UnitDialog, UnitTable } from './units';

export function Customers() {
  const router = useRouter();
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const q = useDeferredValue(search.trim());
  const pages = usePages<CustomerRow>(`/customers${query({ q })}`);
  return (
    <>
      <PageHeader
        title="Customers and sites"
        actions={
          <>
            <LinkButton href="/app/import">Import a spreadsheet</LinkButton>
            <Button look="primary" onClick={() => setAdding(true)}>
              Add customer
            </Button>
          </>
        }
      />
      <div className="mb-4">
        <Search label="Search customers" value={search} onChange={setSearch} />
      </div>
      <Card flush>
        <PagedTable
          pages={pages}
          caption="Customers"
          empty={
            q ? (
              <Empty title={`No customer matches “${q}”`} />
            ) : (
              <Empty title="No customers yet">Add one by hand, or import your list from a spreadsheet.</Empty>
            )
          }
          columns={[
            { head: 'Customer', cell: (c) => <TextLink href={`/app/customers/${c.id}`}>{c.name}</TextLink> },
            { head: 'Billing email', cell: (c) => c.billingEmail, wide: true },
            { head: 'Sites', cell: (c) => c.sites, align: 'right' },
            { head: 'Extinguishers', cell: (c) => c.units, align: 'right' },
          ]}
        />
      </Card>
      {adding && (
        <CustomerDialog onClose={() => setAdding(false)} onSaved={(id) => router.push(`/app/customers/${id}`)} />
      )}
    </>
  );
}

const useRuleChoices = () =>
  (useGet<RuleSet[]>('/rule-sets').data ?? []).map((r) => [r.id, `${r.name} (${r.codeEdition})`] as const);

function CustomerDialog({
  customer,
  onClose,
  onSaved,
}: {
  customer?: Customer;
  onClose: () => void;
  onSaved?: (id: string) => void;
}) {
  const rules = useRuleChoices();
  const save = useSend((body: object) =>
    api<{ id: string } | undefined>(customer ? `/customers/${customer.id}` : '/customers', {
      method: customer ? 'PATCH' : 'POST',
      body,
    }),
  );
  return (
    <Dialog title={customer ? 'Edit customer' : 'Add customer'} onClose={onClose}>
      <Form
        schema={customerInput}
        submit={customer ? 'Save' : 'Add customer'}
        onCancel={onClose}
        onSubmit={async (body) => {
          const result = await save.mutateAsync(body);
          onClose();
          onSaved?.(result?.id ?? customer!.id);
        }}
      >
        <Field label="Name" name="name" defaultValue={customer?.name} autoFocus />
        <Row>
          <Field label="Billing contact" name="billingName" defaultValue={customer?.billingName} />
          <Field label="Billing email" name="billingEmail" type="email" defaultValue={customer?.billingEmail} />
        </Row>
        <Area label="Billing address" name="billingAddress" rows={2} defaultValue={customer?.billingAddress} />
        <Row>
          <Field
            label="Payment terms, in days"
            name="paymentTermsDays"
            as="number"
            defaultValue={customer?.paymentTermsDays ?? 30}
          />
          <Choose
            key={rules.length}
            label="Inspection rules"
            name="ruleSetId"
            options={rules}
            empty="Company default"
            defaultValue={customer?.ruleSetId ?? ''}
          />
        </Row>
      </Form>
    </Dialog>
  );
}

export function CustomerDetail({ id }: { id: string }) {
  const router = useRouter();
  const customer = useGet<Customer>(`/customers/${id}`);
  const sites = usePages<SiteRow>(`/sites${query({ customerId: id })}`);
  const [open, setOpen] = useState<'edit' | 'site' | null>(null);
  return (
    <Loaded query={customer}>
      {(c) => (
        <>
          <PageHeader
            back={{ href: '/app/customers', label: 'Customers' }}
            title={c.name}
            actions={
              <>
                <Button onClick={() => setOpen('edit')}>Edit</Button>
                <Button look="primary" onClick={() => setOpen('site')}>
                  Add site
                </Button>
              </>
            }
          />
          <Card className="mb-5" title="Billing">
            <Facts
              items={[
                ['Contact', c.billingName],
                ['Email', c.billingEmail],
                ['Address', c.billingAddress],
                ['Payment terms', plural(c.paymentTermsDays, 'day')],
              ]}
            />
          </Card>
          <Card title="Sites" flush>
            <PagedTable
              pages={sites}
              caption="Sites"
              empty={<Empty title="No sites yet">A site is a building or address you visit.</Empty>}
              columns={[
                { head: 'Site', cell: (s) => <TextLink href={`/app/sites/${s.id}`}>{s.name}</TextLink> },
                { head: 'Address', cell: (s) => s.address, wide: true },
                { head: 'Extinguishers', cell: (s) => <StatusCounts counts={s.counts} /> },
              ]}
            />
          </Card>
          {open === 'edit' && <CustomerDialog customer={c} onClose={() => setOpen(null)} />}
          {open === 'site' && (
            <SiteDialog
              customerId={id}
              onClose={() => setOpen(null)}
              onSaved={(siteId) => router.push(`/app/sites/${siteId}`)}
            />
          )}
        </>
      )}
    </Loaded>
  );
}

function SiteDialog({
  customerId,
  site,
  onClose,
  onSaved,
}: {
  customerId: string;
  site?: Site;
  onClose: () => void;
  onSaved?: (id: string) => void;
}) {
  const rules = useRuleChoices();
  const save = useSend(({ customerId: owner, ...body }: { customerId: string }) =>
    api<{ id: string } | undefined>(site ? `/sites/${site.id}` : '/sites', {
      method: site ? 'PATCH' : 'POST',
      body: site ? body : { ...body, customerId: owner },
    }),
  );
  return (
    <Dialog title={site ? 'Edit site' : 'Add site'} onClose={onClose}>
      <Form
        schema={siteInput}
        extra={{ customerId }}
        submit={site ? 'Save' : 'Add site'}
        onCancel={onClose}
        onSubmit={async (body) => {
          const result = await save.mutateAsync(body);
          onClose();
          onSaved?.(result?.id ?? site!.id);
        }}
      >
        <Field label="Name" name="name" defaultValue={site?.name} autoFocus />
        <Field label="Address" name="address" defaultValue={site?.address} />
        <Row>
          <Field
            label="Latitude"
            name="lat"
            as="number"
            defaultValue={site?.lat ?? ''}
            hint="Used to order the day’s route"
          />
          <Field label="Longitude" name="lng" as="number" defaultValue={site?.lng ?? ''} />
        </Row>
        <Field label="Opening hours" name="hours" defaultValue={site?.hours} />
        <Area
          label="Access notes for the technician"
          name="accessNotes"
          defaultValue={site?.accessNotes}
          hint="Gate codes, who to ask for, where to park"
        />
        <Choose
          key={rules.length}
          label="Inspection rules"
          name="ruleSetId"
          options={rules}
          empty="Same as the customer"
          defaultValue={site?.ruleSetId ?? ''}
        />
      </Form>
    </Dialog>
  );
}

export function SiteDetail({ id }: { id: string }) {
  const site = useGet<Site>(`/sites/${id}`);
  const [open, setOpen] = useState<'edit' | 'unit' | 'contact' | null>(null);
  const [contact, setContact] = useState<Contact | null>(null);
  return (
    <Loaded query={site}>
      {(s) => (
        <>
          <PageHeader
            back={{ href: `/app/customers/${s.customerId}`, label: s.customerName }}
            title={s.name}
            sub={s.address}
            actions={
              <>
                <Button onClick={() => setOpen('edit')}>Edit</Button>
                <LinkButton href={`/app/quotes/new${query({ site: id })}`}>New quote</LinkButton>
                <LinkButton href={`/app/schedule${query({ site: id })}`}>Schedule visit</LinkButton>
                <Button look="primary" onClick={() => setOpen('unit')}>
                  Add extinguisher
                </Button>
              </>
            }
          />
          <div className="mb-5 grid items-start gap-5 lg:grid-cols-[1fr_1.4fr]">
            <Card title="State of the site">
              <StatusBar counts={s.counts} />
              <div className="mt-3 mb-4">
                <StatusCounts counts={s.counts} />
              </div>
              <Facts
                items={[
                  ['Hours', s.hours],
                  ['Access', s.accessNotes],
                ]}
              />
            </Card>
            <Card
              title="Contacts"
              flush
              actions={
                <Button small onClick={() => setOpen('contact')}>
                  Add contact
                </Button>
              }
            >
              {s.contacts.length === 0 ? (
                <Empty title="No contacts yet">Reports are emailed to the contacts you add here.</Empty>
              ) : (
                <Table
                  caption="Contacts"
                  rows={s.contacts}
                  columns={[
                    {
                      head: 'Name',
                      cell: (c) => (
                        <>
                          <b className="font-semibold">{c.name}</b>
                          <br />
                          <span className="text-ink-2 break-all">{c.email}</span>
                        </>
                      ),
                    },
                    { head: 'Phone', cell: (c) => c.phone, wide: true },
                    { head: 'Reports', cell: (c) => (c.receivesReports ? 'Yes' : 'No') },
                    { head: 'Portal', cell: (c) => (c.portalAccess ? 'Yes' : 'No') },
                    {
                      head: <span className="sr-only">Actions</span>,
                      align: 'right',
                      cell: (c) => (
                        <Button small look="quiet" onClick={() => setContact(c)}>
                          Edit
                        </Button>
                      ),
                    },
                  ]}
                />
              )}
            </Card>
          </div>
          <UnitTable siteId={id} />
          {open === 'edit' && <SiteDialog customerId={s.customerId} site={s} onClose={() => setOpen(null)} />}
          {open === 'unit' && <UnitDialog siteId={id} onClose={() => setOpen(null)} />}
          {(open === 'contact' || contact) && (
            <ContactDialog
              siteId={id}
              contact={contact}
              onClose={() => {
                setOpen(null);
                setContact(null);
              }}
            />
          )}
        </>
      )}
    </Loaded>
  );
}

function ContactDialog({ siteId, contact, onClose }: { siteId: string; contact: Contact | null; onClose: () => void }) {
  const toast = useToast();
  const save = useSend(({ siteId: site, ...body }: { siteId: string }) =>
    api(contact ? `/site-contacts/${contact.id}` : '/site-contacts', {
      method: contact ? 'PATCH' : 'POST',
      body: contact ? body : { ...body, siteId: site },
    }),
  );
  const remove = useSend(
    () => api(`/site-contacts/${contact!.id}`, { method: 'DELETE' }),
    () => {
      toast('Contact removed');
      onClose();
    },
  );
  return (
    <Dialog title={contact ? 'Edit contact' : 'Add contact'} onClose={onClose}>
      <Form
        schema={contactInput}
        extra={{ siteId }}
        submit={contact ? 'Save' : 'Add contact'}
        onCancel={onClose}
        onSubmit={async (body) => {
          await save.mutateAsync(body);
          onClose();
        }}
      >
        <Field label="Name" name="name" defaultValue={contact?.name} autoFocus />
        <Row>
          <Field label="Email" name="email" type="email" defaultValue={contact?.email} />
          <Field label="Phone" name="phone" type="tel" defaultValue={contact?.phone} />
        </Row>
        <Check
          name="receivesReports"
          label="Gets the report after each visit"
          defaultChecked={contact?.receivesReports ?? true}
        />
        <Check
          name="portalAccess"
          label="Can sign in to the customer portal"
          hint="With a link by email. They only see the sites they are a contact for."
          defaultChecked={contact?.portalAccess ?? true}
        />
      </Form>
      {contact && (
        <div className="border-line mt-5 border-t pt-4">
          <Button look="danger" small busy={remove.isPending} onClick={() => remove.mutate()}>
            Remove this contact
          </Button>
        </div>
      )}
    </Dialog>
  );
}
