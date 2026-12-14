import { devices, expect, test, type Browser, type Page } from '@playwright/test';

// Sync step 4 (docs/SYNC_PLAN.md): two phones (two separate browser contexts, so
// two separate IndexedDBs) syncing through the real PHP API and a fresh MySQL
// database. Runs in CI only: playwright.sync.config.ts. Phone B is a second person,
// invited from phone A (docs/USERS_PLAN.md).

const PASSWORD = process.env.PANTRY_API_PASSWORD ?? 'ci-household-password';

// One server for the whole file: the second test uses the household the first one made.
test.describe.configure({ mode: 'serial' });

async function newPhone(browser: Browser, baseURL: string): Promise<Page> {
  const context = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 390, height: 844 }, baseURL });
  const page = await context.newPage();
  await page.goto('./');
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible(); // sample data loaded
  return page;
}

const syncRegion = (page: Page) => page.getByRole('region', { name: 'Sync' });
const status = (page: Page) => syncRegion(page).getByRole('status').first();

/** In-app navigation (works offline too). */
async function goTo(page: Page, tab: 'Inventory' | 'List' | 'Recipes' | 'Settings') {
  // On a phone, a recipe hides the tabs: back out first.
  const nav = page.getByRole('navigation', { name: 'Main' });
  if (!(await nav.isVisible())) {
    await page.getByRole('link', { name: 'Recipes', exact: true }).click(); // the top bar's back link
    await expect(nav).toBeVisible();
  }
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: new RegExp(`^${tab}`) })
    .click();
  if (tab === 'Settings') {
    await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: 'More' }).click();
    await expect(syncRegion(page)).toBeVisible();
  }
}

type Credentials = { name: string; password: string } | { code: string; password: string };

async function connect(page: Page, name: string, who: Credentials, choice: { dialog: string; button: string }) {
  await goTo(page, 'Settings');
  const region = syncRegion(page);
  if ('code' in who) {
    await region.getByRole('button', { name: 'I have a code' }).click();
    await region.getByLabel('Invite or sign-in code').fill(who.code);
    await region.getByRole('button', { name: 'Next' }).click();
    await region.getByLabel('Choose a password').fill(who.password);
  } else {
    await region.getByLabel('Your name').fill(who.name);
    await region.getByLabel('Password', { exact: true }).fill(who.password);
  }
  await region.getByLabel('Name for this device').fill(name);
  await region.getByRole('button', { name: 'code' in who ? 'Join' : 'Connect' }).click();
  await page.getByRole('dialog', { name: choice.dialog }).getByRole('button', { name: choice.button }).click();
  await expect(status(page)).toHaveText('Synced just now');
  await expect(syncRegion(page)).toContainText(`This device: ${name}`);
}

/** Sync now, and wait until nothing is left waiting. */
async function syncNow(page: Page) {
  await goTo(page, 'Settings');
  await syncRegion(page).getByRole('button', { name: 'Sync now' }).click();
  await expect(status(page)).toHaveText('Synced just now');
}

async function tapBar(page: Page, name: string, side: 'left' | 'right') {
  const bar = page.getByRole('slider', { name, exact: true });
  const box = (await bar.boundingBox())!;
  await bar.click({ position: { x: side === 'left' ? 8 : box.width - 8, y: box.height / 2 } });
}

