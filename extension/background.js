/*
 * Service worker: qBittorrent WebUI client, torrent adding and the
 * "move when finished" watcher.
 */
'use strict';

importScripts('lib/config.js', 'lib/magnet.js');

const Config = self.Magnet2QBConfig;
const Magnet = self.Magnet2QBMagnet;

const SETTINGS_KEY = 'settings';
const PENDING_KEY = 'pendingMoves';
const HISTORY_KEY = 'moveHistory';
const ALARM_NAME = 'wsm2qb-check-moves';
const MAX_MOVE_ATTEMPTS = 12;
const MISSING_TORRENT_GRACE_MS = 15 * 60 * 1000;

let queue = Promise.resolve();

/* Serialize storage read/modify/write so a burst of adds cannot clobber. */
function serialized(task) {
  const run = queue.then(task, task);
  queue = run.catch(function () {});
  return run;
}

async function getSettings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return Config.normalizeSettings(stored[SETTINGS_KEY]);
}

async function saveSettings(raw) {
  const settings = Config.normalizeSettings(raw);
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  await ensureAlarm(settings);
  return settings;
}

async function getPending() {
  const stored = await chrome.storage.local.get(PENDING_KEY);
  return Array.isArray(stored[PENDING_KEY]) ? stored[PENDING_KEY] : [];
}

async function setPending(items) {
  await chrome.storage.local.set({ [PENDING_KEY]: items });
  await updateBadge(items);
}

async function addHistory(entry) {
  const stored = await chrome.storage.local.get(HISTORY_KEY);
  const list = Array.isArray(stored[HISTORY_KEY]) ? stored[HISTORY_KEY] : [];
  list.unshift(entry);
  await chrome.storage.local.set({ [HISTORY_KEY]: list.slice(0, 50) });
}

async function updateBadge(items) {
  try {
    const count = items.length;
    await chrome.action.setBadgeText({ text: count ? String(count) : '' });
    await chrome.action.setBadgeBackgroundColor({ color: '#4f46e5' });
    if (chrome.action.setBadgeTextColor) {
      const result = chrome.action.setBadgeTextColor({ color: '#ffffff' });
      if (result && typeof result.catch === 'function') await result.catch(function () {});
    }
  } catch (error) {
    /* A badge failure must never break adding or moving torrents. */
  }
}

async function ensureAlarm(settings) {
  try {
    if (settings && !settings.autoMoveCompleted) {
      await chrome.alarms.clear(ALARM_NAME);
      return;
    }
    const existing = await chrome.alarms.get(ALARM_NAME);
    if (!existing) {
      await chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
    }
  } catch (error) {
    /* Alarms are best-effort; settings still save. */
  }
}

/* ------------------------------------------------------------------ */
/* qBittorrent client                                                  */
/* ------------------------------------------------------------------ */

class QbError extends Error {
  constructor(message, code, detail) {
    super(message);
    this.name = 'QbError';
    this.code = code || 'qb_error';
    this.detail = detail || '';
  }
}

function baseHeaders(settings) {
  const headers = { Accept: 'application/json, text/plain, */*' };
  if (settings.authMode === 'api') {
    headers.Authorization = 'Bearer ' + settings.apiKey;
  }
  return headers;
}

async function readError(response) {
  try {
    const text = await response.text();
    return text.trim().slice(0, 300);
  } catch (error) {
    return '';
  }
}

async function login(settings) {
  if (settings.authMode !== 'password') return;

  let response;
  try {
    response = await fetch(settings.serverUrl + '/api/v2/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        username: settings.username,
        password: settings.password
      }).toString(),
      credentials: 'include',
      cache: 'no-store'
    });
  } catch (error) {
    throw new QbError(networkMessage(settings, error), 'network');
  }

  const body = await readError(response);

  if (response.status === 403) {
    throw new QbError(
      'qBittorrent refused the login (403). Too many failed attempts, or the request was blocked. Wait a few minutes, then try again.',
      'banned',
      body
    );
  }
  if (!response.ok || !/^ok/i.test(body)) {
    throw new QbError(
      'qBittorrent rejected the username or password.',
      'auth',
      body
    );
  }
}

