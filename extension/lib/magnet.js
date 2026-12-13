/*
 * Magnet link helpers, shared by the content script and the service worker.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  root.Magnet2QBMagnet = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

  function decodeComponent(value) {
    const text = String(value == null ? '' : value).replace(/\+/g, ' ');
    try {
      return decodeURIComponent(text);
    } catch (error) {
      return text;
    }
  }

  function parseQuery(uri) {
    const source = String(uri || '');
    const index = source.indexOf('?');
    const query = index === -1 ? '' : source.slice(index + 1);
    const out = {};
    if (!query) return out;
    query.split('&').forEach(function (pair) {
      if (!pair) return;
      const eq = pair.indexOf('=');
      const key = decodeComponent(eq === -1 ? pair : pair.slice(0, eq)).toLowerCase();
      const value = eq === -1 ? '' : decodeComponent(pair.slice(eq + 1));
      if (!(key in out)) out[key] = value;
    });
    return out;
  }

  function allValues(uri, key) {
    const source = String(uri || '');
    const index = source.indexOf('?');
    const query = index === -1 ? '' : source.slice(index + 1);
    const values = [];
    if (!query) return values;
    query.split('&').forEach(function (pair) {
      if (!pair) return;
      const eq = pair.indexOf('=');
      const name = decodeComponent(eq === -1 ? pair : pair.slice(0, eq)).toLowerCase();
      if (name !== key.toLowerCase()) return;
      values.push(eq === -1 ? '' : decodeComponent(pair.slice(eq + 1)));
    });
    return values;
  }

  function base32ToHex(value) {
    const clean = String(value || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
    let bits = '';
    for (let i = 0; i < clean.length; i += 1) {
      const index = BASE32.indexOf(clean[i]);
      if (index === -1) return '';
      bits += index.toString(2).padStart(5, '0');
    }
    let hex = '';
    for (let i = 0; i + 4 <= bits.length; i += 4) {
      hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
    }
    return hex;
  }

  /*
   * Accepts a 40 character hex infohash or a 32 character base32 infohash and
   * returns lowercase hex. Returns '' when the value is not a valid hash.
   */
  function normalizeHash(value) {
    const text = String(value == null ? '' : value).trim();
    if (/^[0-9a-f]{40}$/i.test(text)) return text.toLowerCase();
    if (/^[a-z2-7]{32}$/i.test(text)) {
      const hex = base32ToHex(text);
      return /^[0-9a-f]{40}$/.test(hex) ? hex : '';
    }
    return '';
  }

  function parseMagnet(uri) {
    const source = String(uri == null ? '' : uri).trim();
    if (!/^magnet:\?/i.test(source)) return null;
    const query = parseQuery(source);
    let rawHash = '';
    allValues(source, 'xt').some(function (value) {
      const match = /^urn:btih:([^&]+)$/i.exec(value.trim());
      if (!match) return false;
      rawHash = match[1];
      return true;
    });
    const infoHash = rawHash ? normalizeHash(rawHash) : '';
    const trackers = [];
    allValues(source, 'tr').forEach(function (value) {
      value.split(/\s+/).forEach(function (tracker) {
        if (tracker) trackers.push(tracker);
      });
    });
    return {
      uri: source,
      infoHash: infoHash,
      rawHash: rawHash,
      name: query.dn || '',
      trackers: trackers
    };
  }

  function shortHash(hash) {
    const value = String(hash || '');
    return value ? value.slice(0, 8) : '';
  }

  return {
    parseMagnet: parseMagnet,
    parseQuery: parseQuery,
    normalizeHash: normalizeHash,
    shortHash: shortHash
  };
});
