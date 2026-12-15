'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const EXT = path.join(ROOT, 'extension');
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));

function exists(relative) {
  return fs.existsSync(path.join(EXT, relative));
}

test('manifest is MV3 and has the expected entry points', function () {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background.service_worker, 'background.js');
  assert.equal(manifest.action.default_popup, 'popup.html');
  assert.equal(manifest.options_ui.page, 'options.html');
  assert.ok(manifest.permissions.includes('storage'));
  assert.ok(manifest.permissions.includes('alarms'));
});

test('every file referenced by the manifest exists', function () {
  const referenced = [];
  referenced.push(manifest.background.service_worker);
  referenced.push(manifest.action.default_popup);
  referenced.push(manifest.options_ui.page);
  Object.values(manifest.icons).forEach(function (value) { referenced.push(value); });
  Object.values(manifest.action.default_icon).forEach(function (value) { referenced.push(value); });
  manifest.content_scripts.forEach(function (entry) {
    (entry.js || []).forEach(function (value) { referenced.push(value); });
    (entry.css || []).forEach(function (value) { referenced.push(value); });
  });

  referenced.forEach(function (file) {
    assert.ok(exists(file), 'Missing manifest file: ' + file);
  });
});

test('content script covers WatchSoMuch', function () {
  const matches = manifest.content_scripts[0].matches.join(' ');
  assert.match(matches, /watchsomuch\.to/);
  assert.match(matches, /watchsomuch\.com/);
});

test('a second content script covers other websites but not WatchSoMuch twice', function () {
  const entry = manifest.content_scripts.find(function (item) {
    return item.matches.includes('*://*/*');
  });
  assert.ok(entry, 'all-sites content script is registered');
  assert.ok(entry.exclude_matches.some(function (item) { return item.includes('watchsomuch.to'); }));
});

test('options page accepts a list of clients and server addresses', function () {
  const html = fs.readFileSync(path.join(EXT, 'options.html'), 'utf8');
  const js = fs.readFileSync(path.join(EXT, 'options.js'), 'utf8');
  assert.match(html, /id="client-list"/);
  assert.match(html, /id="add-client"/);
  assert.match(html, /data-field="serverUrls"/);
  assert.match(html, /One address per line/);
  assert.match(js, /serverUrls:/);
  assert.match(js, /clients: clients/);
});

test('package.json version matches the manifest version', function () {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, manifest.version);
});

test('popup version placeholder matches the manifest version', function () {
  const html = fs.readFileSync(path.join(EXT, 'popup.html'), 'utf8');
  assert.match(html, new RegExp('v' + manifest.version.replace(/\./g, '\\.')));
});

test('no inline script tags in extension pages', function () {
  ['options.html', 'popup.html'].forEach(function (file) {
    const html = fs.readFileSync(path.join(EXT, file), 'utf8');
    const scripts = html.match(/<script\b[^>]*>/gi) || [];
    scripts.forEach(function (tag) {
      assert.match(tag, /src=/, 'Inline script in ' + file);
    });
  });
});

test('options page lets each client define category and tag folder rules', function () {
  const html = fs.readFileSync(path.join(EXT, 'options.html'), 'utf8');
  const js = fs.readFileSync(path.join(EXT, 'options.js'), 'utf8');
  assert.match(html, /id="folder-rule-template"/);
  assert.match(html, /data-role="rule-list"/);
  assert.match(html, /data-action="add-rule"/);
  assert.match(js, /folderRules: ruleValues\(card\)/);
  assert.match(js, /folderRuleForClient|renderRules/);
});

test('popup lists the configured clients', function () {
  const html = fs.readFileSync(path.join(EXT, 'popup.html'), 'utf8');
  const js = fs.readFileSync(path.join(EXT, 'popup.js'), 'utf8');
  assert.match(html, /id="client-list"/);
  assert.match(js, /renderClients/);
  assert.match(js, /client\.activeServer/);
});
