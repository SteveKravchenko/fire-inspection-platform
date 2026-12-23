import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { address, link, mail, PASSWORD, Phone, PIXEL, signIn } from './helpers';

/** From an empty account to an approved quote, the way the three kinds of users do it. Each test needs the one before. */
test.describe.configure({ mode: 'serial' });

const owner = { email: address('owner'), secret: '' };
const technician = address('tech');
const manager = address('manager');
let page: Page;
const problems: string[] = [];

/** The app's own message. Next.js keeps another alert on the page that announces page changes. */
const problem = (tab: Page) => tab.getByRole('main').getByRole('alert');

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ timezoneId: 'America/New_York', acceptDownloads: true })).newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    // The browser logs every 4xx answer. Those are part of the tests below.
    if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) problems.push(message.text());
  });
});
test.afterAll(() => page.context().close());

test('signs up, confirms the email and sets up two-step sign-in', async () => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Start a free trial' }).click();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('Accept the terms to continue')).toBeVisible();
  await page.getByLabel('Company name').fill('Harbor Fire');
  await page.getByLabel('Your name').fill('Olivia Owner');
  await page.getByLabel('Work email').fill(owner.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByLabel(/I accept/).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();

  await page.goto(await link(owner.email, /Confirm/));
  await page.getByRole('button', { name: 'Confirm my email' }).click();
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByAltText('QR code for your authenticator app')).toBeVisible();
  owner.secret = (await page.locator('.code').innerText()).trim();
  const { generate } = await import('otplib');
  await page.getByLabel('6-digit code').fill(await generate({ secret: owner.secret }));
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Welcome, Olivia' })).toBeVisible();
});

