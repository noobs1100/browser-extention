'use strict';

(function () {
  const Config = self.Magnet2QBConfig;
  const $ = function (selector, scope) {
    return (scope || document).querySelector(selector);
  };
  const $$ = function (selector, scope) {
    return Array.prototype.slice.call((scope || document).querySelectorAll(selector));
  };

  let current = null;
  let dirty = false;
  let page = location.hash === '#aria' ? 'aria' : 'connection';
  let selectedId = '';
  let revision = 0;

  function showPage(next, id) {
    page = next;
    $('#aria').hidden = page !== 'aria';
    const group = ['connection', 'aria'].includes(page) ? 'connection' : page === 'queue' ? 'queue' : 'folders';
    $$('[data-main]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.main === group)));
    $('#subnav').hidden = group === 'queue';
    $$('[data-page]').forEach(button => {
      button.hidden = ['connection', 'aria'].includes(button.dataset.page) !== (group === 'connection');
    });
    $('#backup').hidden = page !== 'backup';
    $('#active').hidden = page !== 'queue';
    if (page === 'queue') document.dispatchEvent(new Event('show-jobs'));
    $('.savebar').hidden = $('#setup-state').hidden = ['aria', 'backup', 'queue'].includes(page);
    const cards = clientCards();
    const selected = cards.find(card => card.dataset.clientId === (id || selectedId)) || cards[0];
    selectedId = selected ? selected.dataset.clientId : '';
    const picker = $('#client-picker');
    picker.replaceChildren();
    cards.forEach(function (card) {
      picker.add(new Option(clientName(card), card.dataset.clientId));
      card.hidden = card !== selected;
      $('[data-action="remove-client"]', card).hidden = cards.length === 1;
      $$('[data-panel]', card).forEach(panel => { panel.hidden = panel.dataset.panel !== page; });
    });
    picker.value = selectedId;
    picker.hidden = cards.length < 2 && page === 'connection';
    picker.disabled = cards.length < 2;
    $('#add-client').hidden = page !== 'connection';
    $('#servers').hidden = page !== 'connection' && page !== 'folders';
    $('#behavior').hidden = page !== 'behavior';
    $('#queue').hidden = page !== 'queue';
    $$('[data-page]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.page === page)));
    if (page === 'queue') refreshQueue();
    updatePathOptions();
    setCategoryOptions(selected && selected.categories);
  }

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
    revision += 1;
    $('#reload').disabled = saving;
    $('#save').disabled = saving;
    setStatus('Unsaved changes', 'dirty');
    updateSetupState(collect());
  }

  function clearDirty() {
    dirty = false;
    $('#reload').disabled = true;
    $('#save').disabled = true;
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
    const configured = Config.configuredClients(settings);
    if (configured.length) {
      pill.textContent = configured.length === settings.clients.length ? 'Configured' : configured.length + ' of ' + settings.clients.length + ' configured';
      pill.classList.add('is-ready');
      return;
    }
    const withAddresses = settings.clients.filter(function (client) {
      return Config.clientAddresses(client).length;
    });
    pill.textContent = withAddresses.length ? 'Needs credentials' : 'Setup needed';
    pill.classList.add('is-warn');
  }

  /* ------------------------------------------------------------------ */
  /* Client cards                                                        */
  /* ------------------------------------------------------------------ */

  function clientCards() {
    return $$('.client-card');
  }

  function clientName(card) {
    return $('[data-field="name"]', card).value.trim() || 'qBittorrent';
  }

  function nextClientName() {
    const names = new Set(clientCards().map(function (card) {
      return clientName(card).toLowerCase();
    }));
    if (!names.has('qbittorrent')) return 'qBittorrent';
    let number = 2;
    while (names.has('qbittorrent ' + number)) number += 1;
    return 'qBittorrent ' + number;
  }

  function updateAuthFields(card) {
    const mode = $('[data-field="authMode"]', card).value;
    $$('[data-auth]', card).forEach(function (element) {
      element.hidden = element.getAttribute('data-auth') !== mode;
    });
  }

  /* ------------------------------------------------------------------ */
  /* Storage rows                                                        */
  /* ------------------------------------------------------------------ */

  function storageRows(card) {
    return $$('.storage-row', card);
  }

  function storageValues(card) {
    return storageRows(card).map(function (row, index) {
      return {
        id: row.getAttribute('data-id') || Config.newId(),
        name: $('[data-field="name"]', row).value.trim() || 'Storage ' + (index + 1),
        category: $('[data-field="category"]', row).value.trim(),
        savePath: $('[data-field="savePath"]', row).value.trim(),
        movePath: $('[data-field="movePath"]', row).value.trim()
      };
    });
  }

  function updateDefaultOptions(card, preferred) {
    const rows = storageValues(card);
    const movie = $('[data-field="defaultMovieStorage"]', card);
    const tv = $('[data-field="defaultTvStorage"]', card);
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
    clientCards().forEach(function (card) {
      if (card.dataset.clientId !== selectedId) return;
      if (card.defaultSavePath) values.add(card.defaultSavePath);
      storageValues(card).forEach(function (row) {
        if (row.savePath) values.add(row.savePath);
        if (row.movePath) values.add(row.movePath);
      });
      ruleValues(card).forEach(function (rule) {
        if (rule.savePath) values.add(rule.savePath);
        if (rule.movePath) values.add(rule.movePath);
      });
    });
    list.innerHTML = '';
    Array.from(values).sort().forEach(function (value) {
      const option = document.createElement('option');
      option.value = value;
      list.appendChild(option);
    });
  }

  function setCategoryOptions(list) {
    const datalist = $('#category-options');
    datalist.innerHTML = '';
    (list || []).forEach(function (item) {
      const option = document.createElement('option');
      option.value = item.name;
      datalist.appendChild(option);
    });
  }

  function attachStorageRow(row, card) {
    if (!row.getAttribute('data-id')) row.setAttribute('data-id', Config.newId());
    $('[data-action="remove"]', row).addEventListener('click', function () {
      if (storageRows(card).length <= 1) {
        toast('Keep at least one storage location per client.', 'error');
        return;
      }
      row.remove();
      updateDefaultOptions(card);
      updatePathOptions();
      markDirty();
    });
    $('[data-field="name"]', row).addEventListener('input', function () {
      updateDefaultOptions(card);
      updatePathOptions();
    });
    $$('input', row).forEach(function (input) {
      input.addEventListener('input', function () {
        updatePathOptions();
        markDirty();
      });
      input.addEventListener('change', markDirty);
    });
  }

  function addStorageRow(card, storage) {
    const template = $('#storage-template');
    const row = template.content.firstElementChild.cloneNode(true);
    row.setAttribute('data-id', storage && storage.id ? storage.id : Config.newId());
    $('[data-field="name"]', row).value = storage ? storage.name : '';
    $('[data-field="category"]', row).value = storage ? storage.category : '';
    $('[data-field="savePath"]', row).value = storage ? storage.savePath : '';
    $('[data-field="movePath"]', row).value = storage ? storage.movePath : '';
    attachStorageRow(row, card);
    $('[data-role="storage-list"]', card).appendChild(row);
    return row;
  }

  function renderStorages(card, storages) {
    $('[data-role="storage-list"]', card).innerHTML = '';
    (storages || []).forEach(function (storage) {
      addStorageRow(card, storage);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Category and tag folder rules                                       */
  /* ------------------------------------------------------------------ */

  function ruleRows(card) {
    return $$('.rule-row', card);
  }

  function ruleValues(card) {
    return ruleRows(card).map(function (row) {
      return {
        id: row.getAttribute('data-id') || Config.newRuleId(),
        match: $('[data-field="match"]', row).value === 'tag' ? 'tag' : 'category',
        value: $('[data-field="value"]', row).value.trim(),
        savePath: $('[data-field="savePath"]', row).value.trim(),
        movePath: $('[data-field="movePath"]', row).value.trim()
      };
    });
  }

  function updateRuleCount(card) {
    const count = ruleRows(card).length;
    $('[data-role="rule-count"]', card).textContent = count ? '(' + count + ')' : '';
  }

  function attachRuleRow(row, card) {
    const match = $('[data-field="match"]', row);
    const value = $('[data-field="value"]', row);
    function updateMatch() {
      value.placeholder = match.value === 'tag' ? 'Tag name' : 'Category name';
      if (match.value === 'tag') value.removeAttribute('list');
      else value.setAttribute('list', 'category-options');
    }
    updateMatch();
    match.addEventListener('change', updateMatch);
    if (!row.getAttribute('data-id')) row.setAttribute('data-id', Config.newRuleId());
    $('[data-action="remove-rule"]', row).addEventListener('click', function () {
      row.remove();
      updateRuleCount(card);
      updatePathOptions();
      markDirty();
    });
    $$('input, select', row).forEach(function (input) {
      input.addEventListener('input', function () {
        updatePathOptions();
        markDirty();
      });
      input.addEventListener('change', markDirty);
    });
  }

  function addRuleRow(card, rule) {
    const template = $('#folder-rule-template');
    const row = template.content.firstElementChild.cloneNode(true);
    row.setAttribute('data-id', rule && rule.id ? rule.id : Config.newRuleId());
    $('[data-field="match"]', row).value = rule && rule.match === 'tag' ? 'tag' : 'category';
    $('[data-field="value"]', row).value = rule ? rule.value || '' : '';
    $('[data-field="savePath"]', row).value = rule ? rule.savePath || '' : '';
    $('[data-field="movePath"]', row).value = rule ? rule.movePath || '' : '';
    attachRuleRow(row, card);
    $('[data-role="rule-list"]', card).appendChild(row);
    updateRuleCount(card);
    return row;
  }

  function renderRules(card, rules) {
    $('[data-role="rule-list"]', card).innerHTML = '';
    (rules || []).forEach(function (rule) {
      addRuleRow(card, rule);
    });
  }

  function showTestResult(card, html, isError) {
    const element = $('[data-role="test-result"]', card);
    element.hidden = false;
    element.classList.toggle('is-error', !!isError);
    element.innerHTML = html;
  }

  function validateClient(client) {
    const invalid = client.serverUrls.find(function (value) {
      return !Config.isHttpUrl(value);
    });
    if (invalid) {
      return '“' + invalid + '” is not a valid server address. Each line must start with http:// or https:// and include a host.';
    }
    if (!Config.clientAddresses(client).length) return 'Enter the WebUI address of your qBittorrent server.';
    if (client.authMode === 'api' && !client.apiKey) {
      return 'Enter the qBittorrent API key, or switch to username and password.';
    }
    if (client.authMode === 'password' && (!client.username || !client.password)) {
      return 'Enter both the qBittorrent username and password.';
    }
    return '';
  }

  async function testClient(card) {
    const index = clientCards().indexOf(card);
    const client = collectClient(card, index < 0 ? 0 : index);
    const problem = validateClient(client);
    if (problem) {
      showTestResult(card, escapeHtml(problem), true);
      return;
    }

    const button = $('[data-action="test"]', card);
    button.disabled = true;
    button.textContent = 'Testing…';
    const version = card.connectionVersion;
    $('[data-role="test-result"]', card).hidden = true;
    try {
      const response = await send({ type: 'qb:test', client: client });
      if (version !== card.connectionVersion) return;
      if (!response.ok) throw new Error(response.error || 'Connection failed.');

      const result = response.result || {};
      card.defaultSavePath = result.defaultSavePath || '';
      card.categories = result.categories || [];
      if (!card.hidden) setCategoryOptions(card.categories);
      updatePathOptions();

      const categoryNames = (result.categories || []).map(function (item) { return item.name; });
      const skipped = (result.tried || []).filter(function (item) {
        return !item.ok;
      }).map(function (item) {
        return item.error || Config.serverLabel(item.serverUrl);
      });
      showTestResult(
        card,
        '<strong>Connected.</strong> ' + (dirty ? 'Save settings to keep these changes.' : '') +
        '<details><summary>Connection details</summary>qBittorrent ' + escapeHtml(result.version || 'unknown') +
        ' · WebAPI ' + escapeHtml(result.apiVersion || 'unknown') + '<br>' +
        'Address: <code>' + escapeHtml(result.serverUrl || client.serverUrls[0] || '') + '</code><br>' +
        (skipped.length
          ? 'Skipped: ' + escapeHtml(skipped.join('; ')) + '<br>'
          : '') +
        'Default save path: <code>' + escapeHtml(result.defaultSavePath || 'not reported') + '</code><br>' +
        'Categories: ' + (categoryNames.length
          ? escapeHtml(categoryNames.join(', '))
          : 'none yet') +
        '.</details>',
        false
      );
    } catch (error) {
      if (version !== card.connectionVersion) return;
      showTestResult(card, escapeHtml(error.message || 'Connection failed.'), true);
    } finally {
      button.disabled = false;
      button.textContent = 'Test connection';
    }
  }

  function openClientWebUI(card) {
    const index = clientCards().indexOf(card);
    const client = collectClient(card, index < 0 ? 0 : index);
    const addresses = Config.clientAddresses(client);
    if (!addresses.length) {
      toast('Enter at least one valid WebUI address first.', 'error');
      return;
    }
    chrome.tabs.create({ url: addresses[0] });
  }

  function addClientCard(client, index) {
    const template = $('#client-template');
    const card = template.content.firstElementChild.cloneNode(true);
    card.setAttribute('data-client-id', client && client.id ? client.id : Config.newClientId());
    $('[data-field="name"]', card).value = client ? client.name : '';
    $('[data-field="serverUrls"]', card).value = client && client.serverUrls
      ? client.serverUrls.join('\n')
      : '';
    $('[data-field="authMode"]', card).value = client && client.authMode ? client.authMode : 'api';
    $('[data-field="apiKey"]', card).value = client ? client.apiKey || '' : '';
    $('[data-field="username"]', card).value = client ? client.username || '' : '';
    $('[data-field="password"]', card).value = client ? client.password || '' : '';
    $('[data-field="autoMoveCompleted"]', card).checked = client ? client.autoMoveCompleted !== false : true;
    $('[data-field="tags"]', card).value = client ? client.tags || '' : '';

    renderStorages(card, client ? client.storages : Config.defaultClient('qbittorrent', index).storages);
    renderRules(card, client ? client.folderRules : []);
    updateDefaultOptions(card, client);
    updateAuthFields(card);

    $('[data-action="remove-client"]', card).addEventListener('click', function () {
      if (clientCards().length <= 1) {
        toast('Keep at least one qBittorrent client.', 'error');
        return;
      }
      if (!window.confirm('Remove “' + clientName(card) + '”? Its settings will be deleted when you save.')) {
        return;
      }
      card.remove();
      showPage(page);
      markDirty();
    });

    $('[data-action="add-storage"]', card).addEventListener('click', function () {
      addStorageRow(card, { id: Config.newId(), name: '', category: '', savePath: '', movePath: '' });
      updateDefaultOptions(card);
      markDirty();
      const rows = storageRows(card);
      const last = rows[rows.length - 1];
      if (last) $('[data-field="name"]', last).focus();
    });

    $('[data-action="add-rule"]', card).addEventListener('click', function () {
      const row = addRuleRow(card, {
        id: Config.newRuleId(),
        match: 'category',
        value: '',
        savePath: '',
        movePath: ''
      });
      markDirty();
      $('[data-field="value"]', row).focus();
    });

    $('[data-action="test"]', card).addEventListener('click', function () {
      testClient(card);
    });
    $('[data-action="open-webui"]', card).addEventListener('click', function () {
      openClientWebUI(card);
    });

    $('[data-field="authMode"]', card).addEventListener('change', function () {
      updateAuthFields(card);
      markDirty();
    });

    $$('[data-panel="connection"] input, select[data-field="authMode"], textarea, .tags-field input, .two-col select, .check input', card).forEach(function (input) {
      input.addEventListener('input', markDirty);
      input.addEventListener('change', markDirty);
    });

    card.connectionVersion = 0;
    $('.client-name', card).addEventListener('input', function () {
      const option = $('#client-picker').selectedOptions[0];
      if (option) option.textContent = clientName(card);
    });
    $('.client-body[data-panel="connection"]', card).addEventListener('input', function () {
      card.connectionVersion += 1;
      card.defaultSavePath = '';
      card.categories = [];
      setCategoryOptions([]);
      updatePathOptions();
      $('[data-role="test-result"]', card).hidden = true;
    });
    $('#client-list').appendChild(card);
    return card;
  }

  function renderClients(clients) {
    $('#client-list').innerHTML = '';
    (clients || []).forEach(function (client, index) {
      addClientCard(client, index);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Form                                                               */
  /* ------------------------------------------------------------------ */

  function collectClient(card, index) {
    return Config.normalizeClient({
      id: card.getAttribute('data-client-id') || Config.newClientId(),
      type: 'qbittorrent',
      name: $('[data-field="name"]', card).value,
      serverUrls: $('[data-field="serverUrls"]', card).value.split(/\r?\n/).map(function (value) {
        return value.trim();
      }).filter(Boolean),
      authMode: $('[data-field="authMode"]', card).value,
      apiKey: $('[data-field="apiKey"]', card).value,
      username: $('[data-field="username"]', card).value,
      password: $('[data-field="password"]', card).value,
      storages: storageValues(card),
      folderRules: ruleValues(card),
      defaultMovieStorage: $('[data-field="defaultMovieStorage"]', card).value,
      defaultTvStorage: $('[data-field="defaultTvStorage"]', card).value,
      autoMoveCompleted: $('[data-field="autoMoveCompleted"]', card).checked,
      tags: $('[data-field="tags"]', card).value
    }, index);
  }

  function collect() {
    const clients = clientCards().map(function (card, index) {
      return collectClient(card, index);
    });
    return Config.normalizeSettings({
      clients: clients,
      lastClientId: current ? current.lastClientId : '',
      askBeforeAdding: $('#ask-before-adding').checked,
      addPaused: $('#add-paused').checked,
      interceptDirectDownload: $('#intercept-direct').checked,
      interceptAllSites: $('#intercept-all-sites').checked
    });
  }

  function validate(settings) {
    for (const [index, client] of settings.clients.entries()) {
      const card = clientCards()[index];
      // Global preferences can be saved before the first server is set up.
      if (!client.serverUrls.length && settings.clients.length === 1 &&
          !client.apiKey && !client.password && !client.username && !client.folderRules.length) continue;
      const problem = validateClient(client);
      if (problem) {
        showPage('connection', client.id);
        const field = !client.serverUrls.length || client.serverUrls.some(url => !Config.isHttpUrl(url))
          ? 'serverUrls' : client.authMode === 'api' ? 'apiKey' : !client.username ? 'username' : 'password';
        $('[data-field="' + field + '"]', card).focus();
        return problem;
      }
      const seen = new Set();
      for (const [i, rule] of client.folderRules.entries()) {
        const key = rule.match + '/' + rule.value.toLowerCase();
        const duplicate = seen.has(key);
        if (!rule.value || duplicate || (!rule.savePath && !rule.movePath)) {
          showPage('folders', client.id);
          $('.rules', card).open = true;
          $(rule.value && !duplicate ? '[data-field="savePath"]' : '[data-field="value"]', ruleRows(card)[i]).focus();
          if (duplicate) return 'A rule already exists for this ' + rule.match + '.';
          return rule.value ? 'Set at least one folder for this rule.' : 'Enter a ' + rule.match + ' name.';
        }
        seen.add(key);
      }
    }
    return '';
  }

  function fillForm(settings) {
    $('#ask-before-adding').checked = settings.askBeforeAdding;
    $('#intercept-direct').checked = settings.interceptDirectDownload;
    $('#intercept-all-sites').checked = settings.interceptAllSites;
    $('#add-paused').checked = settings.addPaused;

    renderClients(settings.clients);
    showPage(page, selectedId || settings.lastClientId);
    updateSetupState(settings);
  }

  /* ------------------------------------------------------------------ */
  /* Save + load                                                         */
  /* ------------------------------------------------------------------ */

  let saving = false;
  async function save() {
    if (!current || !dirty || saving) return;
    const snapshot = revision;
    const settings = collect();
    const problem = validate(settings);
    if (problem) {
      toast(problem, 'error');
      return;
    }

    const button = $('#save');
    button.disabled = true;
    saving = true;
    $('#reload').disabled = true;
    button.textContent = 'Saving…';
    try {
      const response = await send({ type: 'settings:save', settings: settings });
      if (!response.ok) throw new Error(response.error || 'Could not save settings.');
      current = response.settings;
      if (snapshot !== revision) return;
      clearDirty();
      setStatus('Settings saved', 'saved');
      refreshQueue();
    } catch (error) {
      toast(error.message || 'Could not save settings.', 'error');
    } finally {
      saving = false;
      button.disabled = !dirty;
      $('#reload').disabled = !dirty;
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
      setStatus(Config.isConfigured(current) ? 'No unsaved changes' : 'Enter a WebUI address to get started');
      refreshQueue();
    } catch (error) {
      setStatus('Could not load settings', 'dirty');
      $('#reload').textContent = 'Retry';
      $('#reload').disabled = false;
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

  function queueTarget(item) {
    return (item.clientName ? item.clientName + ' · ' : '') + '→ ' + item.to;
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
      path.textContent = queueTarget(item);
      li.appendChild(name);
      li.appendChild(path);
      if (item.lastError) {
        li.classList.add('is-error');
        const error = document.createElement('span');
        error.className = 'queue-error';
        error.textContent = item.lastError;
        li.appendChild(error);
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
      path.textContent = (item.clientName ? item.clientName + ' · ' : '') +
        (item.ok ? 'Moved to ' : 'Failed: ') + (item.to || '') +
        ' · ' + relativeTime(item.at);
      if (item.error) path.textContent += ' · ' + item.error;
      li.appendChild(name);
      li.appendChild(path);
      historyList.appendChild(li);
    });
  }

  async function refreshQueue() {
    try {
      const response = await send({ type: 'status:get' });
      if (!response.ok) throw new Error(response.error);
      renderQueue(response.pending || [], response.history || []);
    } catch (error) {
      $('#queue-status').textContent = 'Could not load queue. Try Check now.';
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

  document.addEventListener('DOMContentLoaded', function () {
    $$('#ask-before-adding, #intercept-direct, #intercept-all-sites, #add-paused').forEach(function (input) {
      input.addEventListener('input', markDirty);
      input.addEventListener('change', markDirty);
    });

    $$('[data-main]').forEach(button => button.onclick = () => showPage(button.dataset.main));
    $$('[data-page]').forEach(function (button) {
      button.addEventListener('click', () => showPage(button.dataset.page));
    });
    $('#client-picker').addEventListener('change', event => showPage(page, event.target.value));
    $('#add-client').addEventListener('click', function () {
      const index = clientCards().length;
      const client = Config.defaultClient('qbittorrent', index);
      client.name = nextClientName();
      const card = addClientCard(client, index);
      showPage('connection', client.id);
      markDirty();
      $('[data-field="name"]', card).focus();
    });

    $('#save').addEventListener('click', save);
    $('#reload').addEventListener('click', function () {
      if (saving) return;
      if (!current) {
        $('#reload').textContent = 'Discard';
        load();
      } else if (window.confirm('Discard unsaved changes for all servers and settings?')) {
        fillForm(current);
        clearDirty();
        setStatus('Changes discarded');
      }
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

    document.addEventListener('keydown', function (event) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (page === 'aria') $('#aria').requestSubmit();
        else save();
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
