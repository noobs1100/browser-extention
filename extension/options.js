'use strict';

(function () {
  const Config = self.Magnet2QBConfig;
  const $ = function (selector, scope) {
    return (scope || document).querySelector(selector);
  };

  let current = null;
  let dirty = false;
  let categoryCache = [];
  let defaultSavePath = '';

  function send(message) {
    return new Promise(function (resolve, reject) {
      try {
        chrome.runtime.sendMessage(message, function (response) {
          const error = chrome.runtime.lastError;
          if (error) {
            reject(new Error(error.message));
            return;
          }
          if (!response) {
            reject(new Error('The extension did not respond. Reload the page and try again.'));
            return;
          }
          resolve(response);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function setStatus(text, tone) {
    const element = $('#save-status');
    element.textContent = text;
    element.classList.toggle('is-dirty', tone === 'dirty');
    element.classList.toggle('is-saved', tone === 'saved');
  }

  function markDirty() {
    if (!current) return;
    dirty = true;
    setStatus('Unsaved changes', 'dirty');
    updateSetupState(collect());
  }

  function clearDirty() {
    dirty = false;
  }

  let toastTimer = null;

  function toast(message, tone) {
    const element = $('#toast');
    element.textContent = message;
    element.classList.toggle('is-error', tone === 'error');
    element.classList.add('is-visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      element.classList.remove('is-visible');
    }, tone === 'error' ? 7000 : 3500);
  }

  function updateSetupState(settings) {
    const pill = $('#setup-state');
    pill.classList.remove('is-ready', 'is-warn');
    if (Config.isConfigured(settings)) {
      pill.textContent = 'Ready';
      pill.classList.add('is-ready');
      return;
    }
    if (Config.serverAddresses(settings).length) {
      pill.textContent = settings.authMode === 'password' ? 'Needs login details' : 'Needs API key';
      pill.classList.add('is-warn');
      return;
    }
    pill.textContent = 'Setup needed';
    pill.classList.add('is-warn');
  }

  /* ------------------------------------------------------------------ */
  /* Storage rows                                                        */
  /* ------------------------------------------------------------------ */

  function storageRows() {
    return Array.prototype.slice.call(document.querySelectorAll('.storage-row'));
  }

  function storageValues() {
    return storageRows().map(function (row, index) {
      return {
        id: row.getAttribute('data-id') || Config.newId(),
        name: $('[data-field="name"]', row).value.trim() || 'Storage ' + (index + 1),
        category: $('[data-field="category"]', row).value.trim(),
        savePath: $('[data-field="savePath"]', row).value.trim(),
        movePath: $('[data-field="movePath"]', row).value.trim()
      };
    });
  }

  function updateDefaultOptions(preferred) {
    const rows = storageValues();
    const movie = $('#default-movie');
    const tv = $('#default-tv');
    const keepMovie = (preferred && preferred.defaultMovieStorage) || movie.value;
    const keepTv = (preferred && preferred.defaultTvStorage) || tv.value;

    [movie, tv].forEach(function (select) {
      const previous = select === movie ? keepMovie : keepTv;
      select.innerHTML = '';
      rows.forEach(function (row) {
        const option = document.createElement('option');
        option.value = row.id;
        option.textContent = row.name;
        select.appendChild(option);
      });
      if (rows.some(function (row) { return row.id === previous; })) {
        select.value = previous;
      } else if (rows.length) {
        select.value = rows[0].id;
      }
    });
  }

  function updatePathOptions() {
    const list = $('#path-options');
    const values = new Set();
    if (defaultSavePath) values.add(defaultSavePath);
    storageValues().forEach(function (row) {
      if (row.savePath) values.add(row.savePath);
      if (row.movePath) values.add(row.movePath);
    });
    list.innerHTML = '';
    Array.from(values).sort().forEach(function (value) {
      const option = document.createElement('option');
      option.value = value;
      list.appendChild(option);
    });
  }

  function setCategoryOptions(list) {
    categoryCache = list || [];
    const datalist = $('#category-options');
    datalist.innerHTML = '';
    categoryCache.forEach(function (item) {
      const option = document.createElement('option');
      option.value = item.name;
      datalist.appendChild(option);
    });
  }

  function attachRow(row) {
    if (!row.getAttribute('data-id')) row.setAttribute('data-id', Config.newId());
    $('[data-action="remove"]', row).addEventListener('click', function () {
      if (storageRows().length <= 1) {
        toast('Keep at least one storage location.', 'error');
        return;
      }
      row.remove();
      updateDefaultOptions();
      updatePathOptions();
      markDirty();
    });
    row.querySelectorAll('[data-field="name"]').forEach(function (input) {
      input.addEventListener('input', function () {
        updateDefaultOptions();
        updatePathOptions();
      });
    });
    row.querySelectorAll('input').forEach(function (input) {
      input.addEventListener('input', function () {
        updatePathOptions();
        markDirty();
      });
      input.addEventListener('change', markDirty);
    });
  }

  function addStorageRow(storage) {
    const template = $('#storage-template');
    const row = template.content.firstElementChild.cloneNode(true);
    row.setAttribute('data-id', storage && storage.id ? storage.id : Config.newId());
    $('[data-field="name"]', row).value = storage ? storage.name : '';
    $('[data-field="category"]', row).value = storage ? storage.category : '';
    $('[data-field="savePath"]', row).value = storage ? storage.savePath : '';
    $('[data-field="movePath"]', row).value = storage ? storage.movePath : '';
    attachRow(row);
    $('#storage-list').appendChild(row);
    return row;
  }

  function renderStorages(storages) {
    $('#storage-list').innerHTML = '';
    storages.forEach(addStorageRow);
  }

  /* ------------------------------------------------------------------ */
  /* Form                                                               */
  /* ------------------------------------------------------------------ */

  function updateAuthFields() {
    const modeEl = $('input[name="auth-mode"]:checked');
    const mode = modeEl ? modeEl.value : 'api';
    $('#api-fields').hidden = mode !== 'api';
    $('#password-fields').hidden = mode !== 'password';
    $('#none-fields').hidden = mode !== 'none';
  }

  function fillForm(settings) {
    const urls = settings.serverUrls && settings.serverUrls.length
      ? settings.serverUrls
      : (settings.serverUrl ? [settings.serverUrl] : []);
    $('#server-urls').value = urls.join('\n');
    $('input[name="auth-mode"][value="' + settings.authMode + '"]').checked = true;
    $('#api-key').value = settings.apiKey || '';
    $('#username').value = settings.username || '';
    $('#password').value = settings.password || '';
    $('#ask-before-adding').checked = settings.askBeforeAdding;
    $('#intercept-direct').checked = settings.interceptDirectDownload;
    $('#intercept-all-sites').checked = settings.interceptAllSites;
    $('#add-paused').checked = settings.addPaused;
    $('#auto-move').checked = settings.autoMoveCompleted;
    $('#tags').value = settings.tags || '';

    renderStorages(settings.storages);
    updateDefaultOptions(settings);
    updatePathOptions();
    updateAuthFields();
    updateSetupState(settings);
  }

  function collect() {
    const modeEl = $('input[name="auth-mode"]:checked');
    return Config.normalizeSettings({
      serverUrls: $('#server-urls').value.split(/\r?\n/).map(function (value) {
        return value.trim();
      }).filter(Boolean),
      authMode: modeEl ? modeEl.value : 'api',
      apiKey: $('#api-key').value,
      username: $('#username').value,
      password: $('#password').value,
      storages: storageValues(),
      defaultMovieStorage: $('#default-movie').value,
      defaultTvStorage: $('#default-tv').value,
      askBeforeAdding: $('#ask-before-adding').checked,
      addPaused: $('#add-paused').checked,
      interceptDirectDownload: $('#intercept-direct').checked,
      interceptAllSites: $('#intercept-all-sites').checked,
      autoMoveCompleted: $('#auto-move').checked,
      tags: $('#tags').value
    });
  }

  function validate(settings) {
    const invalid = settings.serverUrls.find(function (value) {
      return !Config.isHttpUrl(value);
    });
    if (invalid) {
      return '“' + invalid + '” is not a valid server address. Each line must start with http:// or https:// and include a host.';
    }
    const hasServer = Config.serverAddresses(settings).length > 0;
    if (hasServer && settings.authMode === 'api' && !settings.apiKey) {
      return 'Enter the qBittorrent API key, or switch to username and password.';
    }
    if (hasServer && settings.authMode === 'password' && (!settings.username || !settings.password)) {
      return 'Enter both the qBittorrent username and password.';
    }
    if (!settings.storages.length) {
      return 'Add at least one storage location.';
    }
    return '';
  }

  /* ------------------------------------------------------------------ */
  /* Test + save                                                         */
  /* ------------------------------------------------------------------ */

  function showTestResult(html, isError) {
    const element = $('#test-result');
    element.hidden = false;
    element.classList.toggle('is-error', !!isError);
    element.innerHTML = html;
  }

  async function testConnection() {
    const settings = collect();
    const problem = validate(settings);
    if (problem) {
      showTestResult(escapeHtml(problem), true);
      return;
    }

    const button = $('#test-connection');
    button.disabled = true;
    button.textContent = 'Testing…';
    try {
      const response = await send({ type: 'qb:test', settings: settings });
      if (!response.ok) throw new Error(response.error || 'Connection failed.');

      const result = response.result || {};
      defaultSavePath = result.defaultSavePath || '';
      setCategoryOptions(result.categories || []);
      updatePathOptions();

      const categoryNames = (result.categories || []).map(function (item) { return item.name; });
      const skipped = (result.tried || []).filter(function (item) {
        return !item.ok;
      }).map(function (item) {
        return item.error || Config.serverLabel(item.serverUrl);
      });
      showTestResult(
        '<strong>Connected.</strong> qBittorrent ' + escapeHtml(result.version || 'unknown') +
        ' · WebAPI ' + escapeHtml(result.apiVersion || 'unknown') + '<br>' +
        'Address: <code>' + escapeHtml(result.serverUrl || settings.serverUrl) + '</code><br>' +
        (skipped.length
          ? 'Skipped: ' + escapeHtml(skipped.join('; ')) + '<br>'
          : '') +
        'Default save path: <code>' + escapeHtml(result.defaultSavePath || 'not reported') + '</code><br>' +
        'Categories: ' + (categoryNames.length
          ? escapeHtml(categoryNames.join(', '))
          : 'none yet') +
        '.',
        false
      );
      toast('Connection works.');
    } catch (error) {
      showTestResult(escapeHtml(error.message || 'Connection failed.'), true);
    } finally {
      button.disabled = false;
      button.textContent = 'Test connection';
    }
  }

  async function save() {
    const settings = collect();
    const problem = validate(settings);
    if (problem) {
      toast(problem, 'error');
      return;
    }

    const button = $('#save');
    button.disabled = true;
    button.textContent = 'Saving…';
    try {
      const response = await send({ type: 'settings:save', settings: settings });
      if (!response.ok) throw new Error(response.error || 'Could not save settings.');
      current = response.settings;
      fillForm(current);
      updatePathOptions();
      clearDirty();
      setStatus('Settings saved', 'saved');
      toast('Settings saved.');
      refreshQueue();
    } catch (error) {
      toast(error.message || 'Could not save settings.', 'error');
    } finally {
      button.disabled = false;
      button.textContent = 'Save settings';
    }
  }

  async function load() {
    setStatus('Loading settings…');
    try {
      const response = await send({ type: 'settings:get' });
      if (!response.ok) throw new Error(response.error || 'Could not load settings.');
      current = Config.normalizeSettings(response.settings);
      fillForm(current);
      clearDirty();
      setStatus('Settings loaded');
      refreshQueue();
    } catch (error) {
      setStatus('Could not load settings', 'dirty');
      toast(error.message || 'Could not load settings.', 'error');
    }
  }

  /* ------------------------------------------------------------------ */
  /* Diagnostics                                                         */
  /* ------------------------------------------------------------------ */

  function relativeTime(timestamp) {
    if (!timestamp) return '';
    const diff = Date.now() - timestamp;
    if (diff < 60000) return 'just now';
    if (diff < 3600000) return Math.round(diff / 60000) + 'm ago';
    if (diff < 86400000) return Math.round(diff / 3600000) + 'h ago';
    return Math.round(diff / 86400000) + 'd ago';
  }

  function renderQueue(pending, history) {
    $('#queue-status').textContent = pending.length
      ? pending.length + (pending.length === 1 ? ' torrent' : ' torrents') + ' waiting to be moved.'
      : 'No pending moves.';

    const queue = $('#queue-list');
    queue.innerHTML = '';
    pending.forEach(function (item) {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'queue-name';
      name.textContent = item.name || item.hash;
      name.title = item.hash;
      const path = document.createElement('span');
      path.className = 'queue-path';
      path.textContent = '→ ' + item.to;
      li.appendChild(name);
      li.appendChild(path);
      if (item.lastError) {
        li.classList.add('is-error');
        li.title = item.lastError;
      }
      queue.appendChild(li);
    });

    const historyList = $('#history-list');
    historyList.innerHTML = '';
    if (!history.length) {
      const li = document.createElement('li');
      li.textContent = 'Nothing moved yet.';
      historyList.appendChild(li);
      return;
    }
    history.forEach(function (item) {
      const li = document.createElement('li');
      if (!item.ok) li.classList.add('is-error');
      const name = document.createElement('span');
      name.className = 'queue-name';
      name.textContent = item.name || item.hash;
      name.title = item.hash;
      const path = document.createElement('span');
      path.className = 'queue-path';
      path.textContent = (item.ok ? 'Moved to ' : 'Failed: ') + (item.to || '') +
        ' · ' + relativeTime(item.at);
      if (item.error) path.title = item.error;
      li.appendChild(name);
      li.appendChild(path);
      historyList.appendChild(li);
    });
  }

  async function refreshQueue() {
    try {
      const response = await send({ type: 'status:get' });
      if (!response.ok) return;
      renderQueue(response.pending || [], response.history || []);
    } catch (error) {
      /* Diagnostics are best-effort. */
    }
  }

  async function checkMoves() {
    const button = $('#check-moves');
    button.disabled = true;
    button.textContent = 'Checking…';
    try {
      const response = await send({ type: 'moves:check' });
      if (!response.ok) throw new Error(response.error || 'Could not check the queue.');
      const result = response.result || {};
      if (result.error) {
        toast(result.error, 'error');
      } else if (result.moved) {
        toast('Moved ' + result.moved + (result.moved === 1 ? ' torrent' : ' torrents') + '.');
      } else {
        toast(result.pending ? 'Nothing has finished yet.' : 'No pending moves.');
      }
      refreshQueue();
    } catch (error) {
      toast(error.message || 'Could not check the queue.', 'error');
    } finally {
      button.disabled = false;
      button.textContent = 'Check now';
    }
  }

  /* ------------------------------------------------------------------ */
  /* Wiring                                                              */
  /* ------------------------------------------------------------------ */

  function openWebUI() {
    const settings = collect();
    const addresses = Config.serverAddresses(settings);
    if (!addresses.length) {
      toast('Enter at least one valid WebUI address first.', 'error');
      return;
    }
    chrome.tabs.create({ url: addresses[0] });
  }

  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('input[name="auth-mode"]').forEach(function (input) {
      input.addEventListener('change', updateAuthFields);
    });

    document.querySelectorAll('input, select, textarea').forEach(function (input) {
      input.addEventListener('input', markDirty);
      input.addEventListener('change', markDirty);
    });

    $('#test-connection').addEventListener('click', testConnection);
    $('#open-webui').addEventListener('click', openWebUI);
    $('#save').addEventListener('click', save);
    $('#reload').addEventListener('click', load);

    $('#add-storage').addEventListener('click', function () {
      addStorageRow({ id: Config.newId(), name: '', category: '', savePath: '', movePath: '' });
      updateDefaultOptions();
      markDirty();
      const rows = storageRows();
      const last = rows[rows.length - 1];
      if (last) $('[data-field="name"]', last).focus();
    });

    $('#check-moves').addEventListener('click', checkMoves);

    $('#clear-moves').addEventListener('click', async function () {
      if (!window.confirm('Remove every torrent from the finished-download queue? They will stay where qBittorrent put them.')) {
        return;
      }
      try {
        const response = await send({ type: 'moves:clear' });
        if (!response.ok) throw new Error(response.error || 'Could not clear the queue.');
        toast('Finished-download queue cleared.');
        refreshQueue();
      } catch (error) {
        toast(error.message || 'Could not clear the queue.', 'error');
      }
    });

    $('#server-urls').addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        testConnection();
      }
    });

    document.addEventListener('keydown', function (event) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        save();
      }
    });

    window.addEventListener('beforeunload', function (event) {
      if (!dirty) return;
      event.preventDefault();
      event.returnValue = '';
    });

    load();
  });
})();
