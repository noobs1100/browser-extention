'use strict';

(async function () {
  const el = id => document.getElementById(id);
  const form = el('download');
  const status = form.querySelector('output');
  const send = form.querySelector('[type=submit]');
  const { aria2 } = await chrome.storage.local.get('aria2');
  el('folder').value = aria2?.folder || '';
  for (const path of new Set([aria2?.folder, ...(aria2?.folders || [])])) {
    if (path) el('destinations').append(new Option(path, path));
  }
  const id = location.hash.slice(1);
  if (/^direct-[a-f0-9-]+$/.test(id) && chrome.storage.session) {
    const item = (await chrome.storage.session.get(id))[id];
    document.documentElement.classList.add('direct-tab');
    el('direct').open = true;
    el('file-url').value = item?.linkUrl || '';
    el('folder').value = item?.folder || '';
    status.textContent = item?.error || '';
    await chrome.storage.session.remove(id);
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (send.disabled) return;
    send.disabled = true;
    status.textContent = 'Sending…';
    try {
      const result = await chrome.runtime.sendMessage({
        type: 'aria:add', link: el('file-url').value, folder: el('folder').value
      });
      if (!result.ok) throw new Error(result.error);
      el('file-url').value = '';
      status.textContent = 'Added to aria2-web.';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      send.disabled = false;
    }
  };
})();