function networkMessage(settings, error) {
  return (
    'Could not reach ' + (settings.serverUrl || 'the qBittorrent server') +
    '. Check the WebUI address and port, make sure qBittorrent is running, and ' +
    'that this device can reach it (LAN or VPN).' +
    (error && error.message ? ' (' + error.message + ')' : '')
  );
}

async function request(settings, path, options) {
  const opts = options || {};
  const method = opts.method || 'GET';
  const headers = Object.assign(baseHeaders(settings), opts.headers || {});

  const send = function () {
    return fetch(settings.serverUrl + path, {
      method: method,
      headers: headers,
      body: opts.body == null ? undefined : opts.body,
      credentials: 'include',
      cache: 'no-store',
      redirect: 'follow'
    });
  };

  let response;
  try {
    response = await send();
  } catch (error) {
    throw new QbError(networkMessage(settings, error), 'network');
  }

  if (settings.authMode === 'password' && (response.status === 401 || response.status === 403)) {
    await login(settings);
    try {
      response = await send();
    } catch (error) {
      throw new QbError(networkMessage(settings, error), 'network');
    }
  }

  if (response.status === 401) {
    throw new QbError(
      settings.authMode === 'api'
        ? 'qBittorrent rejected the API key. Create a new key under Options → WebUI → API keys, then paste it here.'
        : 'qBittorrent says you are not logged in. Check the username and password.',
      'auth',
      await readError(response)
    );
  }

  if (response.status === 403) {
    throw new QbError(
      'qBittorrent blocked the request (403). If you use a username and password, try an API key instead (qBittorrent 5.2+).',
      'forbidden',
      await readError(response)
    );
  }

  if (!response.ok) {
    throw new QbError(
      'qBittorrent returned HTTP ' + response.status + ' for ' + path + '.',
      'http',
      await readError(response)
    );
  }

  return response;
}

async function requestJson(settings, path) {
  const response = await request(settings, path);
  const text = await response.text();
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new QbError('qBittorrent returned an unexpected response.', 'parse', text.slice(0, 200));
  }
}

async function getCategories(settings) {
  const data = await requestJson(settings, '/api/v2/torrents/categories');
  if (!data || typeof data !== 'object') return [];
  return Object.keys(data).map(function (name) {
    const value = data[name] || {};
    return {
      name: name,
      savePath: value.savePath || '',
      downloadPath: value.downloadPath || ''
    };
  }).sort(function (a, b) {
    return a.name.localeCompare(b.name);
  });
}

async function ensureCategory(settings, name, savePath) {
  if (!name) return;
  const categories = await getCategories(settings);
  if (categories.some(function (item) { return item.name === name; })) return;

  const form = new FormData();
  form.append('category', name);
  if (savePath) form.append('savePath', savePath);
  const response = await request(settings, '/api/v2/torrents/createCategory', {
    method: 'POST',
    body: form
  });
  const body = await readError(response);
  if (/conflict|already exists/i.test(body)) return;
  if (/fails/i.test(body)) {
    throw new QbError('Could not create the qBittorrent category "' + name + '".', 'category', body);
  }
}

async function testConnection(rawSettings) {
  const settings = Config.normalizeSettings(rawSettings);
  if (!Config.isHttpUrl(settings.serverUrl)) {
    throw new QbError('Enter the full qBittorrent WebUI address, for example http://192.168.1.10:8080.', 'config');
  }

  const versionResponse = await request(settings, '/api/v2/app/version');
  const version = (await versionResponse.text()).trim();

  let apiVersion = '';
  try {
    const apiResponse = await request(settings, '/api/v2/app/webapiVersion');
    apiVersion = (await apiResponse.text()).trim();
  } catch (error) {
    apiVersion = '';
  }

  let defaultSavePath = '';
  try {
    const pathResponse = await request(settings, '/api/v2/app/defaultSavePath');
    defaultSavePath = (await pathResponse.text()).trim();
  } catch (error) {
    defaultSavePath = '';
  }

  let categories = [];
  try {
    categories = await getCategories(settings);
  } catch (error) {
    categories = [];
  }

  return {
    version: version || 'unknown',
    apiVersion: apiVersion || 'unknown',
    defaultSavePath: defaultSavePath,
    categories: categories
  };
}

