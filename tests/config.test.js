'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Config = require('../extension/lib/config.js');

test('defaults include movie and TV storage locations', function () {
  const settings = Config.normalizeSettings({});
  assert.equal(settings.storages.length, 2);
  assert.equal(settings.storages[0].category, 'movies');
  assert.equal(settings.storages[1].category, 'tv');
  assert.equal(settings.defaultMovieStorage, 'movies');
  assert.equal(settings.defaultTvStorage, 'tv');
  assert.equal(settings.askBeforeAdding, true);
  assert.equal(settings.interceptAllSites, false);
  assert.equal(settings.autoMoveCompleted, true);
});

test('invalid storage values fall back to the defaults instead of throwing', function () {
  ['nonsense', 42, null, { one: true }].forEach(function (value) {
    const settings = Config.normalizeSettings({ storages: value });
    assert.equal(settings.storages.length, 2);
    assert.equal(settings.storages[0].id, 'movies');
  });
  const empty = Config.normalizeSettings({ storages: [] });
  assert.equal(empty.storages.length, 2);
});

test('server URL is trimmed and trailing slashes removed', function () {
  const settings = Config.normalizeSettings({ serverUrl: '  http://10.0.0.5:8080///  ' });
  assert.equal(settings.serverUrl, 'http://10.0.0.5:8080');
  assert.deepEqual(settings.serverUrls, ['http://10.0.0.5:8080']);
});

test('multiple server URLs keep their order, deduplicate, and expose valid addresses', function () {
  const settings = Config.normalizeSettings({
    serverUrls: [
      '  http://10.0.0.5:8080/// ',
      'https://qbit.example.com/',
      'http://10.0.0.5:8080',
      '',
      'not-a-url'
    ]
  });
  assert.deepEqual(settings.serverUrls, [
    'http://10.0.0.5:8080',
    'https://qbit.example.com',
    'not-a-url'
  ]);
  assert.equal(settings.serverUrl, 'http://10.0.0.5:8080');
  assert.deepEqual(Config.serverAddresses(settings), [
    'http://10.0.0.5:8080',
    'https://qbit.example.com'
  ]);
  assert.equal(Config.isConfigured({
    serverUrls: ['not-a-url', 'https://qbit.example.com'],
    authMode: 'none'
  }), true);
});

test('a legacy single serverUrl becomes the first serverUrls entry', function () {
  const settings = Config.normalizeSettings({ serverUrl: 'http://10.0.0.5:8080' });
  assert.deepEqual(settings.serverUrls, ['http://10.0.0.5:8080']);
  assert.equal(settings.serverUrl, 'http://10.0.0.5:8080');
});

test('storage ids are unique and empty names get a fallback', function () {
  const settings = Config.normalizeSettings({
    storages: [
      { id: 'same', name: '', category: ' movies ', savePath: ' /media/movies ', movePath: '/media/done' },
      { id: 'same', name: 'Other', category: '', savePath: '', movePath: '' }
    ]
  });
  assert.notEqual(settings.storages[0].id, settings.storages[1].id);
  assert.equal(settings.storages[0].name, 'Storage 1');
  assert.equal(settings.storages[0].category, 'movies');
  assert.equal(settings.storages[0].savePath, '/media/movies');
  assert.equal(settings.storages[0].movePath, '/media/done');
});

test('defaults fall back to the first storage when the saved id is gone', function () {
  const settings = Config.normalizeSettings({
    storages: [{ id: 'only', name: 'Only' }],
    defaultMovieStorage: 'missing',
    defaultTvStorage: 'also-missing'
  });
  assert.equal(settings.defaultMovieStorage, 'only');
  assert.equal(settings.defaultTvStorage, 'only');
});

test('configuration depends on the authentication mode', function () {
  assert.equal(Config.isConfigured({ serverUrl: 'http://x', authMode: 'api', apiKey: '' }), false);
  assert.equal(Config.isConfigured({ serverUrl: 'http://x', authMode: 'api', apiKey: 'qbt_abc' }), true);
  assert.equal(Config.isConfigured({ serverUrl: 'http://x', authMode: 'password', username: 'admin' }), false);
  assert.equal(Config.isConfigured({ serverUrl: 'http://x', authMode: 'password', username: 'admin', password: 'pw' }), true);
  assert.equal(Config.isConfigured({ serverUrl: 'http://x', authMode: 'password', username: '' }), false);
  assert.equal(Config.isConfigured({ serverUrl: 'http://x', authMode: 'none' }), true);
  assert.equal(Config.isConfigured({ serverUrl: 'not-a-url', authMode: 'none' }), false);
});

