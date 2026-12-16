'use strict';

(function () {
  const Config = self.Magnet2QBConfig;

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
            reject(new Error('No response from the extension.'));
            return;
          }
          resolve(response);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  function openOptions() {
    chrome.runtime.openOptionsPage();
  }

  function openTab(url) {
    chrome.tabs.create({ url: url });
    window.close();
  }

  function renderClients(clients) {
    const list = document.getElementById('client-list');
    list.innerHTML = '';

    if (!clients.length) {
      const li = document.createElement('li');
      li.className = 'client-row is-empty';
      li.textContent = 'Not configured';
      list.appendChild(li);
      return;
    }

    clients.forEach(function (client) {
      const li = document.createElement('li');
      li.className = 'client-row';

      const main = document.createElement('div');
      main.className = 'client-main';

      const name = document.createElement('span');
      name.className = 'client-name';
      name.textContent = client.name || 'qBittorrent';
      main.appendChild(name);

      const meta = document.createElement('span');
      meta.className = 'client-meta';
      meta.textContent = client.configured
        ? (client.activeServer ? Config.serverLabel(client.activeServer) : 'No working address yet')
        : 'Setup needed';
      main.appendChild(meta);

      li.appendChild(main);

      if (client.configured && client.activeServer) {
        const open = document.createElement('button');
        open.className = 'btn';
        open.textContent = 'Open';
        open.setAttribute('aria-label', 'Open ' + client.name);
        open.addEventListener('click', () => openTab(client.activeServer));
        li.appendChild(open);
      }
      list.appendChild(li);
    });
  }

  async function load() {
    const pill = document.getElementById('state-pill');
    document.getElementById('version').textContent = 'v' + chrome.runtime.getManifest().version;
    try {
      const response = await send({ type: 'status:get' });
      if (!response.ok) throw new Error(response.error || 'Could not load status.');

      const settings = response.settings || {};
      const configured = response.configured;
      const pending = response.pending || [];
      const clients = response.clients && response.clients.length
        ? response.clients
        : (settings.clients || []);
      const configuredClients = clients.filter(function (client) { return client.configured; });

      const ready = configured || !!(await chrome.storage.local.get('aria2')).aria2;
      pill.textContent = ready ? 'Configured' : 'Setup needed';
      pill.classList.toggle('is-ready', ready);
      pill.classList.toggle('is-warn', !ready);

      renderClients(clients);

      document.getElementById('setup-hint').hidden = ready;
      document.getElementById('server-heading').hidden = !configured;
      document.getElementById('client-list').hidden = !configured;
      document.getElementById('open-options').textContent = ready ? 'Settings' : 'Set up servers';
      document.querySelector('.queue').hidden = !configured && !pending.length;
      const note = document.getElementById('ask-note');
      note.hidden = !configured;
      note.textContent = settings.askBeforeAdding
        ? 'Tap a magnet link to review the folder before adding.'
        : configuredClients.length > 1
          ? 'Tap a magnet link, then choose a server to add with its defaults.'
          : 'Magnet links are added immediately using your default folders.';

      const count = document.getElementById('queue-count');
      count.textContent = String(pending.length);
      count.classList.toggle('has-items', pending.length > 0);

      const list = document.getElementById('queue-list');
      list.innerHTML = '';
      pending.slice(0, 4).forEach(function (item) {
        const li = document.createElement('li');
        const name = document.createElement('span');
        name.className = 'queue-name';
        name.textContent = item.name || item.hash;
        name.title = item.hash;
        const path = document.createElement('span');
        path.className = 'queue-path';
        path.textContent = (item.clientName ? item.clientName + ' · ' : '') + '→ ' + item.to;
        li.appendChild(name);
        li.appendChild(path);
        list.appendChild(li);
      });

      const empty = document.getElementById('queue-empty');
      if (!settings.clients.some(function (client) { return client.autoMoveCompleted; })) {
        empty.hidden = false;
        empty.textContent = 'Automatic moving is turned off. Enable it in Settings.';
      } else if (pending.length) {
        empty.hidden = true;
      } else {
        empty.hidden = false;
        empty.textContent = 'No torrents waiting to be moved.';
      }
    } catch (error) {
      pill.textContent = 'Error';
      pill.classList.add('is-warn');
      const list = document.getElementById('client-list');
      list.innerHTML = '';
      const li = document.createElement('li');
      li.className = 'client-row is-empty';
      li.textContent = error.message || 'Could not load status.';
      list.appendChild(li);
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    document.getElementById('open-options').addEventListener('click', openOptions);
    document.getElementById('open-site').addEventListener('click', () => openTab('https://watchsomuch.to/'));
    load();
  });
})();