async function addTorrent(settings, payload) {
  const magnet = Magnet.parseMagnet(payload.magnet);
  if (!magnet || !magnet.infoHash) {
    throw new QbError('That link is not a valid magnet link (missing infohash).', 'magnet');
  }

  const savePath = String(payload.savePath || '').trim();
  const category = String(payload.category || '').trim();
  const paused = !!payload.paused;

  if (category) {
    await ensureCategory(settings, category, savePath);
  }

  const form = new FormData();
  form.append('urls', magnet.uri);
  if (savePath) {
    form.append('savepath', savePath);
    form.append('autoTMM', 'false');
  }
  if (category) form.append('category', category);
  if (settings.tags) form.append('tags', settings.tags);
  form.append('paused', paused ? 'true' : 'false');
  form.append('stopped', paused ? 'true' : 'false');

  const response = await request(settings, '/api/v2/torrents/add', {
    method: 'POST',
    body: form
  });
  const body = await readError(response);
  if (/fails/i.test(body)) {
    throw new QbError(
      'qBittorrent did not accept the torrent. Check the save path and category, then try again.',
      'add',
      body
    );
  }

  return {
    hash: magnet.infoHash,
    name: magnet.name || payload.name || '',
    savePath: savePath,
    category: category,
    paused: paused
  };
}

async function setLocation(settings, hash, location) {
  const form = new FormData();
  form.append('hashes', hash);
  form.append('location', location);
  const response = await request(settings, '/api/v2/torrents/setLocation', {
    method: 'POST',
    body: form
  });
  const body = await readError(response);
  if (/fails/i.test(body)) {
    throw new QbError('qBittorrent could not move the finished torrent.', 'move', body);
  }
}

/* ------------------------------------------------------------------ */
/* Finished-torrent watcher                                            */
/* ------------------------------------------------------------------ */

function isFinished(torrent) {
  if (!torrent) return false;
  if (typeof torrent.amount_left === 'number' && typeof torrent.size === 'number') {
    if (torrent.size > 0 && torrent.amount_left === 0) return true;
  }
  return typeof torrent.progress === 'number' && torrent.progress >= 0.9999;
}

function pathLooksInside(savePath, target) {
  if (!savePath || !target) return false;
  const normalize = function (value) {
    return String(value).replace(/\\/g, '/').replace(/\/+$/, '');
  };
  const parent = normalize(target);
  const actual = normalize(savePath);
  return actual === parent || actual.indexOf(parent + '/') === 0;
}

