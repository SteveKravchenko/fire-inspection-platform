import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { API, PHONE } from '../playwright.config';
import { DEMO, mail, Phone } from './helpers';

/**
 * The technician app in a phone-sized browser, with the demo company. It runs the same code as on iPhone and Android,
 * except for the camera's tag reader, the Keychain, biometrics and the encryption of the database.
 */
test.use({
  baseURL: PHONE,
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  timezoneId: 'America/New_York',
  geolocation: { latitude: 39.2713, longitude: -76.5714 },
  permissions: ['geolocation'],
});

let office: Phone;
test.beforeAll(async () => {
  office = await Phone.signIn(DEMO.office, DEMO.password, DEMO.secret);
});
const problems: string[] = [];
test.beforeEach(({ context }) => {
  problems.length = 0;
  context.on('weberror', (error) => problems.push(error.error().message));
});
test.afterEach(() => expect(problems).toEqual([]));

const TAG = /HFP-\d+/;
/** Screens stay open behind the current one, so the last match is the one in front. */
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name }).last();
const field = (page: Page, name: string) => page.getByLabel(name, { exact: true }).last();
const back = (page: Page) => button(page, 'Back').click();
const badge = (page: Page, text: string | RegExp) =>
  expect(page.getByRole('link', { name: typeof text === 'string' ? `Sync: ${text}` : text }).last()).toBeVisible({
    timeout: 20_000,
  });

async function start(page: Page, email: string) {
  await page.goto('/');
  await field(page, 'Email').fill(email);
  await field(page, 'Password').fill(DEMO.password);
  await button(page, 'Sign in').click();
  await badge(page, 'All sent');
}
const openVisit = async (page: Page, site: string) => {
  await page.getByRole('link', { name: site }).click();
  await button(page, 'Check in').click();
  await expect(page.getByText(/^Checked in /)).toBeVisible();
};
async function type(page: Page, tag: string) {
  await field(page, 'Or type the code').fill(tag);
  await button(page, 'Find').click();
}
async function sign(page: Page, label: string) {
  const pad = page.getByRole('img', { name: label });
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + 90);
  await page.mouse.down();
  for (let i = 1; i <= 24; i++) await page.mouse.move(box.x + 40 + i * 9, box.y + 90 + 30 * Math.sin(i / 3));
  await page.mouse.up();
  await expect(page.getByText('Signed', { exact: true }).last()).toBeVisible();
}
/** A photo as large as a phone takes, so the app has to make it smaller. */
const photo = async (page: Page) =>
  Buffer.from(
    await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      [canvas.width, canvas.height] = [4000, 3000];
      const draw = canvas.getContext('2d')!;
      for (let i = 0; i < 900; i++) {
        draw.fillStyle = `hsl(${i * 7} 70% 50%)`;
        draw.fillRect((i % 30) * 134, Math.floor(i / 30) * 100, 134, 100);
      }
      return canvas.toDataURL('image/jpeg', 0.95).split(',')[1]!;
    }),
    'base64',
  );
const unitWith = async (tag: string) => {
  const { items } = await office.call('GET', `/units?q=${tag}`);
  expect(items, `a unit with tag ${tag}`).toHaveLength(1);
  const [unit, history] = await Promise.all([
    office.call('GET', `/units/${items[0].id}`),
    office.call('GET', `/units/${items[0].id}/history`),
  ]);
  return { unit, history };
};