test('imports a spreadsheet after correcting its mistakes', async () => {
  const rows = (date: string) =>
    [
      'Client,Site name,Site address,Contact name,Contact email,Tag code,Extinguisher type,Size,Building,Floor,Manufacture date,Last monthly inspection',
      `Pier Group,Pier 5,"711 Eastern Ave, Baltimore",Mia Manager,${manager},E2E-0001,Dry chemical,10 lb,Main,1,2024-03,${date}`,
      `Pier Group,Pier 5,"711 Eastern Ave, Baltimore",Mia Manager,${manager},E2E-0002,CO2,5 lb,Main,2,2024-03,11/02/2026`,
      `Pier Group,Pier 5,"711 Eastern Ave, Baltimore",Mia Manager,${manager},E2E-0003,Dry chemical,10 lb,Annex,1,2024-03,11/02/2026`,
    ].join('\r\n');
  const choose = (csv: string) =>
    page
      .locator('input[type=file]')
      .setInputFiles({ name: 'units.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.getByRole('link', { name: 'Import a spreadsheet' }).click();
  await choose(rows('yesterday'));
  await expect(page.getByLabel('Tag code')).toHaveValue('Tag code');
  await page.getByLabel(/^Customer/).selectOption('Client');
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByText('"yesterday" is not a date')).toBeVisible();
  await choose(rows('11/02/2026'));
  await page.getByLabel(/^Customer/).selectOption('Client');
  await page.getByRole('button', { name: 'Check the file' }).click();
  await page.getByRole('button', { name: 'Import 3 rows' }).click();
  await expect(page.getByText('Added 1 customer, 1 site and 3 extinguishers.')).toBeVisible();
});

test('invites a technician and gives them the visit that is due', async ({ browser }) => {
  await page.getByRole('link', { name: 'Team', exact: true }).click();
  await page.getByRole('button', { name: 'Invite someone' }).click();
  await page.getByLabel('Name').fill('Tom Tech');
  await page.getByLabel('Email').fill(technician);
  await page.getByLabel('License number').fill('FE-1001');
  await page.getByRole('button', { name: 'Send invitation' }).click();
  await expect(page.getByText('Invited')).toBeVisible();

  const other = await (await browser.newContext()).newPage();
  await other.goto(await link(technician, /invited/));
  await other.getByLabel('Your name').fill('Tom Tech');
  await other.getByLabel('Password').fill(PASSWORD);
  await other.getByRole('button', { name: 'Join' }).click();
  await expect(other.getByRole('heading', { name: 'You’re in' })).toBeVisible();
  await other.context().close();

  await page.reload();
  await page.getByRole('link', { name: 'Schedule', exact: true }).click();
  await page.getByLabel('Select Pier 5').check();
  await page.getByRole('button', { name: 'Schedule 1 site' }).click();
  await page.getByLabel('Technician').selectOption('Tom Tech');
  await page.getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(page.getByText('1 visit scheduled')).toBeVisible();
  await page.getByRole('tab', { name: 'Calendar' }).click();
  await expect(page.getByRole('button', { name: /Pier 5/ })).toBeVisible();
});

test('the manager gets the report as soon as the technician submits', async () => {
  const phone = await Phone.signIn(technician);
  const { visits, units, sites } = await phone.pull();
  expect(sites.map((site) => site.name)).toEqual(['Pier 5']);
  const visitId = visits[0]!.id;
  const [good, low] = ['E2E-0001', 'E2E-0002'].map((code) => units.find((unit) => unit.tagCode === code)!.id);
  const [photo, signature, inspectionId] = [randomUUID(), randomUUID(), randomUUID()];
  await phone.upload(photo, 'photo');
  await phone.upload(signature, 'signature');
  await phone.push(
    phone.op('visit.check_in', { visitId, lat: 39.28, lng: -76.6 }),
    phone.op('inspection.record', {
      inspectionId: randomUUID(),
      unitId: good!,
      visitId,
      service: 'monthly',
      items: [{ key: 'gauge', passed: true }],
    }),
    phone.op('inspection.record', {
      inspectionId,
      unitId: low!,
      visitId,
      service: 'monthly',
      items: [{ key: 'gauge', passed: false, note: 'Below green' }],
    }),
    phone.op('deficiency.record', {
      deficiencyId: randomUUID(),
      unitId: low!,
      visitId,
      inspectionId,
      type: 'low_pressure',
      severity: 'high',
      photoIds: [photo],
    }),
    phone.op('deficiency.record', {
      deficiencyId: randomUUID(),
      unitId: good!,
      visitId,
      inspectionId: null,
      type: 'blocked',
      severity: 'low',
      note: 'Boxes in front',
    }),
    phone.op('signature.capture', {
      signatureId: randomUUID(),
      visitId,
      role: 'customer',
      signerName: 'Mia Manager',
      fileId: signature,
    }),
    phone.op('visit.check_out', { visitId }),
    phone.op('visit.submit', { visitId }),
  );
  const report = await mail(manager, /report/i);
  expect(report.Attachments[0]).toMatchObject({ ContentType: 'application/pdf' });
  expect(report.Attachments[0]!.Size).toBeGreaterThan(10_000);

  await page.getByRole('link', { name: 'Visits and reports' }).click();
  await page
    .getByRole('row', { name: /Pier 5/ })
    .getByRole('link')
    .click();
  await expect(page.getByRole('row', { name: /E2E-0002/ }).first()).toContainText('Below green');
  await expect(page.getByAltText('Photo 1')).toHaveJSProperty('naturalWidth', 1);
  await expect(page.getByAltText('Signature of Mia Manager')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Version 1' })).toBeVisible();
});

test('corrects a record and keeps the original', async () => {
  await page
    .getByRole('row', { name: /E2E-0001/ })
    .first()
    .getByRole('button', { name: 'Correct' })
    .click();
  await page.getByRole('radio', { name: 'Fail' }).check();
  await page.getByRole('button', { name: 'Save correction' }).click();
  await expect(page.getByText('Say why the record is corrected')).toBeVisible();
  await page.getByLabel('Reason for the correction').fill('Read the wrong gauge');
  await page.getByRole('button', { name: 'Save correction' }).click();
  await expect(page.getByText('Corrected record. Reason: Read the wrong gauge')).toBeVisible();
  await expect(page.getByRole('row', { name: /E2E-0001.*Passed/ })).toBeVisible();
});

test('quotes the deficiencies with prices from the list', async () => {
  await page.goto('/app/settings/prices');
  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByLabel('Name').fill('Recharge CO2');
  await page.getByLabel('Kind').selectOption('Service');
  await page.getByLabel('Price in dollars').fill('48.50');
  await page.getByRole('dialog').getByRole('button', { name: 'Add item' }).click();
  await expect(page.getByRole('row', { name: /Recharge CO2.*\$48\.50/ })).toBeVisible();

  await page.getByRole('link', { name: 'Deficiencies' }).click();
  await page.getByRole('link', { name: 'Write a quote' }).first().click();
  await expect(page.getByRole('heading', { name: 'New quote for Pier 5' })).toBeVisible();
  const line = (n: number, field: string) => page.getByLabel(`Line ${n}, ${field}`);
  const recharge = (await line(1, 'description').inputValue()) === 'Recharge CO2' ? 1 : 2;
  await expect(line(recharge, 'price in dollars')).toHaveValue('48.50');
  await line(3 - recharge, 'description').fill('Move boxes and add a sign');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(problem(page)).toContainText(`Line ${3 - recharge}: check the price`);
  await line(3 - recharge, 'price in dollars').fill('20');
  await expect(page.getByText('$68.50')).toBeVisible();
  await page.getByRole('button', { name: 'Save draft' }).click();
  await page.getByRole('button', { name: 'Send quote' }).click();
  await expect(page.getByLabel('Send to')).toHaveValue(manager);
  await page.getByRole('dialog').getByRole('button', { name: 'Send quote' }).click();
  await expect(page.getByText('Waiting for answer')).toBeVisible();
});

test('the manager approves one line from the email, without an account', async ({ browser }) => {
  const other = await (await browser.newContext()).newPage();
  await other.goto(await link(manager, /quote/i));
  await other.getByLabel('Approve Move boxes and add a sign').uncheck();
  await other.getByRole('button', { name: 'Approve 1 line for $48.50' }).click();
  await expect(other.getByText('Type your full name')).toBeVisible();
  await other.getByLabel('Your full name').fill('Mia Manager');
  await other.getByLabel(/I approve this work/).check();
  await other.getByRole('button', { name: 'Approve 1 line for $48.50' }).click();
  await expect(other.getByText('Partly approved')).toBeVisible();
  await other.reload();
  await expect(other.getByRole('button', { name: /Approve/ })).toHaveCount(0);
  await other.context().close();

  await page.getByRole('link', { name: 'To review' }).click();
  await expect(page.getByRole('row', { name: /Pier 5.*1 × Recharge CO2/ })).toBeVisible();
});

test('the customer portal shows the sites, reports and a way to ask for service', async ({ browser }) => {
  const other = await (await browser.newContext({ acceptDownloads: true })).newPage();
  await other.goto('/portal');
  await expect(other).toHaveURL(/\/portal\/login/);
  await other.getByLabel('Email').fill(manager);
  await other.getByRole('button', { name: 'Email me a link' }).click();
  const url = await link(manager, /sign-in link/i);
  await other.goto(url);
  await other.getByRole('button', { name: 'Sign in' }).click();
  await expect(other.getByRole('heading', { name: 'Pier 5' }).first()).toBeVisible();
  const axe = await new AxeBuilder({ page: other }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([]);
  await other.getByRole('button', { name: 'Request service' }).click();
  await other.getByLabel('What do you need?').fill('Please check the kitchen unit');
  await other.getByRole('button', { name: 'Send request' }).click();
  await expect(other.getByText('Your request was sent')).toBeVisible();
  await other.getByRole('link', { name: 'Reports' }).click();
  const download = other.waitForEvent('download');
  await other.getByRole('link', { name: 'Download PDF' }).click();
  expect((await download).suggestedFilename()).toBe('inspection-report.pdf');
  // The link worked once.
  await other.context().clearCookies();
  await other.goto(url);
  await other.reload();
  await other.getByRole('button', { name: 'Sign in' }).click();
  await expect(problem(other)).toContainText('expired or was already used');
  await other.context().close();

  await page.reload();
  await expect(page.getByRole('row', { name: /Please check the kitchen unit/ })).toBeVisible();
  await page.getByRole('button', { name: 'Mark as done' }).click();
  await expect(page.getByText('No open requests')).toBeVisible();
});

test('exports, labels, logo and rules', async () => {
  await page.getByRole('link', { name: 'Compliance' }).click();
  let download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export all inspections' }).click();
  expect((await download).suggestedFilename()).toBe('inspections.csv');

  await page.getByRole('link', { name: 'Extinguishers', exact: true }).click();
  await page.getByLabel('Select all shown').check();
  await page.getByRole('button', { name: 'Print labels' }).first().click();
  download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Create PDF' }).click();
  expect((await download).suggestedFilename()).toBe('tag-labels.pdf');

  await page.getByRole('link', { name: 'Settings' }).click();
  await page.locator('input[type=file]').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: PIXEL });
  await expect(page.getByAltText('Your logo')).toHaveJSProperty('naturalWidth', 1);

  await page.getByRole('link', { name: 'Inspection rules' }).click();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Monthly inspection, interval').first().fill('0');
  await page.getByRole('button', { name: 'Save rules' }).click();
  await expect(problem(page)).toContainText('Dry chemical, stored pressure, monthly inspection');
  await page.getByLabel('Monthly inspection, interval').first().fill('90');
  await page.getByRole('button', { name: 'Save rules' }).click();
  await expect(page.getByText('Version 2.')).toBeVisible();
});

test('every office page is accessible and fits a phone screen', async () => {
  const href = async (path: string, name: RegExp) => {
    await page.goto(path);
    return (await page.getByRole('link', { name }).first().getAttribute('href'))!;
  };
  const paths = [
    '/app',
    '/app/schedule',
    '/app/customers',
    await href('/app/customers', /Pier Group/),
    '/app/import',
    '/app/units',
    await href('/app/units', /E2E-0002/),
    '/app/visits',
    await href('/app/visits', /\w{3} \d+, \d{4}/),
    '/app/deficiencies',
    '/app/quotes',
    await href('/app/quotes', /^\d{4}$/),
    '/app/review',
    '/app/compliance',
    '/app/team',
    '/app/settings/company',
    '/app/settings/rules',
    '/app/settings/prices',
    '/app/settings/billing',
    '/app/settings/audit',
    '/',
    '/login',
    '/signup',
    '/terms',
    '/privacy',
    '/delete-account',
  ];
  const found: string[] = [];
  // Three tabs at a time, because checking one page after the other takes most of a minute.
  const check = async () => {
    const tab = await page.context().newPage();
    tab.on('pageerror', (error) => problems.push(error.message));
    for (let path = paths.shift(); path; path = paths.shift()) {
      await tab.setViewportSize({ width: 1280, height: 900 });
      await tab.goto(path);
      await tab.waitForLoadState('networkidle');
      const { violations } = await new AxeBuilder({ page: tab })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze();
      for (const v of violations) found.push(`${path} ${v.id}: ${v.nodes[0]?.html}`);
      await tab.setViewportSize({ width: 375, height: 800 });
      const overflow = await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (overflow > 0) found.push(`${path} is ${overflow}px too wide for a phone`);
    }
    await tab.close();
  };
  await Promise.all([check(), check(), check()]);
  expect(found).toEqual([]);
  expect(problems).toEqual([]);
});

test('another company cannot open these records, and signing out ends the session', async ({ browser }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/app/units');
  const unit = await page.getByRole('link', { name: 'E2E-0002' }).getAttribute('href');
  const other = await (await browser.newContext()).newPage();
  const email = address('rival');
  await other.request.post('/api/v1/auth/signup', {
    data: { companyName: 'Rival', name: 'Rae Rival', email, password: PASSWORD, acceptTerms: true },
  });
  await other.goto(await link(email, /Confirm/));
  await other.getByRole('button', { name: 'Confirm my email' }).click();
  await other.getByRole('link', { name: 'Sign in' }).click();
  await other.getByLabel('Email').fill(email);
  await other.getByLabel('Password').fill(PASSWORD);
  await other.getByRole('button', { name: 'Sign in' }).click();
  const { generate } = await import('otplib');
  const secret = (await other.locator('.code').innerText()).trim();
  await other.getByLabel('6-digit code').fill(await generate({ secret }));
  await other.getByRole('button', { name: 'Continue' }).click();
  await expect(other.getByRole('heading', { name: 'Welcome, Rae' })).toBeVisible();
  await other.goto(unit!);
  await expect(problem(other)).toContainText('not found');
  await other.context().close();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/app/units');
  await expect(page).toHaveURL(/\/login\?next=%2Fapp%2Funits/);
  await signIn(page, owner.email, owner.secret);
});
