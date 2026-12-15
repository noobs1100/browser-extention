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

  const CLIENT_TYPES = [
    { id: 'qbittorrent', name: 'qBittorrent', defaultPort: 8080 }
  ];

  const DEFAULT_STORAGES = [
    { id: 'movies', name: 'Movies', category: 'movies', savePath: '', movePath: '' },
    { id: 'tv', name: 'TV Shows', category: 'tv', savePath: '', movePath: '' }
  ];

  const DEFAULT_SETTINGS = {
    clients: [],
    lastClientId: '',
    askBeforeAdding: true,
    addPaused: false,
    interceptDirectDownload: true,
    interceptAllSites: false,

    /* Legacy single-client fields, kept so older settings migrate cleanly. */
    serverUrl: '',
    serverUrls: [],
    authMode: 'api',
    apiKey: '',
    username: '',
    password: '',
    storages: DEFAULT_STORAGES,
    defaultMovieStorage: 'movies',
    defaultTvStorage: 'tv',
    autoMoveCompleted: true,
    tags: 'watchsomuch'
  };

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function defaultClient(type, index) {
    const label = clientTypeName(type);
    const number = typeof index === 'number' && index > 0 ? ' ' + (index + 1) : '';
    return {
      id: newClientId(),
      type: 'qbittorrent',
      name: label + number,
      serverUrls: [],
      authMode: 'api',
      apiKey: '',
      username: '',
      password: '',
      storages: clone(DEFAULT_STORAGES),
      folderRules: [],
      defaultMovieStorage: 'movies',
      defaultTvStorage: 'tv',
      autoMoveCompleted: true,
      tags: 'watchsomuch'
    };
  }

  function cloneDefaults() {
    const value = clone(DEFAULT_SETTINGS);
    value.clients = [defaultClient('qbittorrent', 0)];
    return value;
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

  function newClientId() {
    return 'c_' + Math.random().toString(36).slice(2, 10);
  }

  function newRuleId() {
    return 'r_' + Math.random().toString(36).slice(2, 10);
  }

  function clientTypeName(type) {
    const found = CLIENT_TYPES.find(function (item) { return item.id === type; });
    return found ? found.name : 'qBittorrent';
  }

  function normalizeStorages(raw) {
    const storages = Array.isArray(raw) ? raw : [];
    const seen = new Set();
    const list = storages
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

    if (!list.length) {
      return clone(DEFAULT_STORAGES);
    }
    return list;
  }

  function normalizeFolderRules(raw) {
    const rules = Array.isArray(raw) ? raw : [];
    const seen = new Set();
    return rules
      .filter(function (item) {
        return item && typeof item === 'object';
      })
      .map(function (item) {
        let id = asString(item.id).trim() || newRuleId();
        while (seen.has(id)) id = newRuleId();
        seen.add(id);
        return {
          id: id,
          match: item.match === 'tag' ? 'tag' : 'category',
          value: asString(item.value).trim(),
          savePath: asString(item.savePath).trim(),
          movePath: asString(item.movePath).trim()
        };
      });
  }

  function normalizeClient(raw, index) {
    const input = raw && typeof raw === 'object' ? raw : {};
    const type = 'qbittorrent';
    const label = clientTypeName(type);
    const number = typeof index === 'number' && index > 0 ? ' ' + (index + 1) : '';
    const authMode = input.authMode === 'password' || input.authMode === 'none'
      ? input.authMode
      : 'api';

    const storages = normalizeStorages(input.storages);
    const ids = new Set(storages.map(function (item) { return item.id; }));
    let defaultMovieStorage = asString(input.defaultMovieStorage);
    let defaultTvStorage = asString(input.defaultTvStorage);
    if (!ids.has(defaultMovieStorage)) defaultMovieStorage = storages[0].id;
    if (!ids.has(defaultTvStorage)) defaultTvStorage = storages[0].id;

    return {
      id: asString(input.id).trim() || newClientId(),
      type: type,
      name: asString(input.name).trim() || label + number,
      serverUrls: normalizeServerUrls(input.serverUrls, input.serverUrl),
      authMode: authMode,
      apiKey: asString(input.apiKey).trim(),
      username: asString(input.username).trim(),
      password: asString(input.password),
      storages: storages,
      folderRules: normalizeFolderRules(input.folderRules),
      defaultMovieStorage: defaultMovieStorage,
      defaultTvStorage: defaultTvStorage,
      autoMoveCompleted: asBool(input.autoMoveCompleted, true),
      tags: asString(input.tags).trim()
    };
  }

  function clientFromLegacy(raw) {
    return normalizeClient({
      id: raw.clientId,
      type: 'qbittorrent',
      name: raw.clientName || 'qBittorrent',
      serverUrl: raw.serverUrl,
      serverUrls: raw.serverUrls,
      authMode: raw.authMode,
      apiKey: raw.apiKey,
      username: raw.username,
      password: raw.password,
      storages: raw.storages,
      folderRules: raw.folderRules,
      defaultMovieStorage: raw.defaultMovieStorage,
      defaultTvStorage: raw.defaultTvStorage,
      autoMoveCompleted: raw.autoMoveCompleted,
      tags: raw.tags
    }, 0);
  }

  function normalizeSettings(raw) {
    const base = cloneDefaults();
    const input = raw && typeof raw === 'object' ? raw : {};
    const merged = Object.assign(base, input);

    const rawClients = Array.isArray(input.clients) && input.clients.length
      ? input.clients
      : [clientFromLegacy(Object.assign({}, merged, input))];

    const seen = new Set();
    merged.clients = rawClients
      .filter(function (item) { return item && typeof item === 'object'; })
      .map(function (item, index) {
        const client = normalizeClient(item, index);
        while (seen.has(client.id)) client.id = newClientId();
        seen.add(client.id);
        return client;
      });

    if (!merged.clients.length) {
      merged.clients = [normalizeClient(defaultClient('qbittorrent', 0), 0)];
    }

    if (!seen.has(merged.lastClientId)) merged.lastClientId = merged.clients[0].id;

    merged.askBeforeAdding = asBool(merged.askBeforeAdding, true);
    merged.addPaused = asBool(merged.addPaused, false);
    merged.interceptDirectDownload = asBool(merged.interceptDirectDownload, true);
    merged.interceptAllSites = asBool(merged.interceptAllSites, false);

    /* Legacy mirrors of the first client. */
    const first = merged.clients[0];
    merged.serverUrl = first.serverUrls[0] || '';
    merged.serverUrls = first.serverUrls;
    merged.authMode = first.authMode;
    merged.apiKey = first.apiKey;
    merged.username = first.username;
    merged.password = first.password;
    merged.storages = first.storages;
    merged.defaultMovieStorage = first.defaultMovieStorage;
    merged.defaultTvStorage = first.defaultTvStorage;
    merged.autoMoveCompleted = first.autoMoveCompleted;
    merged.tags = first.tags;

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

  /* Only usable addresses, in the user's preferred order. */
  function clientAddresses(client) {
    const value = normalizeClient(client, 0);
    return value.serverUrls.filter(isHttpUrl);
  }

  function serverAddresses(settings) {
    const value = normalizeSettings(settings);
    return clientAddresses(value.clients[0]);
  }

  function isClientConfigured(client) {
    const value = normalizeClient(client, 0);
    if (!clientAddresses(value).length) return false;
    if (value.authMode === 'api') return !!value.apiKey;
    if (value.authMode === 'none') return true;
    return !!value.username && !!value.password;
  }

  function isConfigured(settings) {
    const value = normalizeSettings(settings);
    return value.clients.some(isClientConfigured);
  }

  function clientById(settings, id) {
    const value = normalizeSettings(settings);
    if (!id) return null;
    return value.clients.find(function (client) {
      return client.id === id;
    }) || null;
  }

  function configuredClients(settings) {
    const value = normalizeSettings(settings);
    return value.clients.filter(isClientConfigured);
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

  function storageForClient(client, type) {
    const value = normalizeClient(client, 0);
    const id = type === 'tv' ? value.defaultTvStorage : value.defaultMovieStorage;
    return value.storages.find(function (item) {
      return item.id === id;
    }) || value.storages[0] || null;
  }

  function storageByIdInClient(client, id) {
    const value = normalizeClient(client, 0);
    return value.storages.find(function (item) {
      return item.id === id;
    }) || null;
  }

  function splitTags(value) {
    return asString(value).split(',').map(function (item) {
      return item.trim();
    }).filter(Boolean);
  }

  /*
   * A folder rule overrides the storage location's folders for a matching
   * category or tag. Categories win over tags because they are more specific.
   */
  function folderRuleForClient(client, category, tags) {
    const value = normalizeClient(client, 0);
    const wanted = asString(category).trim().toLowerCase();
    if (wanted) {
      const byCategory = value.folderRules.find(function (rule) {
        return rule.match === 'category' && rule.value.toLowerCase() === wanted;
      });
      if (byCategory) return byCategory;
    }

    const wantedTags = splitTags(tags).map(function (item) {
      return item.toLowerCase();
    });
    for (let i = 0; i < wantedTags.length; i += 1) {
      const rule = value.folderRules.find(function (item) {
        return item.match === 'tag' && item.value.toLowerCase() === wantedTags[i];
      });
      if (rule) return rule;
    }
    return null;
  }

  /* First-client helpers retained for old callers and tests. */
  function storageFor(settings, type) {
    const value = normalizeSettings(settings);
    return storageForClient(value.clients[0], type);
  }

  function storageById(settings, id) {
    const value = normalizeSettings(settings);
    return storageByIdInClient(value.clients[0], id);
  }

  function publicClient(client) {
    const value = normalizeClient(client, 0);
    return {
      id: value.id,
      type: value.type,
      typeName: clientTypeName(value.type),
      name: value.name,
      serverUrl: value.serverUrls[0] || '',
      serverUrls: value.serverUrls,
      serverLabel: serverLabel(value.serverUrls[0]),
      storages: value.storages,
      folderRules: value.folderRules,
      defaultMovieStorage: value.defaultMovieStorage,
      defaultTvStorage: value.defaultTvStorage,
      autoMoveCompleted: value.autoMoveCompleted,
      tags: value.tags,
      configured: isClientConfigured(value)
    };
  }

  /*
   * Settings safe to hand to a content script: no credentials, no password.
   * It still contains server URLs because the success screen links to the
   * WebUI.
   */
  function publicSettings(settings) {
    const value = normalizeSettings(settings);
    const clients = value.clients.map(publicClient);
    const first = value.clients[0];
    return {
      clients: clients,
      lastClientId: value.lastClientId,
      configuredClients: clients.filter(function (item) { return item.configured; }).length,
      serverUrl: first.serverUrls[0] || '',
      serverUrls: first.serverUrls,
      serverLabel: serverLabel(first.serverUrls[0]),
      storages: first.storages,
      defaultMovieStorage: first.defaultMovieStorage,
      defaultTvStorage: first.defaultTvStorage,
      askBeforeAdding: value.askBeforeAdding,
      addPaused: value.addPaused,
      interceptDirectDownload: value.interceptDirectDownload,
      interceptAllSites: value.interceptAllSites,
      autoMoveCompleted: first.autoMoveCompleted,
      autoMoveAny: value.clients.some(function (client) { return client.autoMoveCompleted; }),
      tags: first.tags,
      configured: clients.some(function (item) { return item.configured; })
    };
  }

  return {
    CLIENT_TYPES: CLIENT_TYPES,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    cloneDefaults: cloneDefaults,
    defaultClient: defaultClient,
    normalizeClient: normalizeClient,
    normalizeSettings: normalizeSettings,
    normalizeFolderRules: normalizeFolderRules,
    isConfigured: isConfigured,
    isClientConfigured: isClientConfigured,
    configuredClients: configuredClients,
    clientById: clientById,
    isHttpUrl: isHttpUrl,
    clientAddresses: clientAddresses,
    serverAddresses: serverAddresses,
    originPattern: originPattern,
    serverLabel: serverLabel,
    clientTypeName: clientTypeName,
    storageFor: storageFor,
    storageForClient: storageForClient,
    storageById: storageById,
    storageByIdInClient: storageByIdInClient,
    folderRuleForClient: folderRuleForClient,
    splitTags: splitTags,
    publicClient: publicClient,
    publicSettings: publicSettings,
    newId: newId,
    newClientId: newClientId,
    newRuleId: newRuleId
  };
});