test('originPattern drops the port but keeps host and scheme', function () {
  assert.equal(Config.originPattern('http://192.168.1.4:8080'), 'http://192.168.1.4/*');
  assert.equal(Config.originPattern('https://qbit.example.com/app'), 'https://qbit.example.com/*');
  assert.equal(Config.originPattern('ftp://example.com'), null);
  assert.equal(Config.originPattern('nonsense'), null);
});

test('all-sites interception is off by default and survives normalization', function () {
  assert.equal(Config.normalizeSettings({}).interceptAllSites, false);
  assert.equal(Config.normalizeSettings({ interceptAllSites: true }).interceptAllSites, true);
  assert.equal(Config.normalizeSettings({ interceptAllSites: 'yes' }).interceptAllSites, false);
  assert.equal(
    Config.publicSettings({ interceptAllSites: true }).interceptAllSites,
    true
  );
});

test('storageFor picks the configured default and storageById finds rows', function () {
  const settings = Config.normalizeSettings({
    storages: [
      { id: 'a', name: 'Movies', category: 'movies' },
      { id: 'b', name: 'TV', category: 'tv' }
    ],
    defaultMovieStorage: 'a',
    defaultTvStorage: 'b'
  });
  assert.equal(Config.storageFor(settings, 'movie').id, 'a');
  assert.equal(Config.storageFor(settings, 'tv').id, 'b');
  assert.equal(Config.storageById(settings, 'b').name, 'TV');
  assert.equal(Config.storageById(settings, 'nope'), null);
});

test('publicSettings never exposes credentials', function () {
  const settings = Config.normalizeSettings({
    serverUrl: 'http://10.0.0.5:8080',
    authMode: 'password',
    username: 'admin',
    password: 'hunter2',
    apiKey: 'qbt_secret'
  });
  const pub = Config.publicSettings(settings);
  assert.equal(pub.serverLabel, '10.0.0.5:8080');
  assert.equal(pub.configured, true);
  assert.equal('apiKey' in pub, false);
  assert.equal('username' in pub, false);
  assert.equal('password' in pub, false);
  assert.equal(JSON.stringify(pub).includes('hunter2'), false);
  assert.equal(JSON.stringify(pub).includes('qbt_secret'), false);
});

test('legacy single-server settings migrate into one qBittorrent client', function () {
  const settings = Config.normalizeSettings({
    serverUrls: ['http://10.0.0.5:8080'],
    authMode: 'api',
    apiKey: 'qbt_legacy',
    storages: [{ id: 'films', name: 'Films', category: 'films', savePath: '/films', movePath: '/done' }],
    defaultMovieStorage: 'films',
    defaultTvStorage: 'films',
    autoMoveCompleted: false,
    tags: 'old'
  });

  assert.equal(settings.clients.length, 1);
  const client = settings.clients[0];
  assert.equal(client.type, 'qbittorrent');
  assert.equal(client.name, 'qBittorrent');
  assert.deepEqual(client.serverUrls, ['http://10.0.0.5:8080']);
  assert.equal(client.apiKey, 'qbt_legacy');
  assert.equal(client.storages[0].category, 'films');
  assert.equal(client.autoMoveCompleted, false);
  assert.equal(client.tags, 'old');
  assert.equal(settings.lastClientId, client.id);

  /* The old fields still mirror the first client. */
  assert.equal(settings.serverUrl, 'http://10.0.0.5:8080');
  assert.equal(settings.apiKey, 'qbt_legacy');
  assert.equal(settings.autoMoveCompleted, false);
});

test('multiple clients keep their own addresses, auth, storages and defaults', function () {
  const settings = Config.normalizeSettings({
    lastClientId: 'c_two',
    clients: [
      {
        id: 'c_one',
        name: 'Laptop',
        serverUrls: ['http://10.0.0.5:8080'],
        authMode: 'api',
        apiKey: 'one',
        storages: [{ id: 'a', name: 'A' }],
        defaultMovieStorage: 'a',
        defaultTvStorage: 'a',
        autoMoveCompleted: true
      },
      {
        id: 'c_two',
        name: 'NAS',
        serverUrls: ['https://nas.example.com:8080'],
        authMode: 'none',
        storages: [{ id: 'b', name: 'B' }],
        defaultMovieStorage: 'b',
        defaultTvStorage: 'b',
        autoMoveCompleted: false
      }
    ]
  });

  assert.equal(settings.clients.length, 2);
  assert.equal(settings.clients[0].name, 'Laptop');
  assert.equal(settings.clients[0].apiKey, 'one');
  assert.equal(settings.clients[1].name, 'NAS');
  assert.equal(settings.clients[1].authMode, 'none');
  assert.equal(settings.clients[1].autoMoveCompleted, false);
  assert.equal(settings.lastClientId, 'c_two');
  assert.equal(Config.isConfigured(settings), true);
  assert.equal(Config.configuredClients(settings).length, 2);
  assert.equal(Config.clientById(settings, 'c_two').name, 'NAS');
  assert.equal(Config.clientById(settings, 'missing'), null);

  /* Legacy mirrors describe the first client only. */
  assert.equal(settings.serverUrl, 'http://10.0.0.5:8080');
  assert.equal(settings.autoMoveCompleted, true);
});

