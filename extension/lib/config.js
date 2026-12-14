/*
 * Shared settings helpers.
 *
 * Loaded as a classic script in the service worker, content script, options
 * page and popup. Also exported for the Node tests.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  root.Magnet2QBConfig = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_STORAGES = [
    { id: 'movies', name: 'Movies', category: 'movies', savePath: '', movePath: '' },
    { id: 'tv', name: 'TV Shows', category: 'tv', savePath: '', movePath: '' }
  ];

  const DEFAULT_SETTINGS = {
    serverUrl: '',
    serverUrls: [],
    authMode: 'api',
    apiKey: '',
    username: '',
    password: '',
    storages: DEFAULT_STORAGES,
    defaultMovieStorage: 'movies',
    defaultTvStorage: 'tv',
    askBeforeAdding: true,
    addPaused: false,
    interceptDirectDownload: true,
    interceptAllSites: false,
    autoMoveCompleted: true,
    tags: 'watchsomuch'
  };

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function cloneDefaults() {
    return clone(DEFAULT_SETTINGS);
  }

  function asString(value) {
    return typeof value === 'string' ? value : value == null ? '' : String(value);
  }

  function asBool(value, fallback) {
    return typeof value === 'boolean' ? value : fallback;
  }

  function cleanServerUrl(value) {
    return asString(value).trim().replace(/\/+$/, '');
  }

  /*
   * serverUrls is the canonical list; serverUrl mirrors the first entry so
   * settings from older versions (and anything that still reads one address)
   * keep working.
   */
  function normalizeServerUrls(raw, legacy) {
    const list = [];
    const add = function (value) {
      const text = cleanServerUrl(value);
      if (text && list.indexOf(text) === -1) list.push(text);
    };
    if (Array.isArray(raw)) {
      raw.forEach(add);
    } else if (typeof raw === 'string') {
      raw.split(/\r?\n/).forEach(add);
    }
    add(legacy);
    return list;
  }

  function newId() {
    return 's_' + Math.random().toString(36).slice(2, 10);
  }

  function normalizeSettings(raw) {
    const base = cloneDefaults();
    const input = raw && typeof raw === 'object' ? raw : {};
    const merged = Object.assign(base, input);
    const defaultStorages = clone(DEFAULT_SETTINGS).storages;

    merged.serverUrl = asString(merged.serverUrl).trim().replace(/\/+$/, '');
    merged.serverUrls = normalizeServerUrls(merged.serverUrls, merged.serverUrl);
    merged.serverUrl = merged.serverUrls[0] || '';
    merged.apiKey = asString(merged.apiKey).trim();
    merged.username = asString(merged.username).trim();
    merged.password = asString(merged.password);
    merged.authMode = merged.authMode === 'password' || merged.authMode === 'none'
      ? merged.authMode
      : 'api';
    merged.askBeforeAdding = asBool(merged.askBeforeAdding, true);
    merged.addPaused = asBool(merged.addPaused, false);
    merged.interceptDirectDownload = asBool(merged.interceptDirectDownload, true);
    merged.interceptAllSites = asBool(merged.interceptAllSites, false);
    merged.autoMoveCompleted = asBool(merged.autoMoveCompleted, true);
    merged.tags = asString(merged.tags).trim();

    const storages = Array.isArray(merged.storages) ? merged.storages : defaultStorages;
    const seen = new Set();
    merged.storages = storages
      .filter(function (item) {
        return item && typeof item === 'object';
      })
      .map(function (item, index) {
        let id = asString(item.id).trim() || newId();
        while (seen.has(id)) id = newId();
        seen.add(id);
        return {
          id: id,
          name: asString(item.name).trim() || 'Storage ' + (index + 1),
          category: asString(item.category).trim(),
          savePath: asString(item.savePath).trim(),
          movePath: asString(item.movePath).trim()
        };
      });

    if (!merged.storages.length) {
      merged.storages = clone(defaultStorages);
      merged.storages.forEach(function (item) {
        seen.add(item.id);
      });
    }

    const ids = new Set(merged.storages.map(function (item) {
      return item.id;
    }));

    if (!ids.has(merged.defaultMovieStorage)) merged.defaultMovieStorage = merged.storages[0].id;
    if (!ids.has(merged.defaultTvStorage)) merged.defaultTvStorage = merged.storages[0].id;

    return merged;
  }

  function isHttpUrl(value) {
    try {
      const url = new URL(asString(value).trim());
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch (error) {
      return false;
    }
  }

  /* Only usable WebUI addresses, in the user's preferred order. */
  function serverAddresses(settings) {
    const value = normalizeSettings(settings);
    return value.serverUrls.filter(isHttpUrl);
  }

  function isConfigured(settings) {
    const value = normalizeSettings(settings);
    if (!serverAddresses(value).length) return false;
    if (value.authMode === 'api') return !!value.apiKey;
    if (value.authMode === 'none') return true;
    return !!value.username;
  }

  /*
   * Host permission pattern for the server. Match patterns do not support
   * ports, so the port is deliberately dropped: one pattern covers every port
   * on that host.
   */
  function originPattern(value) {
    try {
      const url = new URL(asString(value).trim());
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      return url.protocol + '//' + url.hostname + '/*';
    } catch (error) {
      return null;
    }
  }

  function serverLabel(value) {
    try {
      return new URL(asString(value).trim()).host;
    } catch (error) {
      return asString(value);
    }
  }

  function storageFor(settings, type) {
    const value = normalizeSettings(settings);
    const id = type === 'tv' ? value.defaultTvStorage : value.defaultMovieStorage;
    return value.storages.find(function (item) {
      return item.id === id;
    }) || value.storages[0] || null;
  }

  function storageById(settings, id) {
    const value = normalizeSettings(settings);
    return value.storages.find(function (item) {
      return item.id === id;
    }) || null;
  }

  /*
   * Settings safe to hand to a content script: no credentials, no password.
   * It still contains the server URL because the success screen links to the
   * WebUI.
   */
  function publicSettings(settings) {
    const value = normalizeSettings(settings);
    return {
      serverUrl: value.serverUrl,
      serverUrls: value.serverUrls,
      serverLabel: serverLabel(value.serverUrl),
      storages: value.storages,
      defaultMovieStorage: value.defaultMovieStorage,
      defaultTvStorage: value.defaultTvStorage,
      askBeforeAdding: value.askBeforeAdding,
      addPaused: value.addPaused,
      interceptDirectDownload: value.interceptDirectDownload,
      interceptAllSites: value.interceptAllSites,
      autoMoveCompleted: value.autoMoveCompleted,
      tags: value.tags,
      configured: isConfigured(value)
    };
  }

  return {
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    cloneDefaults: cloneDefaults,
    normalizeSettings: normalizeSettings,
    isConfigured: isConfigured,
    isHttpUrl: isHttpUrl,
    serverAddresses: serverAddresses,
    originPattern: originPattern,
    serverLabel: serverLabel,
    storageFor: storageFor,
    storageById: storageById,
    publicSettings: publicSettings,
    newId: newId
  };
});
