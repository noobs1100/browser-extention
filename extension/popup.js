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

  async function load() {
    const pill = document.getElementById('state-pill');
    document.getElementById('version').textContent = 'v' + chrome.runtime.getManifest().version;
    try {
      const response = await send({ type: 'status:get' });
      if (!response.ok) throw new Error(response.error || 'Could not load status.');

      const settings = Config.normalizeSettings(response.settings);
      const configured = response.configured;
      const pending = response.pending || [];

      pill.textContent = configured ? 'Ready' : 'Setup needed';
      pill.classList.toggle('is-ready', configured);
      pill.classList.toggle('is-warn', !configured);

      const serverValue = document.getElementById('server-value');
      const activeServer = response.activeServer || settings.serverUrl;
      const addresses = settings.serverUrls || (settings.serverUrl ? [settings.serverUrl] : []);
      serverValue.textContent = activeServer
        ? Config.serverLabel(activeServer)
        : 'Not configured';
      serverValue.title = addresses.length ? addresses.join('\n') : '';

      const openServer = document.getElementById('open-server');
      openServer.disabled = !activeServer;
      if (activeServer) {
        openServer.addEventListener('click', function () {
          openTab(activeServer);
        });
      }

      document.getElementById('open-options').addEventListener('click', openOptions);
      document.getElementById('hint-options').addEventListener('click', openOptions);
      document.getElementById('open-site').addEventListener('click', function () {
        openTab('https://watchsomuch.to/');
      });

      document.getElementById('setup-hint').hidden = configured;
      document.getElementById('ask-note').textContent = configured && !settings.askBeforeAdding
        ? 'Magnet clicks are added immediately with your default folders.'
        : 'Click a magnet link on WatchSoMuch to choose a folder and add it.';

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
        path.textContent = '→ ' + item.to;
        li.appendChild(name);
        li.appendChild(path);
        list.appendChild(li);
      });

      const empty = document.getElementById('queue-empty');
      if (!settings.autoMoveCompleted) {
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
      document.getElementById('server-value').textContent = error.message || 'Could not load status.';
    }
  }

  document.addEventListener('DOMContentLoaded', load);
})();
