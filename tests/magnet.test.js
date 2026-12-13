'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Magnet = require('../extension/lib/magnet.js');

const HEX = '2a0dedd467fa6b2f8718e85c0d29ac63b662aacb';

test('parses a hex magnet with display name and trackers', function () {
  const uri = 'magnet:?xt=urn:btih:' + HEX.toUpperCase() +
    '&dn=Clayface%20%282026%29%20%5B1080p%5D&tr=udp%3A%2F%2Ftracker.example%3A80&tr=wss%3A%2F%2Ftracker.example';
  const parsed = Magnet.parseMagnet(uri);
  assert.ok(parsed);
  assert.equal(parsed.infoHash, HEX);
  assert.equal(parsed.name, 'Clayface (2026) [1080p]');
  assert.deepEqual(parsed.trackers, ['udp://tracker.example:80', 'wss://tracker.example']);
});

test('converts a base32 infohash to hex', function () {
  const parsed = Magnet.parseMagnet('magnet:?xt=urn:btih:MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U');
  assert.equal(parsed.infoHash, '6162636465666768696a6b6c6d6e6f7071727374');
});

test('finds the btih entry when other xt values come first', function () {
  const parsed = Magnet.parseMagnet(
    'magnet:?xt=urn:btmh:1220deadbeef&xt=urn:btih:' + HEX + '&dn=Example'
  );
  assert.equal(parsed.infoHash, HEX);
  assert.equal(parsed.rawHash, HEX);
});

test('all trackers are collected, including repeated tr parameters', function () {
  const parsed = Magnet.parseMagnet(
    'magnet:?xt=urn:btih:' + HEX + '&tr=udp%3A%2F%2Fa%3A1&tr=udp%3A%2F%2Fb%3A2%20udp%3A%2F%2Fc%3A3'
  );
  assert.deepEqual(parsed.trackers, ['udp://a:1', 'udp://b:2', 'udp://c:3']);
});

test('normalizeHash handles invalid values', function () {
  assert.equal(Magnet.normalizeHash(''), '');
  assert.equal(Magnet.normalizeHash('not-a-hash'), '');
  assert.equal(Magnet.normalizeHash('0'.repeat(39)), '');
  assert.equal(Magnet.normalizeHash('A'.repeat(32)), '0'.repeat(40));
});

test('parseMagnet rejects non-magnet links', function () {
  assert.equal(Magnet.parseMagnet('https://example.com'), null);
  assert.equal(Magnet.parseMagnet('magnet:?dn=NoHash').infoHash, '');
  assert.equal(Magnet.parseMagnet('magnet:?xt=urn:btih:not-a-hash').infoHash, '');
});

test('parseQuery decodes plus signs as spaces and keeps the first duplicate', function () {
  const query = Magnet.parseQuery('magnet:?xt=a&dn=Hello+World&dn=second');
  assert.equal(query.dn, 'Hello World');
  assert.equal(query.xt, 'a');
});

test('shortHash only truncates non-empty values', function () {
  assert.equal(Magnet.shortHash(HEX), '2a0dedd4');
  assert.equal(Magnet.shortHash(''), '');
});
