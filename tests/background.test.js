'use strict';

/*
 * Small integration harness for the service worker: runs background.js in a
 * VM with mocked Chrome APIs and fetch, then drives the real message handler.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXT = path.join(__dirname, '..', 'extension');
const BACKGROUND = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');

const EXT_SENDER = { url: 'chrome-extension://test/options.html' };
const TAB_SENDER = { tab: { id: 1 }, url: 'https://watchsomuch.to/Movie/1/Test' };

function createHarness(options) {
  const opts = options || {};
  const storage = {};
  const calls = [];
  const categories = new Map();
  const failUrls = opts.failUrls || [];
  const denyUrls = opts.denyUrls || [];
  const torrentsByUrl = opts.torrentsByUrl || {};
  let messageListener = null;
  let alarmListener = null;
  let torrents = opts.torrents || [];

  function makeResponse(status, body) {
    return {
      ok: status >= 200 && status < 300,
      status: status,
      text: async function () { return body == null ? '' : String(body); }
    };
  }

  function fields(body) {
    if (body instanceof FormData) {
      const out = {};
      body.forEach(function (value, key) { out[key] = value; });
      return out;
    }
    return body;
  }

  const fetchMock = async function (url, init) {
    const request = {
      url: String(url),
      method: (init && init.method) || 'GET',
      headers: (init && init.headers) || {},
      body: fields(init && init.body)
    };
    calls.push(request);

    if (failUrls.some(function (prefix) { return request.url.startsWith(prefix); })) {
      throw new TypeError('Failed to fetch');
    }
    if (denyUrls.some(function (prefix) { return request.url.startsWith(prefix); })) {
      return makeResponse(401, 'Unauthorized');
    }

    const pathname = new URL(request.url).pathname;
    if (pathname === '/api/v2/auth/login') return makeResponse(200, 'Ok.');
    if (pathname === '/api/v2/app/version') return makeResponse(200, 'v5.2.0');
    if (pathname === '/api/v2/app/webapiVersion') return makeResponse(200, '2.14.1');
    if (pathname === '/api/v2/app/defaultSavePath') return makeResponse(200, '/downloads');
    if (pathname === '/api/v2/torrents/categories') {
      const out = {};
      categories.forEach(function (value, key) {
        out[key] = { name: key, savePath: value, downloadPath: value };
      });
      return makeResponse(200, JSON.stringify(out));
    }
    if (pathname === '/api/v2/torrents/createCategory') {
      categories.set(request.body.category, request.body.savePath || '');
      return makeResponse(200, '');
    }
    if (pathname === '/api/v2/torrents/add') return makeResponse(200, 'Ok.');
    if (pathname === '/api/v2/torrents/info') {
      const prefix = Object.keys(torrentsByUrl).find(function (item) {
        return request.url.startsWith(item);
      });
      return makeResponse(200, JSON.stringify(prefix ? torrentsByUrl[prefix] : torrents));
    }
    if (['stop', 'start', 'delete'].some(action => pathname === '/api/v2/torrents/' + action)) return makeResponse(200, '');
    if (pathname === '/api/v2/torrents/setLocation') return makeResponse(200, '');
    return makeResponse(404, 'not found');
  };

  const chrome = {
    storage: {
      local: {
        get: async function (keys) {
          if (keys == null) return Object.assign({}, storage);
          if (typeof keys === 'string') {
            return keys in storage ? { [keys]: storage[keys] } : {};
          }
          if (Array.isArray(keys)) {
            const out = {};
            keys.forEach(function (key) {
              if (key in storage) out[key] = storage[key];
            });
            return out;
          }
          const out = {};
          Object.keys(keys).forEach(function (key) {
            out[key] = key in storage ? storage[key] : keys[key];
          });
          return out;
        },
        set: async function (values) {
          Object.assign(storage, values);
        }
      },
      onChanged: { addListener: function () {} }
    },
    action: {
      setBadgeText: async function () {},
      setBadgeBackgroundColor: async function () {},
      setBadgeTextColor: async function () {}
    },
    alarms: {
      get: async function () { return null; },
      clear: async function () { return true; },
      create: async function () { return undefined; },
      onAlarm: {
        addListener: function (listener) { alarmListener = listener; }
      }
    },
    runtime: {
      getURL: function (value) { return 'chrome-extension://test/' + value; },
      openOptionsPage: async function () {},
      onMessage: {
        addListener: function (listener) { messageListener = listener; }
      },
      onInstalled: { addListener: function () {} },
      onStartup: { addListener: function () {} }
    },
    tabs: {
      create: async function () {}
    }
  };

  const context = vm.createContext({
    console: console,
    chrome: chrome,
    fetch: fetchMock,
    FormData: FormData,
    URL: URL,
    URLSearchParams: URLSearchParams,
    AbortController: AbortController,
    setTimeout: setTimeout,
    clearTimeout: clearTimeout,
    Map: Map,
    Set: Set,
    Promise: Promise,
    Date: Date,
    Math: Math,
    JSON: JSON,
    Object: Object,
    Array: Array,
    String: String,
    Number: Number,
    Error: Error,
    TypeError: TypeError,
    RegExp: RegExp
  });
  context.self = context;
  context.globalThis = context;
  context.importScripts = function () {
    Array.prototype.slice.call(arguments).forEach(function (file) {
      const source = fs.readFileSync(path.join(EXT, file), 'utf8');
      vm.runInContext(source, context, { filename: file });
    });
  };

  vm.runInContext(BACKGROUND, context, { filename: 'background.js' });

  function send(message, sender) {
    return new Promise(function (resolve, reject) {
      if (!messageListener) {
        reject(new Error('background did not register a message listener'));
        return;
      }
      messageListener(message, sender || EXT_SENDER, function (response) {
        resolve(response);
      });
    });
  }

  function setTorrents(value) {
    torrents = value;
  }

  return {
    storage: storage,
    calls: calls,
    categories: categories,
    send: send,
    setTorrents: setTorrents,
    alarmListener: function () { return alarmListener; }
  };
}

const SETTINGS = {
  serverUrl: 'http://192.168.1.10:8080',
  authMode: 'api',
  apiKey: 'qbt_test_key',
  storages: [
    {
      id: 'movies',
      name: 'Movies',
      category: 'movies',
      savePath: '/downloads/movies',
      movePath: '/media/Movies'
    },
    {
      id: 'tv',
      name: 'TV',
      category: 'tv',
      savePath: '/downloads/tv',
      movePath: ''
    }
  ],
  defaultMovieStorage: 'movies',
  defaultTvStorage: 'tv',
  askBeforeAdding: true,
  addPaused: false,
  autoMoveCompleted: true,
  tags: 'watchsomuch'
};

const MAGNET = 'magnet:?xt=urn:btih:2a0dedd467fa6b2f8718e85c0d29ac63b662aacb&dn=Clayface%20%282026%29%20%5B1080p%5D';
const MAGNET2 = 'magnet:?xt=urn:btih:3b1efee5789a7c0a1b2c3d4e5f60718293a4b5c6&dn=Second%20Release';

const MULTI_SETTINGS = Object.assign({}, SETTINGS, {
  serverUrl: '',
  serverUrls: ['http://192.168.1.10:8080', 'http://100.64.0.5:8080']
});

const TWO_CLIENTS = {
  clients: [
    {
      id: 'c_home',
      name: 'Home server',
      serverUrls: ['http://192.168.1.10:8080'],
      authMode: 'api',
      apiKey: 'qbt_home',
      storages: [{
        id: 'movies',
        name: 'Movies',
        category: 'movies',
        savePath: '/downloads/movies',
        movePath: '/media/Movies'
      }],
      defaultMovieStorage: 'movies',
      defaultTvStorage: 'movies',
      autoMoveCompleted: true,
      tags: 'home'
    },
    {
      id: 'c_vps',
      name: 'Seedbox',
      serverUrls: ['http://vps.example.com:8080'],
      authMode: 'none',
      apiKey: '',
      storages: [{
        id: 'media',
        name: 'Media',
        category: 'seedbox',
        savePath: '/data/downloads',
        movePath: '/data/done'
      }],
      defaultMovieStorage: 'media',
      defaultTvStorage: 'media',
      autoMoveCompleted: true,
      tags: 'seedbox'
    }
  ],
  askBeforeAdding: true
};

test('saves settings and adds a magnet to qBittorrent with the chosen folder', async function () {
  const harness = createHarness();

  const saved = await harness.send({ type: 'settings:save', settings: SETTINGS }, EXT_SENDER);
  assert.equal(saved.ok, true);
  assert.equal(saved.settings.serverUrl, SETTINGS.serverUrl);

  const added = await harness.send({
    type: 'wsm:add',
    payload: {
      magnet: MAGNET,
      name: 'Clayface (2026)',
      storageId: 'movies',
      category: 'movies',
      savePath: '/downloads/movies',
      paused: false
    }
  }, TAB_SENDER);

  assert.equal(added.ok, true, added.error);
  assert.equal(added.result.hash, '2a0dedd467fa6b2f8718e85c0d29ac63b662aacb');
  assert.equal(added.moveScheduled, true);

  const create = harness.calls.find(function (call) {
    return call.url.endsWith('/api/v2/torrents/createCategory');
  });
  assert.ok(create, 'category should be created');
  assert.equal(create.body.category, 'movies');
  assert.equal(create.body.savePath, '/downloads/movies');

  const add = harness.calls.find(function (call) {
    return call.url.endsWith('/api/v2/torrents/add');
  });
  assert.ok(add, 'torrents/add should be called');
  assert.equal(add.body.urls, MAGNET);
  assert.equal(add.body.savepath, '/downloads/movies');
  assert.equal(add.body.category, 'movies');
  assert.equal(add.body.tags, 'watchsomuch');
  assert.equal(add.body.paused, 'false');
  assert.equal(add.body.stopped, 'false');
  assert.equal(add.headers.Authorization, 'Bearer qbt_test_key');

  assert.equal(harness.storage.pendingMoves.length, 1);
  assert.equal(harness.storage.pendingMoves[0].to, '/media/Movies');
});

test('moves a finished torrent and clears the pending entry', async function () {
  const harness = createHarness({
    torrents: [{
      hash: '2a0dedd467fa6b2f8718e85c0d29ac63b662aacb',
      name: 'Clayface (2026)',
      save_path: '/downloads/movies/Clayface (2026)',
      size: 1000,
      amount_left: 0,
      progress: 1
    }]
  });

  await harness.send({ type: 'settings:save', settings: SETTINGS }, EXT_SENDER);
  harness.storage.pendingMoves = [{
    hash: '2a0dedd467fa6b2f8718e85c0d29ac63b662aacb',
    name: 'Clayface (2026)',
    to: '/media/Movies',
    serverUrl: SETTINGS.serverUrl,
    addedAt: Date.now(),
    attempts: 0
  }];

  const checked = await harness.send({ type: 'moves:check' }, EXT_SENDER);
  assert.equal(checked.ok, true, checked.error);
  assert.equal(checked.result.moved, 1);
  assert.equal(checked.result.pending, 0);

  const move = harness.calls.find(function (call) {
    return call.url.endsWith('/api/v2/torrents/setLocation');
  });
  assert.ok(move, 'setLocation should be called');
  assert.equal(move.body.hashes, '2a0dedd467fa6b2f8718e85c0d29ac63b662aacb');
  assert.equal(move.body.location, '/media/Movies');

  assert.equal(harness.storage.pendingMoves.length, 0);
  assert.equal(harness.storage.moveHistory.length, 1);
  assert.equal(harness.storage.moveHistory[0].ok, true);
});

test('does not move a torrent that is still downloading', async function () {
  const harness = createHarness({
    torrents: [{
      hash: '2a0dedd467fa6b2f8718e85c0d29ac63b662aacb',
      name: 'Clayface (2026)',
      save_path: '/downloads/movies/Clayface (2026)',
      size: 1000,
      amount_left: 400,
      progress: 0.6
    }]
  });

  await harness.send({ type: 'settings:save', settings: SETTINGS }, EXT_SENDER);
  harness.storage.pendingMoves = [{
    hash: '2a0dedd467fa6b2f8718e85c0d29ac63b662aacb',
    name: 'Clayface (2026)',
    to: '/media/Movies',
    serverUrl: SETTINGS.serverUrl,
    addedAt: Date.now(),
    attempts: 0
  }];

  const checked = await harness.send({ type: 'moves:check' }, EXT_SENDER);
  assert.equal(checked.ok, true, checked.error);
  assert.equal(checked.result.moved, 0);
  assert.equal(harness.storage.pendingMoves.length, 1);

  const move = harness.calls.find(function (call) {
    return call.url.endsWith('/api/v2/torrents/setLocation');
  });
  assert.equal(move, undefined);
});

test('test connection reports version, API version and categories', async function () {
  const harness = createHarness();
  harness.categories.set('movies', '/media/Movies');

  const response = await harness.send({
    type: 'qb:test',
    settings: SETTINGS
  }, EXT_SENDER);

  assert.equal(response.ok, true, response.error);
  assert.equal(response.result.version, 'v5.2.0');
  assert.equal(response.result.apiVersion, '2.14.1');
  assert.equal(response.result.defaultSavePath, '/downloads');
  assert.deepEqual(response.result.categories.map(function (item) { return item.name; }), ['movies']);

  const versionCall = harness.calls.find(function (call) {
    return call.url.endsWith('/api/v2/app/version');
  });
  assert.equal(versionCall.headers.Authorization, 'Bearer qbt_test_key');
});

test('rejects settings:get from a content script', async function () {
  const harness = createHarness();
  const response = await harness.send({ type: 'settings:get' }, TAB_SENDER);
  assert.equal(response.ok, false);
  assert.equal(response.code, 'forbidden');
});

test('accepts settings:get from an extension page that is itself in a tab', async function () {
  const harness = createHarness();
  const response = await harness.send({ type: 'settings:get' }, {
    tab: { id: 2 },
    url: 'chrome-extension://test/options.html'
  });
  assert.equal(response.ok, true);
  assert.equal(response.settings.serverUrl, '');
  assert.equal(response.settings.storages.length, 2);
});

test('a content script can trigger the finished-download check', async function () {
  const harness = createHarness({
    torrents: [{
      hash: '2a0dedd467fa6b2f8718e85c0d29ac63b662aacb',
      save_path: '/downloads/movies/Clayface (2026)',
      size: 100,
      amount_left: 0,
      progress: 1
    }]
  });
  await harness.send({ type: 'settings:save', settings: SETTINGS }, EXT_SENDER);

  const response = await harness.send({ type: 'moves:trigger' }, TAB_SENDER);
  assert.equal(response.ok, true);
  assert.equal(response.result.pending, 0);
});

test('public settings hide credentials', async function () {
  const harness = createHarness();
  await harness.send({ type: 'settings:save', settings: SETTINGS }, EXT_SENDER);

  const response = await harness.send({ type: 'wsm:public' }, TAB_SENDER);
  assert.equal(response.ok, true);
  assert.equal(response.settings.configured, true);
  assert.equal('apiKey' in response.settings, false);
  assert.equal(JSON.stringify(response.settings).includes('qbt_test_key'), false);
});

test('falls back to the next address when the first is unreachable', async function () {
  const harness = createHarness({ failUrls: ['http://192.168.1.10:8080'] });
  const saved = await harness.send({ type: 'settings:save', settings: MULTI_SETTINGS }, EXT_SENDER);
  assert.equal(saved.ok, true, saved.error);
  assert.equal(saved.settings.serverUrls.join('|'), MULTI_SETTINGS.serverUrls.join('|'));

  const added = await harness.send({
    type: 'wsm:add',
    payload: {
      magnet: MAGNET,
      name: 'Clayface (2026)',
      storageId: 'movies',
      category: 'movies',
      savePath: '/downloads/movies',
      paused: false
    }
  }, TAB_SENDER);

  assert.equal(added.ok, true, added.error);
  assert.equal(added.result.serverUrl, 'http://100.64.0.5:8080');
  assert.equal(harness.storage.pendingMoves[0].serverUrl, 'http://100.64.0.5:8080');

  const deadAttempt = harness.calls.find(function (call) {
    return call.url.startsWith('http://192.168.1.10:8080');
  });
  assert.ok(deadAttempt, 'the dead address should be tried first');
  const add = harness.calls.find(function (call) {
    return call.url === 'http://100.64.0.5:8080/api/v2/torrents/add';
  });
  assert.ok(add, 'the torrent should be added through the fallback address');
});

test('remembers the working address so later requests skip the dead one', async function () {
  const harness = createHarness({ failUrls: ['http://192.168.1.10:8080'] });
  await harness.send({ type: 'settings:save', settings: MULTI_SETTINGS }, EXT_SENDER);

  const first = await harness.send({
    type: 'wsm:add',
    payload: { magnet: MAGNET, storageId: 'movies', category: 'movies', savePath: '/downloads/movies' }
  }, TAB_SENDER);
  assert.equal(first.ok, true, first.error);
  const clientId = harness.storage.settings.clients[0].id;
  assert.equal(harness.storage.activeServers[clientId].url, 'http://100.64.0.5:8080');

  harness.calls.length = 0;
  const second = await harness.send({
    type: 'wsm:add',
    payload: { magnet: MAGNET2, storageId: 'movies', category: 'movies', savePath: '/downloads/movies' }
  }, TAB_SENDER);
  assert.equal(second.ok, true, second.error);

  const deadAttempt = harness.calls.find(function (call) {
    return call.url.startsWith('http://192.168.1.10:8080');
  });
  assert.equal(deadAttempt, undefined);
  assert.ok(harness.calls.some(function (call) {
    return call.url === 'http://100.64.0.5:8080/api/v2/torrents/add';
  }));
});

test('reports every configured address when all of them fail', async function () {
  const harness = createHarness({
    failUrls: ['http://192.168.1.10:8080', 'http://100.64.0.5:8080']
  });
  await harness.send({ type: 'settings:save', settings: MULTI_SETTINGS }, EXT_SENDER);

  const response = await harness.send({
    type: 'wsm:add',
    payload: {
      magnet: MAGNET,
      storageId: 'movies',
      category: 'movies',
      savePath: '/downloads/movies'
    }
  }, TAB_SENDER);

  assert.equal(response.ok, false);
  assert.match(response.error, /No configured address worked for qBittorrent/);
  assert.match(response.error, /192\.168\.1\.10:8080: unreachable/);
  assert.match(response.error, /100\.64\.0\.5:8080: unreachable/);
});

test('keeps the specific authentication error when every address rejects the key', async function () {
  const harness = createHarness({
    denyUrls: ['http://192.168.1.10:8080', 'http://100.64.0.5:8080']
  });
  await harness.send({ type: 'settings:save', settings: MULTI_SETTINGS }, EXT_SENDER);

  const response = await harness.send({
    type: 'wsm:add',
    payload: {
      magnet: MAGNET,
      storageId: 'movies',
      category: 'movies',
      savePath: '/downloads/movies'
    }
  }, TAB_SENDER);

  assert.equal(response.ok, false);
  assert.match(response.error, /No configured address worked for qBittorrent/);
  assert.match(response.error, /qBittorrent rejected the API key/);
});

test('test connection reports which address worked and which were skipped', async function () {
  const harness = createHarness({
    failUrls: ['http://192.168.1.10:8080'],
    torrents: []
  });

  const response = await harness.send({
    type: 'qb:test',
    settings: MULTI_SETTINGS
  }, EXT_SENDER);

  assert.equal(response.ok, true, response.error);
  assert.equal(response.result.serverUrl, 'http://100.64.0.5:8080');
  assert.equal(response.result.tried[0].ok, false);
  assert.match(response.result.tried[0].error, /192\.168\.1\.10:8080: unreachable/);
  assert.equal(response.result.tried[1].ok, true);
  assert.equal(response.result.tried[1].serverUrl, 'http://100.64.0.5:8080');
});

test('adds to the chosen client and remembers it for next time', async function () {
  const harness = createHarness();
  const saved = await harness.send({ type: 'settings:save', settings: TWO_CLIENTS }, EXT_SENDER);
  assert.equal(saved.ok, true, saved.error);
  assert.equal(saved.settings.clients.length, 2);
  assert.equal(saved.settings.clients[1].id, 'c_vps');

  const first = await harness.send({
    type: 'wsm:add',
    payload: {
      clientId: 'c_vps',
      magnet: MAGNET,
      storageId: 'media',
      category: 'seedbox',
      savePath: '/data/downloads'
    }
  }, TAB_SENDER);

  assert.equal(first.ok, true, first.error);
  assert.equal(first.result.clientId, 'c_vps');
  assert.equal(first.result.clientName, 'Seedbox');

  const add = harness.calls.find(function (call) {
    return call.url.endsWith('/api/v2/torrents/add');
  });
  assert.ok(add, 'torrents/add should be called');
  assert.ok(add.url.startsWith('http://vps.example.com:8080'));
  assert.equal(add.body.category, 'seedbox');
  assert.equal(add.body.tags, 'seedbox');
  assert.equal(add.headers.Authorization, undefined);

  const create = harness.calls.find(function (call) {
    return call.url.endsWith('/api/v2/torrents/createCategory');
  });
  assert.ok(create.url.startsWith('http://vps.example.com:8080'));

  assert.equal(harness.storage.pendingMoves[0].clientId, 'c_vps');
  assert.equal(harness.storage.pendingMoves[0].clientName, 'Seedbox');
  assert.equal(harness.storage.pendingMoves[0].to, '/data/done');
  assert.equal(harness.storage.settings.lastClientId, 'c_vps');

  harness.calls.length = 0;
  const second = await harness.send({
    type: 'wsm:add',
    payload: {
      magnet: MAGNET2,
      storageId: 'media',
      category: 'seedbox',
      savePath: '/data/downloads'
    }
  }, TAB_SENDER);

  assert.equal(second.ok, true, second.error);
  assert.equal(second.result.clientId, 'c_vps');
  assert.ok(harness.calls.some(function (call) {
    return call.url === 'http://vps.example.com:8080/api/v2/torrents/add';
  }));
});

test('moves finished torrents separately for each client', async function () {
  const harness = createHarness({
    torrentsByUrl: {
      'http://192.168.1.10:8080': [{
        hash: '2a0dedd467fa6b2f8718e85c0d29ac63b662aacb',
        name: 'Clayface (2026)',
        save_path: '/downloads/movies/Clayface (2026)',
        size: 1000,
        amount_left: 0,
        progress: 1
      }],
      'http://vps.example.com:8080': [{
        hash: '3b1efee5789a7c0a1b2c3d4e5f60718293a4b5c6',
        name: 'Second Release',
        save_path: '/data/downloads/Second Release',
        size: 1000,
        amount_left: 500,
        progress: 0.5
      }]
    }
  });

  await harness.send({ type: 'settings:save', settings: TWO_CLIENTS }, EXT_SENDER);
  harness.storage.pendingMoves = [
    {
      clientId: 'c_home',
      clientName: 'Home server',
      hash: '2a0dedd467fa6b2f8718e85c0d29ac63b662aacb',
      name: 'Clayface (2026)',
      to: '/media/Movies',
      serverUrl: 'http://192.168.1.10:8080',
      addedAt: Date.now(),
      attempts: 0
    },
    {
      clientId: 'c_vps',
      clientName: 'Seedbox',
      hash: '3b1efee5789a7c0a1b2c3d4e5f60718293a4b5c6',
      name: 'Second Release',
      to: '/data/done',
      serverUrl: 'http://vps.example.com:8080',
      addedAt: Date.now(),
      attempts: 0
    }
  ];

  const checked = await harness.send({ type: 'moves:check' }, EXT_SENDER);
  assert.equal(checked.ok, true, checked.error);
  assert.equal(checked.result.checked, 2);
  assert.equal(checked.result.moved, 1);
  assert.equal(checked.result.pending, 1);

  const moves = harness.calls.filter(function (call) {
    return call.url.endsWith('/api/v2/torrents/setLocation');
  });
  assert.equal(moves.length, 1);
  assert.ok(moves[0].url.startsWith('http://192.168.1.10:8080'));
  assert.equal(moves[0].body.location, '/media/Movies');

  assert.equal(harness.storage.pendingMoves.length, 1);
  assert.equal(harness.storage.pendingMoves[0].clientId, 'c_vps');
  assert.equal(harness.storage.moveHistory[0].clientName, 'Home server');
});

test('tests the client passed by the settings page', async function () {
  const harness = createHarness();
  const response = await harness.send({
    type: 'qb:test',
    client: TWO_CLIENTS.clients[1]
  }, EXT_SENDER);

  assert.equal(response.ok, true, response.error);
  assert.equal(response.result.clientId, 'c_vps');
  assert.equal(response.result.serverUrl, 'http://vps.example.com:8080');
  assert.ok(harness.calls.every(function (call) {
    return call.url.startsWith('http://vps.example.com:8080');
  }));
});

test('a content script cannot make the extension test an arbitrary server', async function () {
  const harness = createHarness();
  const response = await harness.send({
    type: 'qb:test',
    client: { serverUrls: ['http://evil.example:8080'], authMode: 'none' }
  }, TAB_SENDER);

  assert.equal(response.ok, false);
  assert.equal(harness.calls.length, 0);
});

test('a category folder rule overrides the save and move folders', async function () {
  const harness = createHarness();
  const settings = {
    clients: [{
      id: 'c_rules',
      name: 'Rules server',
      serverUrls: ['http://192.168.1.10:8080'],
      authMode: 'api',
      apiKey: 'qbt_rules',
      storages: [{
        id: 'tv',
        name: 'TV',
        category: 'tv',
        savePath: '/downloads/tv',
        movePath: '/media/TV'
      }],
      defaultMovieStorage: 'tv',
      defaultTvStorage: 'tv',
      autoMoveCompleted: true,
      tags: 'watchsomuch',
      folderRules: [{
        id: 'r_anime',
        match: 'category',
        value: 'anime',
        savePath: '/downloads/anime',
        movePath: '/media/Anime'
      }]
    }]
  };

  await harness.send({ type: 'settings:save', settings: settings }, EXT_SENDER);

  const added = await harness.send({
    type: 'wsm:add',
    payload: {
      clientId: 'c_rules',
      magnet: MAGNET,
      storageId: 'tv',
      category: 'anime',
      savePath: '/downloads/anime',
      movePath: '/media/Anime',
      tags: 'anime, watchsomuch'
    }
  }, TAB_SENDER);

  assert.equal(added.ok, true, added.error);
  assert.equal(added.result.savePath, '/downloads/anime');
  assert.equal(added.result.tags, 'anime, watchsomuch');

  const add = harness.calls.find(function (call) {
    return call.url.endsWith('/api/v2/torrents/add');
  });
  assert.equal(add.body.savepath, '/downloads/anime');
  assert.equal(add.body.tags, 'anime, watchsomuch');

  assert.equal(harness.storage.pendingMoves[0].to, '/media/Anime');
});

test('download controls require a trusted page and target only the selected torrent', async () => {
  const hash = '2a0dedd467fa6b2f8718e85c0d29ac63b662aacb';
  const harness = createHarness({ torrents: [{ hash, name: 'Example', progress: 0.5, dlspeed: 1024, state: 'downloading' }] });
  await harness.send({ type: 'settings:save', settings: SETTINGS });
  const duplicate = await harness.send({ type: 'wsm:add', payload: { magnet: MAGNET } }, TAB_SENDER);
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.error, /Already/);
  assert(!harness.calls.some(call => call.url.endsWith('/add')));
  const { groups } = await harness.send({ type: 'downloads' });
  assert.equal(groups[0].jobs[0].progress, 0.5);
  const message = { type: 'downloads', server: groups[0].id, job: hash };
  assert.equal((await harness.send({ ...message, action: 'cancel' }, TAB_SENDER)).ok, false);
  for (const [action, endpoint] of [['pause', 'stop'], ['resume', 'start'], ['cancel', 'delete']]) {
    assert.equal((await harness.send({ ...message, action })).ok, true);
    const call = harness.calls.at(-1);
    assert(call.url.endsWith('/torrents/' + endpoint));
    assert.equal(call.body.hashes, hash);
    if (action === 'cancel') assert.equal(call.body.deleteFiles, 'false');
  }
});
