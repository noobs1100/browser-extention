const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
(async () => {
  const path = require('node:path').resolve(process.argv[2] || 'extension');
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    executablePath: process.env.CHROMIUM_PATH,
    ignoreDefaultArgs: ['--disable-extensions'],
    headless: true,
    args: ['--disable-extensions-except=' + path, '--load-extension=' + path],
    viewport: null,
  });
  try {
    const worker =
      context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker', { timeout: 7000 }));
    await worker.evaluate(() => {
      self.fetch = async (url, options) => {
        if (url === 'https://downloads.example.org/api') {
          self.directRequests.push([options.headers.Authorization, JSON.parse(options.body)]);
          return Response.json('0123456789abcdef');
        }
        if (url.endsWith('/categories')) return Response.json({ movies: {}, tv: {} });
        if (url.endsWith('/add')) {
          self.submitted = Object.fromEntries(options.body.entries());
          return new Response('Ok.');
        }
        return new Response('v5.2.0');
      };
    });
    const url = worker.url().replace('background.js', '');
    const p = await context.newPage();
    p.setDefaultTimeout(4000);
    p.on('pageerror', (e) => {
      throw e;
    });
    const el = (x) => p.locator(x);
    const click = (x) => el(x).click();
    const field = (x) => el('.client-card:visible [data-field=' + x + ']').first();
    async function fits() {
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), p.url());
    }
    // A tab has a preset viewport and cannot catch toolbar auto-sizing bugs.
    async function checkToolbar(configured) {
      await worker.evaluate(() => chrome.action.openPopup());
      await p.waitForFunction((ready) => {
        const popup = chrome.extension.getViews({ type: 'popup' })[0];
        const doc = popup?.document;
        return doc?.getElementById('state-pill')?.textContent === (ready ? 'Configured' : 'Setup needed')
          && popup.innerWidth >= 320 && doc.documentElement.scrollWidth <= popup.innerWidth;
      }, configured);
      const layout = await p.evaluate(() => {
        const popup = chrome.extension.getViews({ type: 'popup' })[0];
        const doc = popup.document;
        const title = doc.querySelector('h1').getBoundingClientRect();
        const badge = doc.querySelector('#state-pill').getBoundingClientRect();
        const servers = doc.querySelectorAll('.client-row button').length;
        popup.close();
        return { separate: title.right <= badge.left || title.bottom <= badge.top, servers };
      });
      assert(layout.separate, 'Toolbar title and status badge overlap');
      assert.equal(layout.servers, configured ? 2 : 0);
      await p.waitForFunction(() => chrome.extension.getViews({ type: 'popup' }).length === 0);
    }
    await p.goto(url + 'options.html');
    await checkToolbar(false);
    await p.setViewportSize({ width: 320, height: 650 });
    await field('serverUrls').waitFor();
    await fits();
    await field('serverUrls').fill('http://127.0.0.1:1');
    await field('authMode').selectOption('none');
    await click('[data-action=test]');
    await p.getByText('Connected.', { exact: true }).waitFor();
    await click('[data-page=folders]');
    await fits();
    await field('savePath').fill('/movies');
    await field('movePath').fill('/done');
    await click('.rules summary');
    await click('[data-action=add-rule]');
    await click('#save');
    assert.equal(await p.evaluate(() => document.activeElement.dataset.field), 'value');
    await field('value').fill('movies');
    await el('.rule-row [data-field=savePath]').fill('/rule');
    await click('[data-page=connection]');
    await click('#add-client');
    await field('name').fill('Backup');
    await field('serverUrls').fill('http://127.0.0.1:2');
    await field('authMode').selectOption('none');
    await click('[data-page=folders]');
    assert.equal(await el('#path-options option').count(), 0);
    await click('[data-page=behavior]');
    await fits();
    await click('#save');
    await p.getByText('Settings saved', { exact: true }).waitFor();
    await p.reload();
    await el('#client-picker option').nth(1).waitFor({ state: 'attached' });
    await click('[data-page=folders]');
    assert.equal(await field('savePath').inputValue(), '/movies');
    await click('[data-page=queue]');
    await fits();
    await checkToolbar(true);
    await p.goto(url + 'popup.html');
    await el('.client-row button').nth(1).waitFor();
    await fits();
    await p.goto(url + 'options.html#aria');
    await el('#address').fill('https://downloads.example.org');
    await el('#key').fill('test-key');
    await el('#default-folder').fill('Archives');
    await el('#folders').fill('Media/Shows');
    await click('#aria [type=submit]');
    await p.getByText('aria2-web saved.').waitFor();
    await fits();
    await p.reload();
    await el('#forget').waitFor();
    assert.equal(await el('#key').inputValue(), 'test-key');
    await worker.evaluate(async () => {
      self.directRequests = [];
      await directClick({ menuItemId: 'direct', linkUrl: 'https://example.org/a.zip' });
      await directClick({ menuItemId: 'folder:Media/Shows', linkUrl: 'http://example.org/b.zip' });
    });
    await p.goto(url + 'popup.html');
    await click('#direct > summary');
    assert.equal(await el('#folder').inputValue(), 'Archives');
    await el('#file-url').fill('https://example.org/test.zip');
    await el('#folder').fill('Manual');
    await click('#download [type=submit]');
    await p.getByText('Added to aria2-web.').waitFor();
    assert.deepEqual(await worker.evaluate(() => self.directRequests), [
      ['Bearer test-key', { action: 'add', url: 'https://example.org/a.zip', folder: 'Archives' }],
      ['Bearer test-key', { action: 'add', url: 'http://example.org/b.zip', folder: 'Media/Shows' }],
      ['Bearer test-key', { action: 'add', url: 'https://example.org/test.zip', folder: 'Manual' }]
    ]);
    await fits();
    console.log('settings, validation, server switching, save/reload, popup passed');
    await context.route('https://watchsomuch.to/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<meta name="viewport" content="width=device-width"><a href="magnet:?xt=urn:btih:0123456789012345678901234567890123456789&dn=Test">Magnet</a>',
      }),
    );
    await p.goto('https://watchsomuch.to/movie/fixture');
    await click('a');
    await el('.wsm2qb-client').first().click();
    await el('[data-role=path]').waitFor();
    assert.equal(await el('[data-role=path]').inputValue(), '/rule');
    await el('[data-role=path]').fill('/manual');
    await click('.wsm2qb-extra summary');
    await el('[data-role=tags]').fill('test');
    assert.equal(await el('[data-role=path]').inputValue(), '/manual');
    await click('[data-type=tv]');
    assert.equal(await el('[data-role=storage]').inputValue(), 'tv');
    for (const width of [320, 390, 768, 1280]) {
      await p.setViewportSize({ width, height: 680 });
      await fits();
      assert(await el('.wsm2qb-foot').evaluate((f) => f.scrollWidth <= f.clientWidth));
    }
    await click('[data-action=back]');
    await el('.wsm2qb-client').nth(1).click();
    await click('[data-action=submit]');
    await p.getByText('Torrent added', { exact: true }).waitFor();
    assert.equal(await worker.evaluate(() => self.submitted.category), 'movies');
    await p.keyboard.press('Escape');
    await el('.wsm2qb-dialog').waitFor({ state: 'hidden' });
    console.log(
      'magnet picker, rule and manual override, type, footer, change server and escape passed',
    );
  } finally {
    await context.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