async function checkMoves() {
  return serialized(async function () {
    const settings = await getSettings();
    const pending = await getPending();
    if (!settings.autoMoveCompleted || !pending.length || !Config.isConfigured(settings)) {
      if (!settings.autoMoveCompleted) await updateBadge([]);
      return { checked: 0, moved: 0, pending: pending.length };
    }

    const mine = pending.filter(function (item) {
      return item.serverUrl === settings.serverUrl;
    });
    const others = pending.filter(function (item) {
      return item.serverUrl !== settings.serverUrl;
    });

    if (!mine.length) {
      await setPending(others);
      return { checked: 0, moved: 0, pending: others.length };
    }

    const hashes = mine.map(function (item) { return item.hash; });
    let torrents;
    try {
      const data = await requestJson(
        settings,
        '/api/v2/torrents/info?hashes=' + encodeURIComponent(hashes.join('|'))
      );
      torrents = Array.isArray(data) ? data : [];
    } catch (error) {
      return { checked: 0, moved: 0, pending: pending.length, error: error.message };
    }

    const byHash = new Map();
    torrents.forEach(function (torrent) {
      if (torrent && torrent.hash) byHash.set(String(torrent.hash).toLowerCase(), torrent);
    });

    const remaining = [];
    const now = Date.now();
    let moved = 0;

    for (const item of mine) {
      const torrent = byHash.get(String(item.hash).toLowerCase());

      if (!torrent) {
        const age = now - (item.addedAt || 0);
        if (age < MISSING_TORRENT_GRACE_MS || (item.attempts || 0) < MAX_MOVE_ATTEMPTS) {
          remaining.push(Object.assign({}, item, {
            attempts: (item.attempts || 0) + 1
          }));
        } else {
          await addHistory({
            hash: item.hash,
            name: item.name,
            to: item.to,
            at: now,
            ok: false,
            error: 'Torrent disappeared from qBittorrent before it finished.'
          });
        }
        continue;
      }

      if (pathLooksInside(torrent.save_path, item.to)) {
        moved += 1;
        await addHistory({
          hash: item.hash,
          name: item.name || torrent.name,
          to: item.to,
          at: now,
          ok: true,
          alreadyThere: true
        });
        continue;
      }

      if (!isFinished(torrent)) {
        remaining.push(item);
        continue;
      }

      try {
        await setLocation(settings, item.hash, item.to);
        moved += 1;
        await addHistory({
          hash: item.hash,
          name: item.name || torrent.name,
          to: item.to,
          at: now,
          ok: true
        });
      } catch (error) {
        const attempts = (item.attempts || 0) + 1;
        if (attempts >= MAX_MOVE_ATTEMPTS) {
          await addHistory({
            hash: item.hash,
            name: item.name || torrent.name,
            to: item.to,
            at: now,
            ok: false,
            error: error.message
          });
        } else {
          remaining.push(Object.assign({}, item, {
            attempts: attempts,
            lastError: error.message
          }));
        }
      }
    }

    await setPending(others.concat(remaining));
    return { checked: mine.length, moved: moved, pending: others.length + remaining.length };
  });
}

function moveStorageFor(settings, storageId) {
  const storage = Config.storageById(settings, storageId);
  return storage && storage.movePath ? storage.movePath : '';
}

