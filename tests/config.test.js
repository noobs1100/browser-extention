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
  assert.equal(Config.isConfigured({ serverUrl: 'http://x', authMode: 'password', username: 'admin' }), true);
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