test('two phones stay in step through the real server', async ({ browser, baseURL }) => {
  const a = await newPhone(browser, baseURL!);
  const b = await newPhone(browser, baseURL!);

  // Phone A connects first: the server is empty, so A's pantry becomes the shared one.
  await connect(
    a,
    'Phone A',
    { name: 'Owner', password: PASSWORD },
    { dialog: 'Upload this pantry?', button: 'Upload' },
  );

  // A invites Kim; the code is all B needs.
  await syncRegion(a).getByRole('button', { name: 'Invite someone' }).click();
  await a.getByRole('dialog', { name: 'Invite someone' }).getByLabel('Their name').fill('Kim');
  await a.getByRole('dialog', { name: 'Invite someone' }).getByRole('button', { name: 'Get a code' }).click();
  const invite = a.getByRole('dialog', { name: 'Invite code for Kim' });
  const code = (await invite.getByText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/).textContent())!;
  await invite.getByRole('button', { name: 'Done' }).click();

  // An edit on A: Black beans 3 -> 2 cans (it's now low, so it also goes on the list).
  await goTo(a, 'Inventory');
  await tapBar(a, 'Black beans', 'left');
  await expect(a.getByRole('slider', { name: 'Black beans', exact: true })).toHaveAttribute(
    'aria-valuetext',
    '2 cans of 8, low',
  );
  await syncNow(a);

  // Phone B connects second and takes the server's pantry (its own sample data had 3 cans).
  await connect(
    b,
    'Phone B',
    { code, password: 'kims-own-password' },
    { dialog: 'Use the pantry on the server?', button: 'Use the server’s' },
  );
  await expect(syncRegion(b)).toContainText('signed in as Kim');
  await goTo(b, 'Inventory');
  await expect(b.getByRole('slider', { name: 'Black beans', exact: true })).toHaveAttribute(
    'aria-valuetext',
    '2 cans of 8, low',
  );
  await goTo(b, 'List');
  await expect(b.getByRole('region', { name: 'Costco' }).getByText('Black beans', { exact: true })).toBeVisible();

  // A delete on B reaches A.
  await b.getByRole('button', { name: 'Dish soap' }).click();
  await b.getByRole('dialog', { name: 'Dish soap' }).getByRole('button', { name: 'Remove' }).click();
  await expect(b.getByText('Dish soap')).toHaveCount(0);
  await syncNow(b);
  await syncNow(a);
  await goTo(a, 'List');
  await expect(a.getByRole('checkbox', { name: /Black beans/ })).toBeVisible();
  await expect(a.getByText('Dish soap')).toHaveCount(0);

  // Kim adds something; A sees who did.
  await goTo(b, 'List');
  await b.getByRole('textbox', { name: 'Add to list' }).fill('Paper towels');
  await b.getByRole('textbox', { name: 'Add to list' }).press('Enter');
  await expect(b.getByRole('button', { name: /^Paper towels/ })).toBeVisible();
  await syncNow(b);
  await syncNow(a);
  await expect(syncRegion(a).getByRole('button', { name: 'Kim, manage' })).toBeVisible();
  await goTo(a, 'List');
  await expect(a.getByText('Added by Kim')).toBeVisible();

  // A goes offline, keeps working, and catches up on reconnect.
  await goTo(a, 'Inventory');
  await a.context().setOffline(true);
  await tapBar(a, 'Milk', 'right'); // 1 -> 2 gal
  await expect(a.getByRole('slider', { name: 'Milk', exact: true })).toHaveAttribute('aria-valuetext', '2 gal of 2');
  await goTo(a, 'Settings');
  await syncRegion(a).getByRole('button', { name: 'Sync now' }).click();
  await expect(status(a)).toContainText('Offline');
  await expect(status(a)).toContainText('waiting');
  await a.context().setOffline(false);
  await syncNow(a);

  await syncNow(b);
  await goTo(b, 'Inventory');
  await expect(b.getByRole('slider', { name: 'Milk', exact: true })).toHaveAttribute('aria-valuetext', '2 gal of 2');

  await a.context().close();
  await b.context().close();
});