async function scheduleMove(settings, result, storageId) {
  const location = moveStorageFor(settings, storageId);
  if (!location || !result.hash || !settings.autoMoveCompleted) return false;

  try {
    await serialized(async function () {
      const pending = await getPending();
      const filtered = pending.filter(function (item) {
        return !(item.hash === result.hash && item.serverUrl === settings.serverUrl);
      });
      filtered.push({
        hash: result.hash,
        name: result.name,
        to: location,
        serverUrl: settings.serverUrl,
        addedAt: Date.now(),
        attempts: 0
      });
      await setPending(filtered);
    });
    await chrome.alarms.create(ALARM_NAME, { delayInMinutes: 1, periodInMinutes: 1 });
    return true;
  } catch (error) {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Messages                                                            */
/* ------------------------------------------------------------------ */

function cleanText(value, max) {
  return String(value == null ? '' : value).replace(/[\r\n\t]/g, ' ').trim().slice(0, max || 500);
}

function isExtensionPage(sender) {
  const base = chrome.runtime.getURL('');
  return !!(sender && typeof sender.url === 'string' && sender.url.indexOf(base) === 0);
}

function requireExtensionPage(sender) {
  if (!isExtensionPage(sender)) {
    throw new QbError('This action is only allowed from the extension settings page.', 'forbidden');
  }
}

async function handleMessage(message, sender) {
  const type = message && message.type;

  switch (type) {
    case 'settings:get': {
      requireExtensionPage(sender);
      const settings = await getSettings();
      return { settings: settings };
    }

    case 'settings:save': {
      requireExtensionPage(sender);
      const settings = await saveSettings(message.settings);
      return { settings: settings };
    }

    case 'wsm:public': {
      const settings = await getSettings();
      return { settings: Config.publicSettings(settings) };
    }

    case 'wsm:add': {
      const settings = await getSettings();
      if (!Config.isConfigured(settings)) {
        throw new QbError('qBittorrent is not configured yet.', 'config');
      }
      const payload = message.payload || {};
      const magnet = cleanText(payload.magnet, 20000);
      if (!/^magnet:\?/i.test(magnet)) {
        throw new QbError('That link is not a magnet link.', 'magnet');
      }
      const result = await addTorrent(settings, {
        magnet: magnet,
        name: cleanText(payload.name, 500),
        category: cleanText(payload.category, 300),
        savePath: cleanText(payload.savePath, 1000),
        paused: !!payload.paused
      });
      const moveScheduled = await scheduleMove(settings, result, payload.storageId);
      return { result: result, moveScheduled: moveScheduled };
    }

    case 'wsm:categories': {
      const settings = await getSettings();
      if (!Config.isConfigured(settings)) return { categories: [] };
      try {
        return { categories: await getCategories(settings) };
      } catch (error) {
        return { categories: [], error: error.message };
      }
    }

    case 'wsm:openOptions': {
      await chrome.runtime.openOptionsPage();
      return { ok: true };
    }

    case 'wsm:openServer': {
      const settings = await getSettings();
      if (Config.isHttpUrl(settings.serverUrl)) {
        await chrome.tabs.create({ url: settings.serverUrl });
      }
      return { ok: true };
    }

    case 'qb:test': {
      const override = isExtensionPage(sender) ? message.settings : null;
      const settings = override ? Config.normalizeSettings(override) : await getSettings();
      return { result: await testConnection(settings) };
    }

    case 'status:get': {
      requireExtensionPage(sender);
      const settings = await getSettings();
      const pending = await getPending();
      const stored = await chrome.storage.local.get(HISTORY_KEY);
      return {
        pending: pending,
        history: Array.isArray(stored[HISTORY_KEY]) ? stored[HISTORY_KEY].slice(0, 10) : [],
        configured: Config.isConfigured(settings),
        settings: Config.publicSettings(settings)
      };
    }

    case 'moves:check': {
      requireExtensionPage(sender);
      return { result: await checkMoves() };
    }

    case 'moves:trigger': {
      const settings = await getSettings();
      if (!settings.autoMoveCompleted || !Config.isConfigured(settings)) {
        return { result: { checked: 0, moved: 0, pending: 0 } };
      }
      return { result: await checkMoves() };
    }

    case 'moves:clear': {
      requireExtensionPage(sender);
      await setPending([]);
      return { ok: true };
    }

    default:
      throw new QbError('Unknown message: ' + type, 'unknown');
  }
}

chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  handleMessage(message, sender).then(function (data) {
    sendResponse(Object.assign({ ok: true }, data));
  }).catch(function (error) {
    sendResponse({
      ok: false,
      error: error && error.message ? error.message : String(error),
      code: error && error.code ? error.code : 'error',
      detail: error && error.detail ? error.detail : ''
    });
  });
  return true;
});

/* ------------------------------------------------------------------ */
/* Lifecycle                                                           */
/* ------------------------------------------------------------------ */

chrome.runtime.onInstalled.addListener(function () {
  getSettings().then(ensureAlarm).catch(function () {});
  getPending().then(updateBadge).catch(function () {});
});

chrome.runtime.onStartup.addListener(function () {
  getSettings().then(ensureAlarm).catch(function () {});
  getPending().then(updateBadge).catch(function () {});
});

chrome.alarms.onAlarm.addListener(function (alarm) {
  if (alarm.name === ALARM_NAME) {
    checkMoves().catch(function () {});
  }
});

chrome.storage.onChanged.addListener(function (changes, area) {
  if (area === 'local' && changes[SETTINGS_KEY]) {
    ensureAlarm(Config.normalizeSettings(changes[SETTINGS_KEY].newValue)).catch(function () {});
  }
});
