import { randomUUID } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import {
  addDays,
  addMonths,
  CHECKLISTS,
  DEFAULT_RULE_SET,
  localDate,
  quoteTotal,
  type ExtinguisherType,
  type LastDone,
} from '@fip/core';
import { eq } from 'drizzle-orm';
import { createApp } from '../app';
import type { Actor } from '../common/audit';
import { encrypt } from '../common/crypto';
import { loadConfig } from '../config';
import { createUnit, recalculate } from '../register/units';
import { Db, one } from './db';
import * as t from './schema';

/** Sign-in data for the demo company. The authenticator secret is public, which is why this never runs in production. */
export const DEMO = {
  password: 'demo-password-123',
  totpSecret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
  owner: 'owner@demo.example',
  office: 'office@demo.example',
  technician: 'tech@demo.example',
  secondTechnician: 'tech2@demo.example',
  contact: 'manager@demo.example',
};

const config = loadConfig();
if (config.NODE_ENV === 'production')
  throw new Error('The demo data has public passwords. It cannot be used in production.');
const app = await createApp(config);
const db = app.get(Db);

const exists = await db.system((tx) =>
  tx.select({ id: t.appUser.id }).from(t.appUser).where(eq(t.appUser.email, DEMO.owner)),
);
if (exists.length) console.warn('The demo company already exists');
else {
  const passwordHash = await hash(DEMO.password);
  const zone = 'America/New_York';
  const day = localDate(new Date(), zone);
  await db.system(async (tx) => {
    const { id: companyId } = one(
      await tx
        .insert(t.company)
        .values({
          name: 'Harbor Fire Protection',
          address: '48 Pier Road, Baltimore, MD 21230',
          phone: '(410) 555-0148',
          email: DEMO.office,
          licenseNumbers: 'MD FE-20418',
          timezone: zone,
          plan: 'pro',
          trialEndsAt: new Date(Date.now() + 14 * 86_400_000),
        })
        .returning({ id: t.company.id }),
    );
    const rules = one(
      await tx
        .insert(t.ruleSet)
        .values({ companyId, ...DEFAULT_RULE_SET })
        .returning({ id: t.ruleSet.id }),
    );
    await tx
      .insert(t.ruleSetVersion)
      .values({ companyId, ruleSetId: rules.id, version: 1, ...DEFAULT_RULE_SET, changedBy: 'System' });
    await tx.update(t.company).set({ defaultRuleSetId: rules.id }).where(eq(t.company.id, companyId));
    const totp = { totpSecret: encrypt(config.ENCRYPTION_KEY, DEMO.totpSecret), totpEnabled: true };
    const users = await tx
      .insert(t.appUser)
      .values([
        {
          companyId,
          email: DEMO.owner,
          name: 'Dana Whitfield',
          role: 'owner',
          passwordHash,
          emailVerifiedAt: new Date(),
          ...totp,
        },
        {
          companyId,
          email: DEMO.office,
          name: 'Priya Raman',
          role: 'office',
          passwordHash,
          emailVerifiedAt: new Date(),
          ...totp,
        },
        {
          companyId,
          email: DEMO.technician,
          name: 'Marcus Bell',
          role: 'technician',
          passwordHash,
          emailVerifiedAt: new Date(),
          licenseNumber: 'FE-T-3317',
          licenseExpiresOn: addMonths(day, 14),
        },
        {
          companyId,
          email: DEMO.secondTechnician,
          name: 'Ana Souza',
          role: 'technician',
          passwordHash,
          emailVerifiedAt: new Date(),
          licenseNumber: 'FE-T-4102',
          licenseExpiresOn: addDays(day, 21),
        },
      ])
      .returning({ id: t.appUser.id, name: t.appUser.name });
    const [owner, , marcus, ana] = users as [Actor, Actor, Actor, Actor];
    const actor: Actor = { companyId, id: owner.id, name: owner.name };
    await tx.insert(t.priceItem).values(
      [
        ['Annual maintenance', 'service', 1200],
        ['Recharge 10 lb ABC', 'service', 4200],
        ['Six-year maintenance', 'service', 3800],
        ['Hydrostatic test', 'service', 5500],
        ['New 10 lb ABC extinguisher', 'part', 8900],
        ['New 5 lb CO2 extinguisher', 'part', 21500],
        ['Safety seal and pin', 'part', 450],
        ['Wall bracket, relocate and mount', 'service', 2800],
        ['Instruction label', 'part', 350],
      ].map(
        ([name, kind, unitPriceCents]) =>
          ({ companyId, name, kind, unitPriceCents }) as typeof t.priceItem.$inferInsert,
      ),
    );

    const plan: {
      customer: string;
      sites: { name: string; address: string; at: [number, number]; units: number; buildings: string[] }[];
    }[] = [
      {
        customer: 'Chesapeake Property Group',
        sites: [
          {
            name: 'Harborview Offices',
            address: '200 Light St, Baltimore, MD 21202',
            at: [39.2862, -76.6135],
            units: 14,
            buildings: ['Tower A', 'Tower B'],
          },
          {
            name: 'Canton Warehouse',
            address: '1501 S Clinton St, Baltimore, MD 21224',
            at: [39.2713, -76.5714],
            units: 9,
            buildings: ['Warehouse'],
          },
        ],
      },
      {
        customer: 'Bayside School District',
        sites: [
          {
            name: 'Bayside Elementary',
            address: '3101 Eastern Ave, Baltimore, MD 21224',
            at: [39.2868, -76.5726],
            units: 11,
            buildings: ['Main building', 'Gym'],
          },
          {
            name: 'Bayside High School',
            address: '4300 Hudson St, Baltimore, MD 21224',
            at: [39.2829, -76.5589],
            units: 16,
            buildings: ['North wing', 'South wing'],
          },
        ],
      },
      {
        customer: 'Old Bay Kitchens',
        sites: [
          {
            name: 'Fells Point Kitchen',
            address: '1700 Thames St, Baltimore, MD 21231',
            at: [39.2819, -76.5926],
            units: 5,
            buildings: ['Restaurant'],
          },
        ],
      },
      {
        customer: 'Patapsco Storage',
        sites: [
          {
            name: 'Curtis Bay Storage',
            address: '3900 Curtis Ave, Baltimore, MD 21226',
            at: [39.2249, -76.5894],
            units: 8,
            buildings: ['Building 1', 'Building 2'],
          },
        ],
      },
    ];
    const types: { type: ExtinguisherType; rating: string; size: string; manufacturer: string }[] = [
      { type: 'dry_chemical', rating: '4-A:80-B:C', size: '10 lb', manufacturer: 'Amerex' },
      { type: 'dry_chemical', rating: '3-A:40-B:C', size: '5 lb', manufacturer: 'Buckeye' },
      { type: 'co2', rating: '5-B:C', size: '5 lb', manufacturer: 'Badger' },
      { type: 'dry_chemical', rating: '4-A:80-B:C', size: '10 lb', manufacturer: 'Amerex' },
      { type: 'clean_agent', rating: '2-A:10-B:C', size: '11 lb', manufacturer: 'Buckeye' },
    ];
    const portal = one(
      await tx
        .insert(t.portalUser)
        .values({ companyId, email: DEMO.contact, name: 'Morgan Ellis' })
        .returning({ id: t.portalUser.id }),
    );
    let serial = 71_000;
    const sites: { id: string; units: string[] }[] = [];
    for (const { customer, sites: list } of plan) {
      const { id: customerId } = one(
        await tx
          .insert(t.customer)
          .values({ companyId, name: customer, billingEmail: 'billing@demo.example' })
          .returning({ id: t.customer.id }),
      );
      for (const item of list) {
        const { id: siteId } = one(
          await tx
            .insert(t.site)
            .values({
              companyId,
              customerId,
              name: item.name,
              address: item.address,
              lat: item.at[0],
              lng: item.at[1],
              hours: 'Mon to Fri, 7:00 to 17:00',
              accessNotes: 'Sign in at the front desk. Roof access needs a key.',
            })
            .returning({ id: t.site.id }),
        );
        if (customer === 'Chesapeake Property Group')
          await tx.insert(t.siteContact).values({
            companyId,
            siteId,
            name: 'Morgan Ellis',
            email: DEMO.contact,
            phone: '(410) 555-0190',
            portalUserId: portal.id,
          });
        const units: string[] = [];
        for (let i = 0; i < item.units; i++) {
          const n = sites.length * 5 + i;
          const kind =
            customer === 'Old Bay Kitchens' && i % 2 === 0
              ? { type: 'wet_chemical' as const, rating: '2-A:K', size: '6 L', manufacturer: 'Ansul' }
              : types[n % types.length]!;
          const age = [2, 5, 7, 3, 11, 1, 6][n % 7]!;
          const manufacturedOn = addMonths(day, -12 * age - (n % 11));
          const baseline: LastDone = {
            monthly: addDays(day, -(12 + ((n * 7) % 30))),
            annual: addDays(day, -(150 + ((n * 29) % 230))),
          };
          if (age >= 6 && n % 3) baseline.six_year = addMonths(manufacturedOn, 71);
          serial += 13;
          units.push(
            await createUnit(
              tx,
              actor,
              {
                siteId,
                ...kind,
                tagCode: `HFP-${String(serial).padStart(6, '0')}`,
                serial: `${kind.manufacturer.slice(0, 2).toUpperCase()}${serial}`,
                manufacturedOn: n % 17 === 16 ? null : manufacturedOn,
                inServiceOn: manufacturedOn,
                building: item.buildings[i % item.buildings.length]!,
                floor: String(1 + (i % 3)),
                room: ['Lobby', 'Hallway', 'Electrical room', 'Kitchen', 'Loading dock', 'Stairwell'][i % 6]!,
                spot: ['By the exit', 'Next to the elevator', 'Left wall'][i % 3]!,
                baseline,
              },
              new Date(Date.now() - 86_400_000 * 30),
            ),
          );
        }
        await recalculate(tx, companyId, units);
        sites.push({ id: siteId, units });
      }
    }

    const at = (offset: number, hour: number) =>
      new Date(Date.parse(`${addDays(day, offset)}T00:00:00Z`) + (hour + 5) * 3_600_000);
    const [harborview, canton, elementary, high, kitchen, curtis] = sites as [(typeof sites)[0], ...typeof sites];
    // A finished visit two weeks ago, with two problems that are now on a quote.
    const past = one(
      await tx
        .insert(t.visit)
        .values({
          companyId,
          siteId: harborview.id,
          technicianId: marcus.id,
          scheduledOn: addDays(day, -14),
          status: 'submitted',
          checkedInAt: at(-14, 9),
          checkedOutAt: at(-14, 11),
          submittedAt: at(-14, 11),
          submittedById: marcus.id,
        })
        .returning({ id: t.visit.id }),
    );
    const failing = new Set([2, 5]);
    for (const [i, unitId] of harborview.units.entries()) {
      const items = CHECKLISTS.monthly.map((item, k) => ({
        key: item.key,
        passed: !(failing.has(i) && k === 4),
        note: failing.has(i) && k === 4 ? 'Below the green zone' : '',
      }));
      await tx.insert(t.inspection).values({
        id: randomUUID(),
        companyId,
        unitId,
        visitId: past.id,
        technicianId: marcus.id!,
        technicianName: marcus.name,
        licenseNumber: 'FE-T-3317',
        service: 'monthly',
        passed: !failing.has(i),
        items,
        performedAt: new Date(at(-14, 9).getTime() + i * 5 * 60_000),
      });
    }
    await recalculate(tx, companyId, harborview.units);
    const defects = await tx
      .insert(t.deficiency)
      .values([
        {
          id: randomUUID(),
          companyId,
          unitId: harborview.units[2]!,
          visitId: past.id,
          type: 'low_pressure',
          severity: 'high',
          note: 'Gauge below the green zone',
          recordedAt: at(-14, 9),
          recordedBy: marcus.name,
        },
        {
          id: randomUUID(),
          companyId,
          unitId: harborview.units[5]!,
          visitId: past.id,
          type: 'low_pressure',
          severity: 'medium',
          note: 'Gauge at the edge of the green zone',
          recordedAt: at(-14, 10),
          recordedBy: marcus.name,
        },
        {
          id: randomUUID(),
          companyId,
          unitId: canton!.units[1]!,
          type: 'blocked',
          severity: 'medium',
          note: 'Pallets stacked in front',
          recordedAt: at(-3, 10),
          recordedBy: ana.name,
        },
      ])
      .returning({ id: t.deficiency.id });
    const lines = defects
      .slice(0, 2)
      .map((d) => ({ deficiencyId: d.id, description: 'Recharge 10 lb ABC', quantity: 1, unitPriceCents: 4200 }));
    const draft = one(
      await tx
        .insert(t.quote)
        .values({
          companyId,
          siteId: harborview.id,
          number: 1001,
          totalCents: quoteTotal(lines),
          note: 'Work can be done on the next monthly visit.',
          validDays: 30,
        })
        .returning({ id: t.quote.id }),
    );
    await tx
      .insert(t.quoteLine)
      .values(lines.map((line, position) => ({ ...line, companyId, quoteId: draft.id, position })));
    await tx.update(t.company).set({ nextQuoteNumber: 1002 }).where(eq(t.company.id, companyId));

    await tx.insert(t.visit).values([
      {
        companyId,
        siteId: canton!.id,
        technicianId: marcus.id,
        scheduledOn: day,
        routeOrder: 1,
        notes: 'Ask for Joe at the loading dock.',
      },
      { companyId, siteId: elementary!.id, technicianId: marcus.id, scheduledOn: day, routeOrder: 2 },
      { companyId, siteId: kitchen!.id, technicianId: ana.id, scheduledOn: day, routeOrder: 1 },
      { companyId, siteId: high!.id, technicianId: marcus.id, scheduledOn: addDays(day, 1), routeOrder: 1 },
      { companyId, siteId: curtis!.id, technicianId: ana.id, scheduledOn: addDays(day, 2), routeOrder: 1 },
    ]);
    await tx.insert(t.serviceAgreement).values({
      companyId,
      siteId: harborview.id,
      technicianId: marcus.id,
      frequency: 'monthly',
      nextVisitOn: addDays(day, 16),
    });
  });
  console.warn(`Demo company created. Password for every account: ${DEMO.password}
  Owner:       ${DEMO.owner} (authenticator secret ${DEMO.totpSecret})
  Office:      ${DEMO.office} (same secret)
  Technicians: ${DEMO.technician}, ${DEMO.secondTechnician}
  Portal:      ${DEMO.contact} (sign-in link by email, see Mailpit at http://localhost:8025)`);
}
await app.close();