// Family recipes step 4 (docs/FAMILY_PLAN.md): a second household, started from a code,
// sees a recipe the first one shares, checked against its own pantry, and accepts a copy.
test('another household sees a shared recipe and accepts a copy', async ({ browser, baseURL }) => {
  // The owner again, on a new phone (the household from the first test).
  const home = await newPhone(browser, baseURL!);
  await connect(
    home,
    'Owner tablet',
    { name: 'Owner', password: PASSWORD },
    { dialog: 'Use the pantry on the server?', button: 'Use the server’s' },
  );
  await expect(syncRegion(home)).toContainText('Home');

  // The owner invites a household.
  await syncRegion(home).getByRole('button', { name: 'Invite a household' }).click();
  const invite = home.getByRole('dialog', { name: 'Code for a new household' });
  const code = (await invite.getByText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/).textContent())!;
  await invite.getByRole('button', { name: 'Done' }).click();

  // Sam starts his own household from it, on his phone's sample pantry.
  const sam = await newPhone(browser, baseURL!);
  await goTo(sam, 'Settings');
  const region = syncRegion(sam);
  await region.getByRole('button', { name: 'I have a code' }).click();
  await region.getByLabel('Invite or sign-in code').fill(code);
  await region.getByRole('button', { name: 'Next' }).click();
  await expect(region).toContainText('This code starts your own household');
  await region.getByLabel('Your name').fill('Sam');
  await region.getByLabel('Name for your household').fill('Sam’s apartment');
  await region.getByLabel('Choose a password').fill('sams-own-password');
  await region.getByLabel('Name for this device').fill('Sam’s phone');
  await region.getByRole('button', { name: 'Start my household' }).click();
  await sam.getByRole('dialog', { name: 'Start your pantry' }).getByRole('button', { name: 'Start' }).click();
  await expect(status(sam)).toHaveText('Synced just now');
  await expect(syncRegion(sam)).toContainText('Sam’s apartment');

  // Separate pantries: the owner's Black beans are at 2 (first test); Sam's sample has 3.
  await goTo(sam, 'Inventory');
  await expect(sam.getByRole('slider', { name: 'Black beans', exact: true })).toHaveAttribute(
    'aria-valuetext',
    '3 cans of 8',
  );
  // Sam is out of chicken thighs; the owner has 1 lb.
  await tapBar(sam, 'Chicken thighs', 'left');
  await expect(sam.getByRole('slider', { name: 'Chicken thighs', exact: true })).toHaveAttribute(
    'aria-valuetext',
    '0 lb of 4, out',
  );
  await syncNow(sam);

  // Nothing is offered until the owner switches sharing on.
  await goTo(sam, 'Recipes');
  await expect(sam.getByRole('heading', { level: 1, name: 'Recipes' })).toBeVisible();
  await expect(sam.getByRole('region', { name: /^Shared with you/ })).toHaveCount(0);

  // The owner shares Chicken tacos.
  await goTo(home, 'Recipes');
  await home.getByRole('link', { name: /^Chicken tacos/ }).click();
  await expect(home.getByRole('heading', { level: 1, name: 'Chicken tacos' })).toBeVisible();
  // Saved to the phone's database first, then shown ticked: click, then wait for it.
  const share = home.getByRole('checkbox', { name: 'Share with family' });
  await share.click();
  await expect(share).toBeChecked();
  await syncNow(home);

  // Sam sees the offer, checked against his pantry (chicken is missing for him).
  await syncNow(sam);
  await goTo(sam, 'Recipes');
  const shared = sam.getByRole('region', { name: /^Shared with you/ });
  const offer = shared.getByRole('link', { name: /^Chicken tacos/ });
  await expect(offer).toContainText('from Home');
  await expect(offer).toContainText('Missing: chicken thighs, small tortillas, shredded cheese, onion');

  // Read-only, then Accept: his own copy (named apart from his sample Chicken tacos).
  await offer.click();
  await expect(sam.getByText('Shared by Home')).toBeVisible();
  await expect(sam.getByRole('link', { name: 'Edit' })).toHaveCount(0);
  await sam.getByRole('button', { name: 'Accept: add to my recipes' }).click();
  await expect(sam.getByRole('heading', { level: 1, name: 'Chicken tacos (from Home)' })).toBeVisible();
  await expect(sam.getByText(/Accepted from Home: this copy is yours to change./)).toBeVisible();
  await expect(sam.getByRole('link', { name: 'Chicken thighs' })).toBeVisible(); // linked to his own item
  await expect(sam.getByRole('link', { name: 'Edit' })).toBeVisible();

  // Accepted: it leaves "Shared with you"; his copy syncs to his household only.
  await goTo(sam, 'Recipes');
  await expect(sam.getByRole('link', { name: /^Chicken tacos \(from Home\)/ })).toBeVisible();
  await expect(sam.getByRole('region', { name: /^Shared with you/ })).toHaveCount(0);
  await syncNow(sam);
  await syncNow(home);
  await goTo(home, 'Recipes');
  await expect(home.getByRole('link', { name: /^Chicken tacos/ })).toHaveCount(1);
  await expect(home.getByRole('region', { name: /^Shared with you/ })).toHaveCount(0); // Sam shared nothing

  await home.context().close();
  await sam.context().close();
});