test('a whole visit without signal reaches the office once the signal is back', async ({ page, context }) => {
  await start(page, DEMO.marcus);
  await expect(page.getByText(/^\d+ of 9 units due$/)).toBeVisible();
  await openVisit(page, 'Canton Warehouse');
  await badgeAfterBack(page);
  await context.setOffline(true);

  // One unit after another, without leaving the camera.
  await page.getByRole('link', { name: 'Canton Warehouse' }).click();
  await page.getByRole('radio', { name: /^All/ }).click();
  const tags = (await page.getByRole('link', { name: TAG }).allInnerTexts()).map((text) => TAG.exec(text)![0]);
  const [first, second, third, fourth] = tags as [string, string, string, string];
  await button(page, 'Scan units').click();
  await type(page, first);
  await button(page, 'All passed').click();
  await expect(page.getByText('Saved. Scan the next unit.')).toBeVisible();

  // The next one fails, with a photo.
  await type(page, second);
  await button(page, 'Something failed').click();
  await page.getByRole('switch', { name: /^Gauge/ }).click();
  await button(page, 'Save with 1 failed').click();
  await expect(page.getByRole('radio', { name: 'Low pressure' })).toBeChecked();
  const picture = await photo(page);
  const chooser = page.waitForEvent('filechooser');
  await button(page, 'Take a photo').click();
  await (await chooser).setFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: picture });
  await expect(page.getByRole('img', { name: 'Photo 1' })).toBeVisible();
  await button(page, 'Save deficiency').click();

  // A tag nobody has used becomes a new unit.
  await type(page, 'NEW-0001');
  await button(page, 'Add a unit with this tag').click();
  await field(page, 'Building').fill('Warehouse');
  await field(page, 'Room').fill('Paint store');
  await page.getByRole('radio', { name: 'Carbon dioxide' }).click();
  await field(page, 'Year made').fill('1066');
  await button(page, 'Add unit').click();
  await expect(page.getByText('Check the month and year it was made.')).toBeVisible();
  await field(page, 'Year made').fill('2025');
  await field(page, 'Month made').fill('3');
  await button(page, 'Add unit').click();
  await expect(page.getByText('Made Mar 2025')).toBeVisible();
  await button(page, /^Start monthly inspection/).click();
  await button(page, 'All passed').click();
  await back(page);

  // One is gone, one is swapped.
  await type(page, third);
  await button(page, 'Open unit').click();
  await button(page, 'Unit is missing').click();
  await field(page, 'Note').fill('Empty bracket');
  await button(page, 'Mark as missing').click();
  await expect(page.getByText('Marked missing.')).toBeVisible();
  await back(page);
  await type(page, fourth);
  await button(page, 'Open unit').click();
  await button(page, 'Swap for another unit').click();
  await button(page, 'Scan tag').click();
  await type(page, first);
  await expect(page.getByText(`Tag ${first} is already on another unit.`)).toBeVisible();
  await type(page, 'NEW-0002');
  await button(page, 'Swap units').click();
  await expect(page.getByRole('heading', { name: 'NEW-0002' })).toBeVisible();
  for (let i = 0; i < 3; i++) await back(page);

  await button(page, 'Finish visit').click();
  await expect(page.getByText('3 inspections today, 1 failed')).toBeVisible();
  await expect(button(page, 'Submit visit')).toBeDisabled();
  await sign(page, 'Your signature');
  await sign(page, 'Customer’s signature');
  await field(page, 'Printed name').fill('Morgan Ellis');
  await button(page, 'Submit visit').click();
  await badge(page, /^Sync: \d+ to send$/);
  await expect(page.getByText(/^Submitted /)).toBeVisible();

  await context.setOffline(false);
  await badge(page, 'All sent');
  const [passed, failed, created, missing, swapped] = await Promise.all(
    [first, second, 'NEW-0001', third, 'NEW-0002'].map(unitWith),
  );
  expect(passed!.history.inspections[0]).toMatchObject({
    service: 'monthly',
    passed: true,
    technicianName: 'Marcus Bell',
    licenseNumber: 'FE-T-3317',
  });
  expect(failed!.history.inspections[0]).toMatchObject({ passed: false });
  expect(created!.unit).toMatchObject({
    type: 'co2',
    manufacturedOn: '2025-03-01',
    room: 'Paint store',
    due: 'current',
  });
  expect(missing!.unit.status).toBe('missing');
  expect(swapped!.unit).toMatchObject({ status: 'in_service', building: 'Warehouse' });
  const [deficiency] = failed!.history.deficiencies;
  expect(deficiency).toMatchObject({ type: 'low_pressure', status: 'open' });
  const image = await fetch(deficiency.photos[0]);
  const bytes = Buffer.from(await image.arrayBuffer());
  expect(bytes.subarray(0, 2).toString('hex')).toBe('ffd8');
  expect(bytes.length).toBeLessThan(picture.length / 2);

  const report = await mail(DEMO.contact, /Canton Warehouse/);
  expect(report.Attachments[0]).toMatchObject({ ContentType: 'application/pdf' });
});
/** Waits on the first screen until the check-in was sent. */
async function badgeAfterBack(page: Page) {
  await back(page);
  await badge(page, 'All sent');
}

test('work survives closing the app, and a tag that was taken meanwhile can be replaced', async ({ page, context }) => {
  await start(page, DEMO.ana);
  await openVisit(page, 'Fells Point Kitchen');
  await badgeAfterBack(page);
  await context.setOffline(true);
  await page.getByRole('link', { name: 'Fells Point Kitchen' }).click();
  await button(page, 'Add a unit').click();
  await button(page, 'Scan tag').click();
  await type(page, 'RACE-1');
  await field(page, 'Building').fill('Restaurant');
  await button(page, 'Add unit').click();
  await button(page, /^Start/).click();
  await button(page, 'All passed').click();
  await expect(page.getByText('Waiting to send').last()).toBeVisible();
  await page.close();

  // The office gives the tag to another unit before the phone is back.
  const { items } = await office.call('GET', '/sites');
  const site = items.find((row: { name: string }) => row.name === 'Fells Point Kitchen');
  await office.call('POST', '/units', { siteId: site.id, tagCode: 'RACE-1', type: 'water', building: 'Bar' });
  await context.setOffline(false);
  const again = await context.newPage();
  await again.goto('/');
  await badge(again, '2 items refused');
  await again.getByRole('link', { name: /^Sync/ }).click();
  await expect(again.getByText('New unit RACE-1')).toBeVisible();
  await field(again, 'Use another tag').fill('RACE-2');
  await button(again, 'Send with this tag').click();
  await expect(again.getByText('Everything is sent')).toBeVisible();
  const { unit, history } = await unitWith('RACE-2');
  expect(unit).toMatchObject({ siteId: site.id, building: 'Restaurant' });
  expect(history.inspections).toHaveLength(1);
});

