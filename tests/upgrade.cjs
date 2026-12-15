// Exercise a real unpacked upgrade in a disposable Chromium profile.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-upgrade-'));
const dir = path.join(root, 'extension');
const profile = path.join(root, 'profile');
async function run(check) {
  const browser = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', executablePath: process.env.CHROMIUM_PATH,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--disable-extensions-except=' + dir, '--load-extension=' + dir]
  });
  try {
    const worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
    await check(worker);
  } finally {
    await browser.close();
  }
}

(async () => {
  execFileSync('unzip', ['-q', path.resolve(__dirname, '../dist/watchsomuch-magnet-qbittorrent-1.5.0.zip'), '-d', dir]);
  let before;
  await run(async worker => {
    before = await worker.evaluate(async () => {
      const settings = await saveSettings({
        clients: [
          { id: 'home', apiKey: 'fixture', serverUrls: ['https://home.example.org'],
            folderRules: [{ id: 'tv', match: 'tag', value: 'tv', savePath: '/temp', movePath: '/tv' }] },
          { id: 'nas', authMode: 'password', username: 'test', password: 'fixture',
            serverUrls: ['https://nas.example.org'], autoMoveCompleted: false }
        ],
        lastClientId: 'nas', interceptAllSites: true, askBeforeAdding: false
      });
      const aria2 = { address: 'https://downloads.example.org', key: 'fixture' };
      await chrome.storage.local.set({ aria2 });
      return { id: chrome.runtime.id, settings, aria2 };
    });
  });

  fs.rmSync(dir, { recursive: true });
  fs.cpSync(path.resolve(__dirname, '../extension'), dir, { recursive: true });
  const file = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  // Force an upgrade even when the source matches the latest release.
  if (manifest.version === '1.5.0') manifest.version = '1.5.0.1';
  fs.writeFileSync(file, JSON.stringify(manifest));
  await run(async worker => {
    const after = await worker.evaluate(async () => ({
      id: chrome.runtime.id, version: chrome.runtime.getManifest().version,
      stored: await chrome.storage.local.get(['settings', 'aria2']),
      settings: await getSettings()
    }));
    assert.equal(after.id, before.id);
    assert.equal(after.version, manifest.version);
    assert.deepEqual(after.stored, { settings: before.settings, aria2: before.aria2 });
    assert.deepEqual(after.settings, before.settings);
    console.log('In-place upgrade preserved both clients, folder rules, preferences and aria2-web.');
  });
})().finally(() => fs.rmSync(root, { recursive: true, force: true })).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
