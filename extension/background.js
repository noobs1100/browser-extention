/*
 * Service worker: qBittorrent WebUI clients, torrent adding and the
 * "move when finished" watcher.
 *
 * Settings hold a list of qBittorrent clients. Every add, category lookup and
 * finished-download move is scoped to one client, so several qBittorrent
 * servers can be used from the same browser profile.
 */
'use strict';

importScripts('lib/config.js', 'lib/magnet.js', 'lib/aria.js', 'lib/jobs.js');

const Config = self.Magnet2QBConfig;
const Magnet = self.Magnet2QBMagnet;

const SETTINGS_KEY = 'settings';
const PENDING_KEY = 'pendingMoves';
const HISTORY_KEY = 'moveHistory';
const ACTIVE_SERVER_KEY = 'activeServers';
const ALARM_NAME = 'wsm2qb-check-moves';
const MAX_MOVE_ATTEMPTS = 12;
const MISSING_TORRENT_GRACE_MS = 15 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10000;

let queue = Promise.resolve();
let activeServersCache = null;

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

async function rememberLastClient(clientId) {
  if (!clientId) return;
  await serialized(async function () {
    const settings = await getSettings();
    if (settings.lastClientId === clientId) return;
    settings.lastClientId = clientId;
    await saveSettings(settings);
  });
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
    const autoMove = settings && settings.clients
      ? settings.clients.some(function (client) { return client.autoMoveCompleted; })
      : !!(settings && settings.autoMoveCompleted);
    if (!autoMove) {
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
/* Client lookup and server address failover                          */
/* ------------------------------------------------------------------ */

/*
 * The requested client, then the last used one, then the first configured
 * client. Falls back to the first client so callers can report a useful
 * "not configured" error instead of throwing about an unknown id.
 */
function findClient(settings, id) {
  const clients = settings.clients;
  if (id) {
    const requested = clients.find(function (client) { return client.id === id; });
    if (requested) return requested;
  }
  const last = clients.find(function (client) { return client.id === settings.lastClientId; });
  if (last && Config.isClientConfigured(last)) return last;
  return clients.find(Config.isClientConfigured) || clients[0] || null;
}

function serverKey(client) {
  return client.id + '\n' + client.serverUrls.join('\n');
}

async function getActiveServers() {
  if (activeServersCache) return activeServersCache;
  try {
    const stored = await chrome.storage.local.get(ACTIVE_SERVER_KEY);
    const value = stored[ACTIVE_SERVER_KEY];
    /* Older versions stored a single {key, url} record; ignore that shape. */
    activeServersCache = value && typeof value === 'object' && !Array.isArray(value) && !value.url
      ? value
      : {};
  } catch (error) {
    activeServersCache = {};
  }
  return activeServersCache;
}

async function rememberActiveServer(client, url) {
  const map = await getActiveServers();
  const key = serverKey(client);
  const current = map[client.id];
  if (current && current.key === key && current.url === url) return;
  map[client.id] = { key: key, url: url };
  try {
    await chrome.storage.local.set({ [ACTIVE_SERVER_KEY]: map });
  } catch (error) {
    /* Remembering the working address is only an optimization. */
  }
}

/*
 * Try the address that worked last time first, then the rest of the list.
 * The remembered address is ignored when the user changes the list.
 */
async function orderedServers(client) {
  const addresses = Config.clientAddresses(client);
  const map = await getActiveServers();
  const cached = map[client.id];
  if (cached && cached.key === serverKey(client) && addresses.indexOf(cached.url) !== -1) {
    return [cached.url].concat(addresses.filter(function (item) {
      return item !== cached.url;
    }));
  }
  return addresses;
}

async function activeServerUrl(client) {
  if (!client) return '';
  const order = await orderedServers(client);
  return order[0] || '';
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

function baseHeaders(client) {
  const headers = { Accept: 'application/json, text/plain, */*' };
  if (client.authMode === 'api') {
    headers.Authorization = 'Bearer ' + client.apiKey;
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

async function login(client) {
  if (client.authMode !== 'password') return;

  let response;
  try {
    response = await fetchWithTimeout(client.serverUrl + '/api/v2/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        username: client.username,
        password: client.password
      }).toString(),
      credentials: 'include',
      cache: 'no-store'
    });
  } catch (error) {
    throw new QbError(
      error && error.name === 'AbortError' ? timeoutMessage(client) : networkMessage(client, error),
      error && error.name === 'AbortError' ? 'timeout' : 'network'
    );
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

function networkMessage(client, error) {
  return (
    'Could not reach ' + (client.serverUrl || 'the qBittorrent server') +
    '. Check the WebUI address and port, make sure qBittorrent is running, and ' +
    'that this device can reach it (LAN or VPN).' +
    (error && error.message ? ' (' + error.message + ')' : '')
  );
}

function timeoutMessage(client) {
  return (
    'Timed out connecting to ' + (client.serverUrl || 'the qBittorrent server') +
    ' after ' + Math.round(REQUEST_TIMEOUT_MS / 1000) + ' seconds.'
  );
}

async function fetchWithTimeout(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(function () {
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, Object.assign({}, options, { signal: controller.signal }));
  } finally {
    clearTimeout(timer);
  }
}

async function requestOnce(client, base, path, options) {
  const opts = options || {};
  const scoped = Object.assign({}, client, { serverUrl: base });
  const method = opts.method || 'GET';
  const headers = Object.assign(baseHeaders(scoped), opts.headers || {});

  const send = function () {
    return fetchWithTimeout(base + path, {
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
    throw new QbError(
      error && error.name === 'AbortError' ? timeoutMessage(scoped) : networkMessage(scoped, error),
      error && error.name === 'AbortError' ? 'timeout' : 'network'
    );
  }

  if (scoped.authMode === 'password' && (response.status === 401 || response.status === 403)) {
    await login(scoped);
    try {
      response = await send();
    } catch (error) {
      throw new QbError(
        error && error.name === 'AbortError' ? timeoutMessage(scoped) : networkMessage(scoped, error),
        error && error.name === 'AbortError' ? 'timeout' : 'network'
      );
    }
  }

  if (response.status === 401) {
    throw new QbError(
      scoped.authMode === 'api'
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

function failureSummary(failure) {
  const error = failure.error || {};
  let reason = error.message || 'failed';
  if (error.code === 'network') reason = 'unreachable';
  else if (error.code === 'timeout') reason = 'timed out';
  else if (error.code === 'auth') reason = 'authentication failed';
  else if (error.code === 'forbidden') reason = 'request blocked (403)';
  return Config.serverLabel(failure.serverUrl) + ': ' + reason;
}

function allServersFailed(client, failures) {
  const summary = failures.map(failureSummary).join('; ');
  const last = failures[failures.length - 1];
  const error = last && last.error;
  const hint = error && error.code !== 'network' && error.code !== 'timeout'
    ? ' ' + error.message
    : '';
  return new QbError(
    'No configured address worked for ' + (client.name || 'qBittorrent') + '. ' + summary + hint,
    error && error.code ? error.code : 'network',
    summary
  );
}

/*
 * Try each configured address in order. A successful response also remembers
 * that address so later requests skip a dead LAN/VPN endpoint. When there is
 * only one address, its original error is returned unchanged.
 */
async function request(client, path, options) {
  const order = await orderedServers(client);
  if (!order.length) {
    throw new QbError(
      'Enter at least one full qBittorrent WebUI address, for example http://192.168.1.10:8080.',
      'config'
    );
  }

  const failures = [];
  for (const base of order) {
    try {
      const response = await requestOnce(client, base, path, options);
      await rememberActiveServer(client, base);
      response.__wsmServerUrl = base;
      response.__wsmTriedServers = failures;
      return response;
    } catch (error) {
      failures.push({ serverUrl: base, error: error });
    }
  }

  if (failures.length === 1) throw failures[0].error;
  throw allServersFailed(client, failures);
}

async function requestJson(client, path) {
  const response = await request(client, path);
  const text = await response.text();
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new QbError('qBittorrent returned an unexpected response.', 'parse', text.slice(0, 200));
  }
}

async function getCategories(client) {
  const data = await requestJson(client, '/api/v2/torrents/categories');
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

async function ensureCategory(client, name, savePath) {
  if (!name) return;
  const categories = await getCategories(client);
  if (categories.some(function (item) { return item.name === name; })) return;

  const form = new FormData();
  form.append('category', name);
  if (savePath) form.append('savePath', savePath);
  const response = await request(client, '/api/v2/torrents/createCategory', {
    method: 'POST',
    body: form
  });
  const body = await readError(response);
  if (/conflict|already exists/i.test(body)) return;
  if (/fails/i.test(body)) {
    throw new QbError('Could not create the qBittorrent category "' + name + '".', 'category', body);
  }
}

async function testConnection(client) {
  if (!Config.clientAddresses(client).length) {
    throw new QbError(
      'Enter at least one full qBittorrent WebUI address, for example http://192.168.1.10:8080.',
      'config'
    );
  }

  const versionResponse = await request(client, '/api/v2/app/version');
  const serverUrl = versionResponse.__wsmServerUrl || client.serverUrl;
  const tried = (versionResponse.__wsmTriedServers || []).map(function (failure) {
    return {
      serverUrl: failure.serverUrl,
      ok: false,
      error: failureSummary(failure)
    };
  });
  tried.push({ serverUrl: serverUrl, ok: true, error: '' });
  const version = (await versionResponse.text()).trim();

  let apiVersion = '';
  try {
    const apiResponse = await request(client, '/api/v2/app/webapiVersion');
    apiVersion = (await apiResponse.text()).trim();
  } catch (error) {
    apiVersion = '';
  }

  let defaultSavePath = '';
  try {
    const pathResponse = await request(client, '/api/v2/app/defaultSavePath');
    defaultSavePath = (await pathResponse.text()).trim();
  } catch (error) {
    defaultSavePath = '';
  }

  let categories = [];
  try {
    categories = await getCategories(client);
  } catch (error) {
    categories = [];
  }

  return {
    clientId: client.id,
    clientName: client.name,
    version: version || 'unknown',
    apiVersion: apiVersion || 'unknown',
    defaultSavePath: defaultSavePath,
    serverUrl: serverUrl,
    tried: tried,
    categories: categories
  };
}

const addingTorrents = new Set();
async function addTorrent(client, payload) {
  const key = client.id + ':' + Magnet.parseMagnet(payload.magnet)?.infoHash;
  if (addingTorrents.has(key)) throw new QbError('Already being added.', 'duplicate');
  addingTorrents.add(key);
  try {
    return await submitTorrent(client, payload);
  } finally {
    addingTorrents.delete(key);
  }
}

async function submitTorrent(client, payload) {
  const magnet = Magnet.parseMagnet(payload.magnet);
  if (!magnet || !magnet.infoHash) {
    throw new QbError('That link is not a valid magnet link (missing infohash).', 'magnet');
  }

  const existing = await request(client, '/api/v2/torrents/info?hashes=' + encodeURIComponent(magnet.infoHash));
  if (JSON.parse(await existing.text()).some(item => item.hash?.toLowerCase() === magnet.infoHash.toLowerCase())) {
    throw new QbError('Already in this qBittorrent queue.', 'duplicate');
  }
  const savePath = String(payload.savePath || '').trim();
  const category = String(payload.category || '').trim();
  const paused = !!payload.paused;
  const tags = payload.tags == null ? String(client.tags || '').trim() : String(payload.tags).trim();

  if (category) {
    await ensureCategory(client, category, savePath);
  }

  const form = new FormData();
  form.append('urls', magnet.uri);
  if (savePath) {
    form.append('savepath', savePath);
    form.append('autoTMM', 'false');
  }
  if (category) form.append('category', category);
  if (tags) form.append('tags', tags);
  form.append('paused', paused ? 'true' : 'false');
  form.append('stopped', paused ? 'true' : 'false');

  const response = await request(client, '/api/v2/torrents/add', {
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
    clientId: client.id,
    clientName: client.name,
    hash: magnet.infoHash,
    name: magnet.name || payload.name || '',
    savePath: savePath,
    category: category,
    tags: tags,
    paused: paused,
    serverUrl: response.__wsmServerUrl || client.serverUrl
  };
}

async function setLocation(client, hash, location) {
  const form = new FormData();
  form.append('hashes', hash);
  form.append('location', location);
  const response = await request(client, '/api/v2/torrents/setLocation', {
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

/* Match old queue entries that only stored the server address. */
function pendingClient(settings, item) {
  if (item.clientId) {
    return settings.clients.find(function (client) {
      return client.id === item.clientId;
    }) || null;
  }
  if (item.serverUrl) {
    return settings.clients.find(function (client) {
      return Config.clientAddresses(client).indexOf(item.serverUrl) !== -1;
    }) || null;
  }
  return settings.clients.length === 1 ? settings.clients[0] : null;
}

async function checkMoves() {
  return serialized(async function () {
    const settings = await getSettings();
    const pending = await getPending();
    const anyAutoMove = settings.clients.some(function (client) {
      return client.autoMoveCompleted;
    });
    if (!anyAutoMove || !pending.length) {
      if (!anyAutoMove) await updateBadge([]);
      return { checked: 0, moved: 0, pending: pending.length };
    }

    const groups = new Map();
    const untouched = [];

    pending.forEach(function (item) {
      const client = pendingClient(settings, item);
      if (!client || !client.autoMoveCompleted) {
        untouched.push(item);
        return;
      }
      const entry = item.clientId ? item : Object.assign({}, item, {
        clientId: client.id,
        clientName: client.name
      });
      if (!groups.has(client.id)) groups.set(client.id, { client: client, items: [] });
      groups.get(client.id).items.push(entry);
    });

    const remaining = [];
    const now = Date.now();
    let checked = 0;
    let moved = 0;

    for (const group of groups.values()) {
      const client = group.client;
      const mine = group.items;
      checked += mine.length;

      const hashes = mine.map(function (item) { return item.hash; });
      let torrents;
      try {
        const data = await requestJson(
          client,
          '/api/v2/torrents/info?hashes=' + encodeURIComponent(hashes.join('|'))
        );
        torrents = Array.isArray(data) ? data : [];
      } catch (error) {
        remaining.push.apply(remaining, mine);
        continue;
      }

      const byHash = new Map();
      torrents.forEach(function (torrent) {
        if (torrent && torrent.hash) byHash.set(String(torrent.hash).toLowerCase(), torrent);
      });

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
              clientId: client.id,
              clientName: client.name,
              hash: item.hash,
              name: item.name,
              to: item.to,
              at: now,
              ok: false,
              error: 'Torrent disappeared from ' + client.name + ' before it finished.'
            });
          }
          continue;
        }

        if (pathLooksInside(torrent.save_path, item.to)) {
          moved += 1;
          await addHistory({
            clientId: client.id,
            clientName: client.name,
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
          await setLocation(client, item.hash, item.to);
          moved += 1;
          await addHistory({
            clientId: client.id,
            clientName: client.name,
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
              clientId: client.id,
              clientName: client.name,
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
    }

    const all = untouched.concat(remaining);
    await setPending(all);
    return { checked: checked, moved: moved, pending: all.length };
  });
}

async function scheduleMove(client, result, storageId, movePath) {
  const storage = Config.storageByIdInClient(client, storageId);
  const location = String(movePath || '').trim() || (storage && storage.movePath ? storage.movePath : '');
  if (!location || !result.hash || !client.autoMoveCompleted) return false;

  try {
    await serialized(async function () {
      const pending = await getPending();
      const serverUrl = result.serverUrl || client.serverUrl;
      const filtered = pending.filter(function (item) {
        return !(item.hash === result.hash && item.clientId === client.id);
      });
      filtered.push({
        clientId: client.id,
        clientName: client.name,
        hash: result.hash,
        name: result.name,
        to: location,
        serverUrl: serverUrl,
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

async function publicSettingsWithActivity(settings) {
  const value = Config.normalizeSettings(settings);
  const pub = Config.publicSettings(value);
  pub.clients = await Promise.all(value.clients.map(async function (client) {
    return Object.assign(Config.publicClient(client), {
      activeServer: await activeServerUrl(client)
    });
  }));
  const preferred = findClient(value, value.lastClientId);
  pub.activeServer = preferred ? await activeServerUrl(preferred) : '';
  return pub;
}

async function handleMessage(message, sender) {
  const type = message && message.type;

  switch (type) {
    case 'settings:get': {
      requireExtensionPage(sender);
      const settings = await getSettings();
      return { settings: settings };
    }

    case 'downloads':
      requireExtensionPage(sender);
      return downloads(message);

    case 'aria:test':
      requireExtensionPage(sender);
      await self.Aria.call(message.config, 'list');
      return {};

    case 'aria:add': {
      requireExtensionPage(sender);
      const { aria2 } = await chrome.storage.local.get('aria2');
      const server = self.Aria.servers(aria2).find(item => item.id === message.server);
      await self.Aria.add(server, message.link, message.folder);
      return { ok: true };
    }

    case 'settings:save': {
      requireExtensionPage(sender);
      const settings = await saveSettings(message.settings);
      return { settings: settings };
    }

    case 'wsm:public': {
      const settings = await getSettings();
      return { settings: await publicSettingsWithActivity(settings) };
    }

    case 'wsm:add': {
      const settings = await getSettings();
      const payload = message.payload || {};
      const client = findClient(settings, cleanText(payload.clientId, 100));
      if (!client || !Config.isClientConfigured(client)) {
        throw new QbError('qBittorrent is not configured yet.', 'config');
      }
      const magnet = cleanText(payload.magnet, 20000);
      if (!/^magnet:\?/i.test(magnet)) {
        throw new QbError('That link is not a magnet link.', 'magnet');
      }
      const result = await addTorrent(client, {
        magnet: magnet,
        name: cleanText(payload.name, 500),
        category: cleanText(payload.category, 300),
        savePath: cleanText(payload.savePath, 1000),
        tags: payload.tags == null ? null : cleanText(payload.tags, 300),
        paused: !!payload.paused
      });
      const moveScheduled = await scheduleMove(
        client,
        result,
        cleanText(payload.storageId, 100),
        cleanText(payload.movePath, 1000)
      );
      await rememberLastClient(client.id);
      return { result: result, moveScheduled: moveScheduled };
    }

    case 'wsm:categories': {
      const settings = await getSettings();
      const payload = message.payload || {};
      const client = findClient(settings, cleanText(message.clientId || payload.clientId, 100));
      if (!client || !Config.isClientConfigured(client)) return { categories: [] };
      try {
        return { categories: await getCategories(client) };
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
      const client = findClient(settings, cleanText(message.clientId, 100));
      const serverUrl = await activeServerUrl(client);
      if (Config.isHttpUrl(serverUrl)) {
        await chrome.tabs.create({ url: serverUrl });
      }
      return { ok: true };
    }

    case 'qb:test': {
      const trusted = isExtensionPage(sender);
      const settings = trusted && message.settings
        ? Config.normalizeSettings(message.settings)
        : await getSettings();
      const client = trusted && message.client
        ? Config.normalizeClient(message.client, 0)
        : findClient(settings, cleanText(message.clientId, 100));
      if (!client) throw new QbError('Add a qBittorrent client first.', 'config');
      return { result: await testConnection(client) };
    }

    case 'status:get': {
      requireExtensionPage(sender);
      const settings = await getSettings();
      const pending = await getPending();
      const stored = await chrome.storage.local.get(HISTORY_KEY);
      const clients = await Promise.all(settings.clients.map(async function (client) {
        return Object.assign(Config.publicClient(client), {
          activeServer: await activeServerUrl(client)
        });
      }));
      const preferred = findClient(settings, settings.lastClientId);
      return {
        pending: pending,
        history: Array.isArray(stored[HISTORY_KEY]) ? stored[HISTORY_KEY].slice(0, 10) : [],
        configured: Config.isConfigured(settings),
        activeServer: preferred ? await activeServerUrl(preferred) : '',
        clients: clients,
        settings: Config.publicSettings(settings)
      };
    }

    case 'moves:check': {
      requireExtensionPage(sender);
      return { result: await checkMoves() };
    }

    case 'moves:trigger': {
      const settings = await getSettings();
      const anyAutoMove = settings.clients.some(function (client) {
        return client.autoMoveCompleted;
      });
      if (!anyAutoMove || !Config.isConfigured(settings)) {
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

function refreshDirectMenus() {
  chrome.contextMenus.removeAll(async () => {
    const { aria2 } = await chrome.storage.local.get('aria2');
    const create = (id, title, parentId) => chrome.contextMenus.create({
      id, title, ...(parentId ? { parentId } : {}), contexts: ['link'],
      targetUrlPatterns: ['http://*/*', 'https://*/*']
    });
    create('direct', aria2 ? 'Download with aria2-web' : 'Set up aria2-web…');
    const servers = self.Aria.servers(aria2);
    if (servers.length > 1) {
      create('choose-server', 'Send to server…');
      for (const server of servers) create('server:' + server.id, server.name, 'choose-server');
    }
    if (servers.some(server => server.folders?.length)) {
      create('direct-folders', 'Download to…');
      for (const server of servers) {
        for (const path of server.folders || []) {
          create(JSON.stringify([server.id, path]), servers.length > 1 ? server.name + ' · ' + path : path, 'direct-folders');
        }
      }
    }
  });
}

async function feedback(title, message) {
  try {
    await chrome.notifications.create({ type: 'basic', iconUrl: 'icons/icon128.png', title, message });
  } catch {
    await chrome.storage.local.set({ lastDirect: { title, message, time: Date.now() } });
  }
}

async function directClick({ menuItemId, linkUrl }) {
  const { aria2 } = await chrome.storage.local.get('aria2');
  if (!aria2) return chrome.tabs.create({ url: chrome.runtime.getURL('options.html#aria') });
  const servers = self.Aria.servers(aria2);
  let server = servers[0], folder;
  if (menuItemId.startsWith('server:')) server = servers.find(item => item.id === menuItemId.slice(7));
  else if (menuItemId.startsWith('[')) {
    const [id, path] = JSON.parse(menuItemId);
    server = servers.find(item => item.id === id && item.folders?.includes(path));
    folder = path;
  } else if (menuItemId !== 'direct') return;
  try {
    const target = await self.Aria.add(server, linkUrl, folder);
    await feedback('Download added', server.name + ' · ' + (target || 'Server default'));
  } catch (error) {
    await feedback('Download not confirmed', error.message);
  }
}

if (chrome.contextMenus) {
  chrome.runtime.onInstalled.addListener(refreshDirectMenus);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.aria2) refreshDirectMenus();
  });
  chrome.contextMenus.onClicked.addListener(directClick);
}
