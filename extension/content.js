/*
 * Content script: catches magnet clicks on WatchSoMuch (and elsewhere when the
 * all-sites option is on), asks where the torrent should go, and hands it to
 * the service worker.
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
    if (!cachedSettings || !cachedSettings.configured || !cachedSettings.autoMoveCompleted) return;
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
    const type = detectType(parsed);
    const details = {
      magnet: magnet,
      parsed: parsed,
      name: parsed.name || pageTitle() || 'Untitled torrent',
      type: type,
      settings: settings
    };

    if (!settings.configured) {
      openModal(details, true);
      return;
    }

    if (!settings.askBeforeAdding) {
      autoAdd(details);
      return;
    }

    openModal(details, false);
  }

  async function autoAdd(details) {
    const storage = Config.storageFor(details.settings, details.type);
    busy = true;
    showToast('Adding to qBittorrent…', 'progress', 0);
    try {
      const response = await send({
        type: 'wsm:add',
        payload: {
          magnet: details.magnet,
          name: details.name,
          storageId: storage ? storage.id : '',
          category: storage ? storage.category : '',
          savePath: storage ? storage.savePath : '',
          paused: details.settings.addPaused
        }
      });
      if (!response.ok) throw new Error(response.error || 'qBittorrent refused the torrent.');
      showToast(
        'Added “' + details.name + '”' + (response.moveScheduled ? ' — it will move when finished.' : '.'),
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

  function openModal(details, setupOnly) {
    closeModal();
    const token = modalToken;

    const settings = details.settings;
    const storage = Config.storageFor(settings, details.type);
    const host = ensureRoot();

    const savePaths = Array.from(new Set(
      settings.storages
        .reduce(function (list, item) {
          return list.concat([item.savePath, item.movePath]);
        }, [])
        .filter(Boolean)
    ));

    const storageOptions = settings.storages.map(function (item) {
      return '<option value="' + escapeHtml(item.id) + '">' +
        escapeHtml(item.name) + (item.category ? ' · ' + escapeHtml(item.category) : '') +
        '</option>';
    }).join('');

    const pathOptions = savePaths.map(function (value) {
      return '<option value="' + escapeHtml(value) + '"></option>';
    }).join('');

    modal = document.createElement('div');
    modal.className = 'wsm2qb-overlay';
    modal.innerHTML =
      '<div class="wsm2qb-dialog" role="dialog" aria-modal="true" aria-labelledby="wsm2qb-heading">' +
        '<div class="wsm2qb-head">' +
          '<div class="wsm2qb-logo" aria-hidden="true">' +
            '<svg viewBox="0 0 32 32" width="22" height="22"><path d="M7 7v9a9 9 0 0 0 18 0V7h-5v9a4 4 0 0 1-8 0V7z" fill="currentColor"/><path d="M7 7h5v3H7zM20 7h5v3h-5z" fill="#fb7185"/></svg>' +
          '</div>' +
          '<div class="wsm2qb-heading">' +
            '<h2 id="wsm2qb-heading">' + (setupOnly ? 'Set up qBittorrent' : 'Add to qBittorrent') + '</h2>' +
            '<p>' + ((settings.activeServer || settings.serverUrl) ? 'Sending to ' + escapeHtml(Config.serverLabel(settings.activeServer || settings.serverUrl)) : 'No server configured yet') + '</p>' +
          '</div>' +
          '<button type="button" class="wsm2qb-icon-btn" data-action="close" aria-label="Close">×</button>' +
        '</div>' +
        '<div class="wsm2qb-body">' +
          '<div class="wsm2qb-file">' +
            '<div class="wsm2qb-file-name" data-role="name"></div>' +
            '<div class="wsm2qb-file-meta">' +
              '<span class="wsm2qb-chip" data-role="hash"></span>' +
              '<span class="wsm2qb-chip" data-role="source">WatchSoMuch</span>' +
            '</div>' +
          '</div>' +
          (setupOnly
            ? '<div class="wsm2qb-notice">Add your qBittorrent server and at least one storage location in the extension settings. The button below opens them.</div>'
            : '') +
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
          '<label class="wsm2qb-check">' +
            '<input type="checkbox" data-role="paused">' +
            '<span>Add paused</span>' +
          '</label>' +
          '<div class="wsm2qb-move-note" data-role="move-note" hidden></div>' +
          '<div class="wsm2qb-error" data-role="error" hidden></div>' +
        '</div>' +
        '<div class="wsm2qb-foot">' +
          '<button type="button" class="wsm2qb-btn wsm2qb-btn-ghost" data-action="close">Cancel</button>' +
          '<button type="button" class="wsm2qb-btn wsm2qb-btn-primary" data-action="submit">' +
            (setupOnly ? 'Open settings' : 'Add torrent') +
          '</button>' +
        '</div>' +
      '</div>';

    host.appendChild(modal);

    const nameEl = modal.querySelector('[data-role="name"]');
    nameEl.textContent = details.name;

    const hashEl = modal.querySelector('[data-role="hash"]');
    if (details.parsed.infoHash) {
      hashEl.textContent = details.parsed.infoHash.slice(0, 10) + '…';
      hashEl.title = details.parsed.infoHash;
    } else {
      hashEl.hidden = true;
    }

    const storageEl = modal.querySelector('[data-role="storage"]');
    const pathEl = modal.querySelector('[data-role="path"]');
    const categoryEl = modal.querySelector('[data-role="category"]');
    const pausedEl = modal.querySelector('[data-role="paused"]');
    const moveNote = modal.querySelector('[data-role="move-note"]');
    const errorEl = modal.querySelector('[data-role="error"]');
    const submitBtn = modal.querySelector('[data-action="submit"]');
    const typeButtons = modal.querySelectorAll('[data-type]');

    if (storage) {
      storageEl.value = storage.id;
      pathEl.value = storage.savePath || '';
      categoryEl.value = storage.category || '';
    }
    pausedEl.checked = !!settings.addPaused;

    let selectedType = details.type;

    function refreshMoveNote() {
      const current = Config.storageById(settings, storageEl.value);
      const movePath = current && current.movePath;
      if (movePath && settings.autoMoveCompleted) {
        moveNote.hidden = false;
        moveNote.textContent = 'When the download finishes, qBittorrent will move it to ' + movePath + '.';
      } else {
        moveNote.hidden = true;
        moveNote.textContent = '';
      }
    }

    function selectType(type) {
      selectedType = type;
      typeButtons.forEach(function (button) {
        const active = button.getAttribute('data-type') === type;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      const next = Config.storageFor(settings, type);
      if (next) {
        storageEl.value = next.id;
        pathEl.value = next.savePath || '';
        categoryEl.value = next.category || '';
      }
      refreshMoveNote();
    }

    typeButtons.forEach(function (button) {
      button.addEventListener('click', function () {
        selectType(button.getAttribute('data-type'));
      });
    });

    storageEl.addEventListener('change', function () {
      const current = Config.storageById(settings, storageEl.value);
      if (!current) return;
      pathEl.value = current.savePath || '';
      categoryEl.value = current.category || '';
      refreshMoveNote();
    });

    selectType(details.type);
    refreshMoveNote();

    const close = function () {
      document.removeEventListener('keydown', onKeydown, true);
      closeModal();
    };
    modal.__wsm2qbClose = close;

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

    modal.__wsm2qbKeydown = onKeydown;
    document.addEventListener('keydown', onKeydown, true);

    modal.addEventListener('click', function (event) {
      if (event.target === modal) close();
    });

    modal.querySelectorAll('[data-action="close"]').forEach(function (button) {
      button.addEventListener('click', close);
    });

    function showError(message) {
      errorEl.hidden = false;
      errorEl.textContent = message;
      busy = false;
      submitBtn.disabled = false;
      submitBtn.textContent = setupOnly ? 'Open settings' : 'Add torrent';
    }

    submitBtn.addEventListener('click', async function () {
      if (busy) return;
      if (setupOnly) {
        close();
        send({ type: 'wsm:openOptions' }).catch(function () {});
        return;
      }

      errorEl.hidden = true;
      busy = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Adding…';

      try {
        const response = await send({
          type: 'wsm:add',
          payload: {
            magnet: details.magnet,
            name: details.name,
            storageId: storageEl.value,
            category: categoryEl.value.trim(),
            savePath: pathEl.value.trim(),
            paused: pausedEl.checked
          }
        });
        if (!response.ok) throw new Error(response.error || 'qBittorrent refused the torrent.');
        if (token !== modalToken || !modal) {
          showToast('Added “' + details.name + '”' + (response.moveScheduled ? ' — it will move when finished.' : '.'), 'success', 6000);
          return;
        }
        showSuccess(details, response, selectedType);
      } catch (error) {
        if (token !== modalToken || !modal) {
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
            close();
            send({ type: 'wsm:openOptions' }).catch(function () {});
          });
          errorEl.appendChild(document.createElement('br'));
          errorEl.appendChild(settingsBtn);
        }
      }
    });

    // Load category names without blocking the dialog.
    send({ type: 'wsm:categories' }).then(function (response) {
      if (!response || !response.ok || !modal) return;
      const list = modal.querySelector('#wsm2qb-categories');
      if (!list) return;
      list.innerHTML = (response.categories || []).map(function (item) {
        return '<option value="' + escapeHtml(item.name) + '"></option>';
      }).join('');
    }).catch(function () {});

    const firstButton = modal.querySelector('[data-type][aria-pressed="true"]') || submitBtn;
    setTimeout(function () {
      if (firstButton && document.contains(firstButton)) firstButton.focus();
    }, 30);
  }

  function showSuccess(details, response, type) {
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
        '<div><span>Type</span><strong data-role="summary-type"></strong></div>' +
        '<div><span>Save path</span><strong data-role="summary-path"></strong></div>' +
        '<div><span>Category</span><strong data-role="summary-category"></strong></div>' +
        '<div><span>State</span><strong data-role="summary-state"></strong></div>' +
      '</div>' +
      (response.moveScheduled
        ? '<div class="wsm2qb-move-note">Finished downloads will be moved automatically. The extension checks while the browser is open, and when you open WatchSoMuch or the extension popup.</div>'
        : '');

    body.querySelector('[data-role="success-name"]').textContent = details.name;
    body.querySelector('[data-role="summary-type"]').textContent = type === 'tv' ? 'TV show' : 'Movie';
    body.querySelector('[data-role="summary-path"]').textContent = result.savePath || 'qBittorrent default';
    body.querySelector('[data-role="summary-category"]').textContent = result.category || 'None';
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
      send({ type: 'wsm:openServer' }).catch(function () {});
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