test('an ended session keeps the work, and signing out warns first', async ({ page, context }) => {
  await start(page, DEMO.marcus);
  await openVisit(page, 'Bayside Elementary');
  await badgeAfterBack(page);
  const { refreshToken } = JSON.parse((await page.evaluate(() => localStorage.getItem('session')))!);
  await fetch(`${API}/api/v1/auth/logout`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-client': 'mobile' },
    body: JSON.stringify({ refreshToken }),
  });
  await page.getByRole('link', { name: 'Bayside Elementary' }).click();
  const row = page.getByRole('link', { name: TAG }).first();
  const tag = TAG.exec(await row.innerText())![0];
  await row.click();
  await button(page, /^Start/).click();
  await button(page, 'All passed').click();
  await back(page);
  await back(page);
  await expect(page.getByText('Your session has ended. You can keep working.')).toBeVisible();

  await button(page, 'Settings').click();
  page.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('1 item on this phone did not reach the office');
    void dialog.dismiss();
  });
  await button(page, 'Sign out').click();
  page.once('dialog', (dialog) => void dialog.accept());
  await button(page, 'Sign out').click();
  await expect(page.getByLabel('Email')).toBeVisible();

  // Another technician on the same phone sees and sends nothing of it.
  await start(page, DEMO.ana);
  await button(page, 'Settings').click();
  await expect(page.getByText('Ana Souza')).toBeVisible();
  await button(page, 'Sign out').click();
  const before = (await unitWith(tag)).history.inspections.length;
  await start(page, DEMO.marcus);
  await expect.poll(async () => (await unitWith(tag)).history.inspections.length).toBe(before + 1);
  expect(context.pages()).toHaveLength(1);
});

test('every screen is accessible, with targets for gloved hands', async ({ page }) => {
  test.setTimeout(120_000);
  await start(page, DEMO.marcus);
  const found: string[] = [];
  const check = async (name: string) => {
    await page.evaluate(() =>
      Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => null))),
    );
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    for (const v of violations) found.push(`${name} ${v.id}: ${v.nodes[0]?.html}`);
    const small = await page.evaluate(() =>
      [...document.querySelectorAll('[role=button], [role=link], [role=radio], [role=switch], input, textarea')]
        .filter((element) => (element as HTMLElement).offsetParent !== null)
        .map(
          (element) =>
            [
              element.getAttribute('aria-label') ?? element.textContent,
              element.getBoundingClientRect().height,
            ] as const,
        )
        .filter(([, height]) => height > 0 && height < 48),
    );
    for (const [label, height] of small) found.push(`${name}: "${label}" is only ${height} high`);
    if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) found.push(`${name} is too wide`);
  };
  await check('route');
  await page.getByRole('link', { name: 'Bayside High School' }).click();
  await expect(page.getByRole('link', { name: TAG }).first()).toBeVisible();
  await check('visit');
  const visit = new URL(page.url()).pathname.split('/').pop()!;
  await page.getByRole('link', { name: TAG }).first().click();
  await expect(button(page, 'Report a deficiency')).toBeVisible();
  await check('unit');
  const unit = new URL(page.url()).pathname.split('/').pop()!;
  const site = (await unitDetails(unit)).siteId;
  for (const [name, path, ready] of [
    ['inspect', `/inspect?unit=${unit}&visit=${visit}&service=annual`, 'All passed'],
    ['deficiency', `/deficiency/new?unit=${unit}&visit=${visit}`, 'Save deficiency'],
    ['missing', `/deficiency/new?unit=${unit}&visit=${visit}&missing=1`, 'Mark as missing'],
    ['add', `/unit/form?site=${site}&visit=${visit}`, 'Add unit'],
    ['edit', `/unit/form?site=${site}&unit=${unit}`, 'Save changes'],
    ['swap', `/unit/form?site=${site}&unit=${unit}&swap=1`, 'Swap units'],
    ['tag', `/unit/tag?id=${unit}`, 'Find'],
    ['scan', `/scan?visit=${visit}`, 'Find'],
    ['sign', `/visit/sign?id=${visit}`, 'Submit visit'],
    ['sync', '/sync', 'Sync now'],
    ['settings', '/settings', 'Sign out'],
    ['sign in again', '/sign-in-again', 'Sign in'],
  ] as const) {
    await page.goto(path);
    await expect(button(page, ready)).toBeVisible();
    await check(name);
  }
  await page.goto('/settings');
  await page.getByRole('switch', { name: 'Sunlight colors' }).click();
  await page.goto('/');
  await badge(page, 'All sent');
  await check('route in sunlight colors');
  expect(found).toEqual([]);
});
const unitDetails = (id: string) => office.call('GET', `/units/${id}`);