test('duplicate client ids are made unique and an unknown last client is reset', function () {
  const settings = Config.normalizeSettings({
    lastClientId: 'nope',
    clients: [
      { id: 'same', name: 'One', serverUrls: ['http://one:8080'], authMode: 'none' },
      { id: 'same', name: 'Two', serverUrls: ['http://two:8080'], authMode: 'none' }
    ]
  });

  assert.equal(settings.clients.length, 2);
  assert.notEqual(settings.clients[0].id, settings.clients[1].id);
  assert.equal(settings.lastClientId, settings.clients[0].id);
});

test('publicSettings hides credentials for every client', function () {
  const settings = Config.normalizeSettings({
    clients: [
      {
        id: 'c_one',
        name: 'One',
        serverUrls: ['http://10.0.0.5:8080'],
        authMode: 'password',
        username: 'admin',
        password: 'hunter2'
      },
      {
        id: 'c_two',
        name: 'Two',
        serverUrls: ['http://10.0.0.6:8080'],
        authMode: 'api',
        apiKey: 'qbt_secret'
      }
    ]
  });

  const pub = Config.publicSettings(settings);
  assert.equal(pub.clients.length, 2);
  assert.equal(pub.configuredClients, 2);
  assert.equal(pub.clients[0].configured, true);
  assert.equal(pub.clients[1].configured, true);
  assert.equal('apiKey' in pub.clients[0], false);
  assert.equal('username' in pub.clients[0], false);
  assert.equal('password' in pub.clients[0], false);
  assert.equal(JSON.stringify(pub).includes('hunter2'), false);
  assert.equal(JSON.stringify(pub).includes('qbt_secret'), false);
});

test('defaultClient creates an qBittorrent client with the default storages', function () {
  const client = Config.defaultClient('qbittorrent', 1);
  assert.equal(client.type, 'qbittorrent');
  assert.equal(client.name, 'qBittorrent 2');
  assert.equal(client.authMode, 'api');
  assert.equal(client.storages.length, 2);
  assert.equal(client.autoMoveCompleted, true);
  assert.match(client.id, /^c_/);
});

test('folder rules normalize and categories win over tags', function () {
  const client = Config.normalizeClient({
    id: 'c_rules',
    serverUrls: ['http://10.0.0.5:8080'],
    authMode: 'none',
    folderRules: [
      { id: 'r1', match: 'tag', value: 'anime', savePath: ' /downloads/anime ', movePath: '/media/Anime' },
      { id: 'r2', match: 'category', value: ' Movies ', savePath: '/downloads/movies' },
      { id: 'r1', match: 'unknown', value: 'duplicate' }
    ]
  });

  assert.equal(client.folderRules.length, 3);
  assert.equal(client.folderRules[0].savePath, '/downloads/anime');
  assert.equal(client.folderRules[1].value, 'Movies');
  assert.notEqual(client.folderRules[0].id, client.folderRules[2].id);
  assert.equal(client.folderRules[2].match, 'category');

  const byCategory = Config.folderRuleForClient(client, 'movies', 'anime');
  assert.equal(byCategory.savePath, '/downloads/movies');
  assert.equal(byCategory.movePath, '');

  const byTag = Config.folderRuleForClient(client, '', 'watchsomuch, Anime');
  assert.equal(byTag.savePath, '/downloads/anime');
  assert.equal(byTag.movePath, '/media/Anime');

  assert.equal(Config.folderRuleForClient(client, 'tv', 'other'), null);
});

test('publicClient shares folder rules but no credentials', function () {
  const pub = Config.publicClient({
    id: 'c_rules',
    name: 'Rules',
    serverUrls: ['http://10.0.0.5:8080'],
    authMode: 'api',
    apiKey: 'qbt_secret',
    folderRules: [{ match: 'tag', value: '4k', savePath: '/downloads/4k' }]
  });

  assert.equal(pub.folderRules[0].value, '4k');
  assert.equal(pub.folderRules[0].savePath, '/downloads/4k');
  assert.equal('apiKey' in pub, false);
  assert.equal(JSON.stringify(pub).includes('qbt_secret'), false);
});
