/*
 * Content script: catches magnet clicks on WatchSoMuch (and elsewhere when the
 * all-sites option is on), asks which qBittorrent client to use, where the
 * torrent should go, and hands it to the service worker.
 */
(function () {
  'use strict';

  if (window.__wsm2qbLoaded) return;
  window.__wsm2qbLoaded = true;

  const Config = self.Magnet2QBConfig;
  const Magnet = self.Magnet2QBMagnet;
  const ROOT_ID = 'wsm2qb-root';

  let root = null;
  let modal = null;
  let busy = false;
  let pending = false;
  let cachedSettings = null;
  let modalToken = 0;
  let lastMovesCheck = 0;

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

  function maybeCheckMoves() {
    if (!cachedSettings || !cachedSettings.configured || !cachedSettings.autoMoveAny) return;
    const now = Date.now();
    if (now - lastMovesCheck < 60000) return;
    lastMovesCheck = now;
    send({ type: 'moves:trigger' }).catch(function () {});
  }

  async function refreshSettings() {
    try {
      const response = await send({ type: 'wsm:public' });
      if (response && response.ok && response.settings) {
        cachedSettings = response.settings;
        maybeCheckMoves();
      }
    } catch (error) {
      /* The extension may have been reloaded; the next click will retry. */
    }
  }

  function pageTitle() {
    const h1 = document.querySelector('h1');
    if (h1 && h1.textContent.trim()) return h1.textContent.trim();
    return (document.title || '').replace(/\s*-\s*WatchSoMuch.*$/i, '').trim();
  }

  function detectType(magnet) {
    const haystack = [
      location.pathname,
      pageTitle(),
      document.title,
      magnet.name
    ].join(' ');

    if (/\bS\d{1,3}\s*E\d{1,4}\b/i.test(haystack)) return 'tv';
    if (/\b\d{1,2}x\d{1,3}\b/.test(haystack)) return 'tv';
    if (/\b(TV Series|Mini-Series|TV Program|Series-\d{4}|Complete Series)\b/i.test(haystack)) return 'tv';
    if (/^\/(tv|series|tv-shows)\//i.test(location.pathname)) return 'tv';
    return 'movie';
  }

  const WSM_HOST = /(^|\.)watchsomuch\.(to|com|tv|net|org|info|cc|sx|ws)$/i;

  function isWatchSoMuchSite() {
    return WSM_HOST.test(location.hostname);
  }

  function siteEnabled() {
    return isWatchSoMuchSite() || !!(cachedSettings && cachedSettings.interceptAllSites);
  }

  function magnetValue(value) {
    const text = String(value == null ? '' : value).trim();
    return /^magnet:\?/i.test(text) ? text : '';
  }

  function eventElement(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    for (let i = 0; i < path.length; i += 1) {
      if (path[i] instanceof Element) return path[i];
    }
    const target = event.target;
    if (target instanceof Element) return target;
    if (target && target.parentElement instanceof Element) return target.parentElement;
    return null;
  }

  function findMagnetNear(element) {
    const attributes = ['href', 'data-magnet', 'data-magnet-link', 'data-clipboard-text'];
    for (let i = 0; i < attributes.length; i += 1) {
      const found = magnetValue(element.getAttribute(attributes[i]));
      if (found) return found;
    }

    /*
     * WatchSoMuch loads the download panel with AJAX and sometimes leaves the
     * magnet in a text field instead of the button's href. Search the nearest
     * torrent panel first so a stale panel elsewhere on the page cannot win.
     */
    const scope = element.closest('#DownloadHolder, #TorrentDetails, .torrentDetails, .detailsBody') || document;
    const inputs = scope.querySelectorAll('#txtMagnetLink, input[data-magnet], textarea[data-magnet]');
    for (let i = 0; i < inputs.length; i += 1) {
      const found = magnetValue(inputs[i].value) || magnetValue(inputs[i].getAttribute('data-magnet'));
      if (found) return found;
    }

    const anchors = scope.querySelectorAll('a[href]');
    for (let i = 0; i < anchors.length; i += 1) {
      const found = magnetValue(anchors[i].getAttribute('href'));
      if (found) return found;
    }

    return '';
  }

  function magnetFromClick(event) {
    if (!siteEnabled()) return null;
    const target = eventElement(event);
    if (!target) return null;

    const anchor = target.closest('a[href]');
    if (anchor) {
      const href = magnetValue(anchor.getAttribute('href'));
      if (href) return { magnet: href, source: 'anchor' };
    }

    const holder = target.closest('[data-magnet], [data-magnet-link], [data-clipboard-text]');
    if (holder) {
      const value = findMagnetNear(holder);
      if (value) return { magnet: value, source: 'data' };
    }

    const direct = target.closest(
      '#btnDownloadMagnet, #btnDownloadDirect, #btnDownloadTorrent, .download-direct, .download-magnet'
    );
    if (direct && isWatchSoMuchSite()) {
      const explicitMagnet = direct.matches('#btnDownloadMagnet, .download-magnet');
      if (!explicitMagnet && cachedSettings && cachedSettings.interceptDirectDownload === false) return null;
      const value = findMagnetNear(direct);
      if (value) return { magnet: value, source: 'direct' };
    }

    return null;
  }

  function onClick(event) {
    const found = magnetFromClick(event);
    if (!found) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    if (busy || pending) return;
    pending = true;
    handleMagnet(found.magnet).finally(function () {
      pending = false;
    });
  }

  function onAuxClick(event) {
    if (event.button !== 1) return;
    onClick(event);
  }

  function configuredClients(settings) {
    return (settings.clients || []).filter(function (client) {
      return client && client.configured;
    });
  }

  function findClient(settings, id) {
    return (settings.clients || []).find(function (client) {
      return client.id === id;
    }) || null;
  }

  async function handleMagnet(magnet) {
    const parsed = Magnet.parseMagnet(magnet);
    if (!parsed || !parsed.infoHash) {
      showToast('That magnet link could not be read.', 'error');
      return;
    }

    let response;
    try {
      response = await send({ type: 'wsm:public' });
    } catch (error) {
      showToast('Could not reach the extension. Reload this page and try again.', 'error');
      return;
    }
    if (!response || !response.ok || !response.settings) {
      showToast(
        (response && response.error) || 'Could not load the extension settings. Reload this page and try again.',
        'error'
      );
      return;
    }

    const settings = response.settings;
    cachedSettings = settings;
    const clients = configuredClients(settings);
    const details = {
      magnet: magnet,
      parsed: parsed,
      name: parsed.name || pageTitle() || 'Untitled torrent',
      type: detectType(parsed),
      settings: settings
    };

    if (!clients.length) {
      openSetupModal(details);
      return;
    }

    if (clients.length === 1) {
      if (!settings.askBeforeAdding) {
        autoAdd(details, clients[0]);
        return;
      }
      openAddModal(details, clients[0], clients);
      return;
    }

    openClientPicker(details, clients);
  }

  async function autoAdd(details, client) {
    const storage = Config.storageForClient(client, details.type);
    const category = storage ? storage.category : '';
    const tags = client.tags || '';
    const rule = Config.folderRuleForClient(client, category, tags);
    const savePath = (rule && rule.savePath) || (storage ? storage.savePath : '');
    const movePath = (rule && rule.movePath) || '';
    busy = true;
    showToast('Adding to ' + client.name + '…', 'progress', 0);
    try {
      const response = await send({
        type: 'wsm:add',
        payload: {
          clientId: client.id,
          magnet: details.magnet,
          name: details.name,
          storageId: storage ? storage.id : '',
          category: category,
          savePath: savePath,
          movePath: movePath,
          tags: tags,
          paused: details.settings.addPaused
        }
      });
      if (!response.ok) throw new Error(response.error || 'qBittorrent refused the torrent.');
      showToast(
        'Added “' + details.name + '” to ' + client.name +
          (response.moveScheduled ? ' — it will move when finished.' : '.'),
        'success',
        6500
      );
    } catch (error) {
      showToast(error.message || 'Could not add the torrent.', 'error', 9000);
    } finally {
      busy = false;
    }
  }

  function ensureRoot() {
    if (root && document.documentElement.contains(root)) return root;
    root = document.createElement('div');
    root.id = ROOT_ID;
    root.setAttribute('data-wsm2qb', '');
    document.documentElement.appendChild(root);
    return root;
  }

  function closeModal() {
    modalToken += 1;
    if (!modal) return;
    if (modal.__wsm2qbKeydown) {
      document.removeEventListener('keydown', modal.__wsm2qbKeydown, true);
    }
    modal.remove();
    modal = null;
    busy = false;
  }

  function fileBlock(details) {
    return '<div class="wsm2qb-file">' +
      '<div class="wsm2qb-file-name" data-role="name">' + escapeHtml(details.name) + '</div>' +
      '<div class="wsm2qb-file-meta">' +
        (details.parsed.infoHash
          ? '<span class="wsm2qb-chip" title="' + escapeHtml(details.parsed.infoHash) + '">' +
            escapeHtml(details.parsed.infoHash.slice(0, 10)) + '…</span>'
          : '') +
        '<span class="wsm2qb-chip">WatchSoMuch</span>' +
      '</div>' +
    '</div>';
  }

  function openShell(options) {
    closeModal();
    const token = modalToken;
    const host = ensureRoot();

    modal = document.createElement('div');
    modal.className = 'wsm2qb-overlay';
    modal.innerHTML =
      '<div class="wsm2qb-dialog" role="dialog" aria-modal="true" aria-labelledby="wsm2qb-heading">' +
        '<div class="wsm2qb-head">' +
          '<div class="wsm2qb-logo" aria-hidden="true">' +
            '<svg viewBox="0 0 32 32" width="22" height="22"><path d="M7 7v9a9 9 0 0 0 18 0V7h-5v9a4 4 0 0 1-8 0V7z" fill="currentColor"/><path d="M7 7h5v3H7zM20 7h5v3h-5z" fill="#fb7185"/></svg>' +
          '</div>' +
          '<div class="wsm2qb-heading">' +
            '<h2 id="wsm2qb-heading"></h2>' +
            '<p></p>' +
          '</div>' +
          '<button type="button" class="wsm2qb-icon-btn" data-action="close" aria-label="Close">×</button>' +
        '</div>' +
        '<div class="wsm2qb-body"></div>' +
        '<div class="wsm2qb-foot"></div>' +
      '</div>';

    host.appendChild(modal);
    modal.querySelector('h2').textContent = options.title || '';
    modal.querySelector('.wsm2qb-heading p').textContent = options.subtitle || '';

    const body = modal.querySelector('.wsm2qb-body');
    if (options.body) body.innerHTML = options.body;
    const foot = modal.querySelector('.wsm2qb-foot');
    if (options.foot) foot.innerHTML = options.foot;

    function onKeydown(event) {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== 'Tab' || !modal) return;
      const focusable = modal.querySelectorAll(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
      );
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    const close = function () {
      document.removeEventListener('keydown', onKeydown, true);
      closeModal();
    };

    modal.__wsm2qbClose = close;
    modal.__wsm2qbKeydown = onKeydown;
    document.addEventListener('keydown', onKeydown, true);

    modal.addEventListener('click', function (event) {
      if (event.target === modal) close();
    });

    modal.querySelectorAll('[data-action="close"]').forEach(function (button) {
      button.addEventListener('click', close);
    });

    return { token: token, body: body, foot: foot, close: close };
  }

  function openSetupModal(details) {
    const shell = openShell({
      title: 'Set up qBittorrent',
      subtitle: 'No client is configured yet',
      body: fileBlock(details) +
        '<div class="wsm2qb-notice">Add a qBittorrent client and at least one storage location in the extension settings. The button below opens them.</div>',
      foot:
        '<button type="button" class="wsm2qb-btn wsm2qb-btn-ghost" data-action="close">Cancel</button>' +
        '<button type="button" class="wsm2qb-btn wsm2qb-btn-primary" data-action="setup">Open settings</button>'
    });

    shell.foot.querySelector('[data-action="setup"]').addEventListener('click', function () {
      shell.close();
      send({ type: 'wsm:openOptions' }).catch(function () {});
    });

    const button = shell.foot.querySelector('[data-action="setup"]');
    setTimeout(function () {
      if (button && document.contains(button)) button.focus();
    }, 30);
  }

  function openClientPicker(details, clients) {
    const buttons = clients.map(function (client) {
      const meta = [
        client.typeName || 'qBittorrent',
        client.serverLabel || client.serverUrl || 'no address'
      ].join(' · ');
      return '<button type="button" class="wsm2qb-client" data-client-id="' + escapeHtml(client.id) + '">' +
        '<span class="wsm2qb-client-main">' +
          '<span class="wsm2qb-client-name">' + escapeHtml(client.name) + '</span>' +
          '<span class="wsm2qb-client-meta">' + escapeHtml(meta) + '</span>' +
        '</span>' +
        '<span class="wsm2qb-client-go" aria-hidden="true">→</span>' +
      '</button>';
    }).join('');

    const shell = openShell({
      title: 'Choose a qBittorrent client',
      subtitle: details.name,
      body: fileBlock(details) +
        '<div class="wsm2qb-label">Send this torrent to</div>' +
        '<div class="wsm2qb-clients">' + buttons + '</div>',
      foot: '<button type="button" class="wsm2qb-btn wsm2qb-btn-ghost" data-action="close">Cancel</button>'
    });

    shell.body.querySelectorAll('[data-client-id]').forEach(function (button) {
      button.addEventListener('click', function () {
        const client = findClient(details.settings, button.getAttribute('data-client-id'));
        if (!client) return;
        if (!details.settings.askBeforeAdding) {
          shell.close();
          autoAdd(details, client);
          return;
        }
        openAddModal(details, client, clients);
      });
    });

    const first = shell.body.querySelector('[data-client-id]');
    setTimeout(function () {
      if (first && document.contains(first)) first.focus();
    }, 30);
  }

  function openAddModal(details, client, clients) {
    const storages = client.storages || [];
    const storage = Config.storageForClient(client, details.type);

    const savePaths = Array.from(new Set(
      storages.reduce(function (list, item) {
        return list.concat([item.savePath, item.movePath]);
      }, []).concat((client.folderRules || []).reduce(function (list, rule) {
        return list.concat([rule.savePath, rule.movePath]);
      }, [])).filter(Boolean)
    ));

    const storageOptions = storages.map(function (item) {
      return '<option value="' + escapeHtml(item.id) + '">' +
        escapeHtml(item.name) + (item.category ? ' · ' + escapeHtml(item.category) : '') +
        '</option>';
    }).join('');

    const pathOptions = savePaths.map(function (value) {
      return '<option value="' + escapeHtml(value) + '"></option>';
    }).join('');

    const canChangeClient = clients && clients.length > 1;
    const subtitle = client.name + (client.serverLabel ? ' · ' + client.serverLabel : '');

    const shell = openShell({
      title: 'Add to qBittorrent',
      subtitle: subtitle,
      body: fileBlock(details) +
        '<div class="wsm2qb-field" data-field="type">' +
          '<span class="wsm2qb-label">Type</span>' +
          '<div class="wsm2qb-segment" role="group" aria-label="Content type">' +
            '<button type="button" data-type="movie">Movie</button>' +
            '<button type="button" data-type="tv">TV show</button>' +
          '</div>' +
        '</div>' +
        '<label class="wsm2qb-field" data-field="storage">' +
          '<span class="wsm2qb-label">Storage location</span>' +
          '<select class="wsm2qb-input" data-role="storage">' + storageOptions + '</select>' +
        '</label>' +
        '<label class="wsm2qb-field">' +
          '<span class="wsm2qb-label">Save files to <span class="wsm2qb-hint">(server folder)</span></span>' +
          '<input class="wsm2qb-input" data-role="path" list="wsm2qb-paths" autocomplete="off" spellcheck="false" placeholder="Use qBittorrent default folder">' +
          '<datalist id="wsm2qb-paths">' + pathOptions + '</datalist>' +
        '</label>' +
        '<label class="wsm2qb-field">' +
          '<span class="wsm2qb-label">Category <span class="wsm2qb-hint">(optional)</span></span>' +
          '<input class="wsm2qb-input" data-role="category" list="wsm2qb-categories" autocomplete="off" spellcheck="false" placeholder="No category">' +
          '<datalist id="wsm2qb-categories"></datalist>' +
        '</label>' +
        '<label class="wsm2qb-field">' +
          '<span class="wsm2qb-label">Tags <span class="wsm2qb-hint">(optional)</span></span>' +
          '<input class="wsm2qb-input" data-role="tags" autocomplete="off" spellcheck="false" placeholder="watchsomuch">' +
        '</label>' +
        '<div class="wsm2qb-move-note" data-role="rule-note" hidden></div>' +
        '<label class="wsm2qb-check">' +
          '<input type="checkbox" data-role="paused">' +
          '<span>Add paused</span>' +
        '</label>' +
        '<div class="wsm2qb-move-note" data-role="move-note" hidden></div>' +
        '<div class="wsm2qb-error" data-role="error" hidden></div>',
      foot:
        (canChangeClient
          ? '<button type="button" class="wsm2qb-btn wsm2qb-btn-ghost" data-action="back">Change client</button>'
          : '') +
        '<button type="button" class="wsm2qb-btn wsm2qb-btn-ghost" data-action="close">Cancel</button>' +
        '<button type="button" class="wsm2qb-btn wsm2qb-btn-primary" data-action="submit">Add torrent</button>'
    });

    const storageEl = shell.body.querySelector('[data-role="storage"]');
    const pathEl = shell.body.querySelector('[data-role="path"]');
    const categoryEl = shell.body.querySelector('[data-role="category"]');
    const tagsEl = shell.body.querySelector('[data-role="tags"]');
    const pausedEl = shell.body.querySelector('[data-role="paused"]');
    const moveNote = shell.body.querySelector('[data-role="move-note"]');
    const ruleNote = shell.body.querySelector('[data-role="rule-note"]');
    const errorEl = shell.body.querySelector('[data-role="error"]');
    const submitBtn = shell.foot.querySelector('[data-action="submit"]');
    const typeButtons = shell.body.querySelectorAll('[data-type]');
    const backBtn = shell.foot.querySelector('[data-action="back"]');

    if (storage) {
      storageEl.value = storage.id;
      pathEl.value = storage.savePath || '';
      categoryEl.value = storage.category || '';
    }
    tagsEl.value = client.tags || '';
    pausedEl.checked = !!details.settings.addPaused;

    let selectedType = details.type;
    let appliedRuleId = '';
    let pathTouched = false;

    function activeRule() {
      return Config.folderRuleForClient(client, categoryEl.value, tagsEl.value);
    }

    function refreshMoveNote() {
      const rule = activeRule();
      const current = Config.storageByIdInClient(client, storageEl.value);
      const movePath = (rule && rule.movePath) || (current && current.movePath);
      if (movePath && client.autoMoveCompleted) {
        moveNote.hidden = false;
        moveNote.textContent = 'When the download finishes, qBittorrent will move it to ' + movePath + '.';
      } else {
        moveNote.hidden = true;
        moveNote.textContent = '';
      }
    }

    function refreshRuleNote() {
      const rule = activeRule();
      const parts = [];
      if (rule) {
        if (rule.savePath) parts.push('downloads → ' + rule.savePath);
        if (rule.movePath) parts.push('finished → ' + rule.movePath);
      }
      if (!rule || !parts.length) {
        ruleNote.hidden = true;
        ruleNote.textContent = '';
        return;
      }
      ruleNote.hidden = false;
      ruleNote.textContent = 'Folder rule for ' + rule.match + ' “' + rule.value + '”: ' + parts.join(', ') + '.';
    }

    /* Category/tag folder rules replace the storage location's save folder. */
    function applyRulePaths() {
      const rule = activeRule();
      const current = Config.storageByIdInClient(client, storageEl.value);
      if (rule && rule.savePath) {
        pathEl.value = rule.savePath;
        appliedRuleId = rule.id;
        pathTouched = false;
      } else if (appliedRuleId && !pathTouched) {
        pathEl.value = current ? current.savePath || '' : '';
        appliedRuleId = '';
      } else if (!rule) {
        appliedRuleId = '';
      }
      refreshRuleNote();
      refreshMoveNote();
    }

    function selectType(type) {
      selectedType = type;
      typeButtons.forEach(function (button) {
        const active = button.getAttribute('data-type') === type;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      const next = Config.storageForClient(client, type);
      if (next) {
        storageEl.value = next.id;
        pathEl.value = next.savePath || '';
        categoryEl.value = next.category || '';
      }
      pathTouched = false;
      appliedRuleId = '';
      applyRulePaths();
    }

    typeButtons.forEach(function (button) {
      button.addEventListener('click', function () {
        selectType(button.getAttribute('data-type'));
      });
    });

    storageEl.addEventListener('change', function () {
      const current = Config.storageByIdInClient(client, storageEl.value);
      if (!current) return;
      pathEl.value = current.savePath || '';
      categoryEl.value = current.category || '';
      pathTouched = false;
      appliedRuleId = '';
      applyRulePaths();
    });

    pathEl.addEventListener('input', function () {
      pathTouched = true;
    });

    categoryEl.addEventListener('input', applyRulePaths);
    categoryEl.addEventListener('change', applyRulePaths);
    tagsEl.addEventListener('input', applyRulePaths);
    tagsEl.addEventListener('change', applyRulePaths);

    selectType(details.type);

    if (backBtn) {
      backBtn.addEventListener('click', function () {
        openClientPicker(details, clients);
      });
    }

    function showError(message) {
      errorEl.hidden = false;
      errorEl.textContent = message;
      busy = false;
      submitBtn.disabled = false;
      submitBtn.textContent = 'Add torrent';
    }

    submitBtn.addEventListener('click', async function () {
      if (busy) return;
      errorEl.hidden = true;
      busy = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Adding…';

      try {
        const rule = activeRule();
        const response = await send({
          type: 'wsm:add',
          payload: {
            clientId: client.id,
            magnet: details.magnet,
            name: details.name,
            storageId: storageEl.value,
            category: categoryEl.value.trim(),
            savePath: pathEl.value.trim(),
            movePath: rule ? rule.movePath : '',
            tags: tagsEl.value.trim(),
            paused: pausedEl.checked
          }
        });
        if (!response.ok) throw new Error(response.error || 'qBittorrent refused the torrent.');
        if (shell.token !== modalToken || !modal) {
          showToast(
            'Added “' + details.name + '” to ' + client.name +
              (response.moveScheduled ? ' — it will move when finished.' : '.'),
            'success',
            6000
          );
          return;
        }
        showSuccess(details, response, selectedType, client);
      } catch (error) {
        if (shell.token !== modalToken || !modal) {
          showToast(error.message || 'Could not add the torrent.', 'error', 9000);
          return;
        }
        showError(error.message || 'Could not add the torrent.');
        if (/not configured|API key|username|password|login|reach/i.test(error.message || '')) {
          const settingsBtn = document.createElement('button');
          settingsBtn.type = 'button';
          settingsBtn.className = 'wsm2qb-link-btn';
          settingsBtn.textContent = 'Open extension settings';
          settingsBtn.addEventListener('click', function () {
            shell.close();
            send({ type: 'wsm:openOptions' }).catch(function () {});
          });
          errorEl.appendChild(document.createElement('br'));
          errorEl.appendChild(settingsBtn);
        }
      }
    });

    // Load category names without blocking the dialog.
    send({ type: 'wsm:categories', clientId: client.id }).then(function (response) {
      if (!response || !response.ok || !modal) return;
      const list = modal.querySelector('#wsm2qb-categories');
      if (!list) return;
      list.innerHTML = (response.categories || []).map(function (item) {
        return '<option value="' + escapeHtml(item.name) + '"></option>';
      }).join('');
    }).catch(function () {});

    const firstButton = shell.body.querySelector('[data-type][aria-pressed="true"]') || submitBtn;
    setTimeout(function () {
      if (firstButton && document.contains(firstButton)) firstButton.focus();
    }, 30);
  }

  function showSuccess(details, response, type, client) {
    if (!modal) return;
    const result = response.result || {};
    const body = modal.querySelector('.wsm2qb-body');
    const footer = modal.querySelector('.wsm2qb-foot');
    const heading = modal.querySelector('#wsm2qb-heading');

    heading.textContent = 'Added to qBittorrent';

    body.innerHTML =
      '<div class="wsm2qb-success">' +
        '<div class="wsm2qb-success-icon" aria-hidden="true">✓</div>' +
        '<div>' +
          '<div class="wsm2qb-success-title">Torrent added</div>' +
          '<div class="wsm2qb-success-sub" data-role="success-name"></div>' +
        '</div>' +
      '</div>' +
      '<div class="wsm2qb-summary">' +
        '<div><span>Client</span><strong data-role="summary-client"></strong></div>' +
        '<div><span>Type</span><strong data-role="summary-type"></strong></div>' +
        '<div><span>Save path</span><strong data-role="summary-path"></strong></div>' +
        '<div><span>Category</span><strong data-role="summary-category"></strong></div>' +
        '<div><span>Tags</span><strong data-role="summary-tags"></strong></div>' +
        '<div><span>State</span><strong data-role="summary-state"></strong></div>' +
      '</div>' +
      (response.moveScheduled
        ? '<div class="wsm2qb-move-note">Finished downloads will be moved automatically. The extension checks while the browser is open, and when you open WatchSoMuch or the extension popup.</div>'
        : '');

    body.querySelector('[data-role="success-name"]').textContent = details.name;
    body.querySelector('[data-role="summary-client"]').textContent = client ? client.name : 'qBittorrent';
    body.querySelector('[data-role="summary-type"]').textContent = type === 'tv' ? 'TV show' : 'Movie';
    body.querySelector('[data-role="summary-path"]').textContent = result.savePath || 'qBittorrent default';
    body.querySelector('[data-role="summary-category"]').textContent = result.category || 'None';
    body.querySelector('[data-role="summary-tags"]').textContent = result.tags || 'None';
    body.querySelector('[data-role="summary-state"]').textContent = result.paused ? 'Paused' : 'Downloading';

    footer.innerHTML =
      '<button type="button" class="wsm2qb-btn wsm2qb-btn-ghost" data-action="close">Close</button>' +
      '<button type="button" class="wsm2qb-btn wsm2qb-btn-primary" data-action="open">Open qBittorrent</button>';

    modal.querySelectorAll('[data-action="close"]').forEach(function (button) {
      button.addEventListener('click', function () {
        if (modal && modal.__wsm2qbClose) modal.__wsm2qbClose();
        else closeModal();
      });
    });
    modal.querySelector('[data-action="open"]').addEventListener('click', function () {
      send({ type: 'wsm:openServer', clientId: client ? client.id : '' }).catch(function () {});
      closeModal();
    });
  }

  let toastTimer = null;

  function showToast(message, tone, duration) {
    const host = ensureRoot();
    const existing = host.querySelector('.wsm2qb-toast');
    if (existing) existing.remove();
    if (toastTimer) clearTimeout(toastTimer);

    const toast = document.createElement('div');
    toast.className = 'wsm2qb-toast wsm2qb-toast-' + (tone || 'info');
    toast.setAttribute('role', tone === 'error' ? 'alert' : 'status');
    toast.innerHTML = '<span class="wsm2qb-toast-dot" aria-hidden="true"></span><span></span>';
    toast.lastElementChild.textContent = message;
    host.appendChild(toast);

    requestAnimationFrame(function () {
      toast.classList.add('is-visible');
    });

    const life = duration == null ? 5000 : duration;
    if (life > 0) {
      toastTimer = setTimeout(function () {
        toast.classList.remove('is-visible');
        setTimeout(function () {
          toast.remove();
        }, 250);
      }, life);
    }
    return toast;
  }

  document.addEventListener('click', onClick, true);
  document.addEventListener('auxclick', onAuxClick, true);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) refreshSettings();
  });
  window.addEventListener('focus', function () {
    refreshSettings();
  });

  refreshSettings();
})();
