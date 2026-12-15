'use strict';

(async function () {
  const el = id => document.getElementById(id);
  const form = el('download');
  const status = form.querySelector('output');
  const send = form.querySelector('[type=submit]');
  const id = location.hash.slice(1);
  if (/^direct-[a-f0-9-]+$/.test(id) && chrome.storage.session) {
    document.documentElement.classList.add('direct-tab');
    el('direct').open = true;
    el('file-url').value = (await chrome.storage.session.get(id))[id] || '';
    await chrome.storage.session.remove(id);
  }

  const { aria2 } = await chrome.storage.local.get('aria2');
  el('connection').open = !aria2;
  el('forget').hidden = !aria2;
  if (aria2) {
    el('address').value = aria2.address;
    el('key').value = aria2.key;
  }
  el('address').oninput = () => { el('key').value = ''; };
  el('forget').onclick = async () => {
    await chrome.storage.local.remove('aria2');
    el('address').value = el('key').value = '';
    el('forget').hidden = true;
    status.textContent = 'Connection removed.';
  };
  form.addEventListener('invalid', event => {
    if (el('connection').contains(event.target)) el('connection').open = true;
  }, true);

  form.onsubmit = async event => {
    event.preventDefault();
    if (send.disabled) return;
    const file = new URL(el('file-url').value);
    const server = new URL(el('address').value);
    const key = el('key').value.trim();
    const valid = url => ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
    if (!valid(file) || /\.torrent$/i.test(file.pathname)) {
      status.textContent = 'Enter a direct HTTP or HTTPS file link without login details.';
      return;
    }
    if (!valid(server) || server.search || server.hash || !key) {
      el('connection').open = true;
      status.textContent = 'Check the server address and API key.';
      return;
    }
    const address = server.href.replace(/\/+$/, '').replace(/\/api$/, '');
    send.disabled = el('forget').disabled = true;
    status.textContent = 'Sending…';
    try {
      const response = await fetch(address + '/api', {
        method: 'POST', redirect: 'error', credentials: 'omit',
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add', url: file.href, folder: el('folder').value.trim() }),
        signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) {
        el('connection').open = response.status !== 400;
        status.textContent = response.status === 400 ? 'Check the file link and subfolder.' : 'Check the server address and API key.';
        return;
      }
      if (typeof await response.json() !== 'string') throw new Error();
      el('file-url').value = '';
      status.textContent = 'Added to aria2-web.';
      try {
        await chrome.storage.local.set({ aria2: { address, key } });
        el('connection').open = false;
        el('forget').hidden = false;
      } catch {
        status.textContent += ' Connection could not be saved.';
      }
    } catch {
      status.textContent = 'Could not confirm the download. Check aria2-web before retrying.';
    } finally {
      send.disabled = el('forget').disabled = false;
    }
  };
})();
