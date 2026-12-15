'use strict';

(async function () {
  const el = id => document.getElementById(id);
  const form = el('aria');
  const status = form.querySelector('output');
  const { aria2 } = await chrome.storage.local.get('aria2');
  if (aria2) {
    el('address').value = aria2.address;
    el('key').value = aria2.key;
    el('default-folder').value = aria2.folder || '';
    el('folders').value = (aria2.folders || []).join('\n');
    el('forget').hidden = false;
  }
  form.oninput = () => { status.textContent = 'Unsaved changes'; };
  el('address').oninput = () => { el('key').value = ''; };
  el('forget').onclick = async () => {
    if (!confirm('Remove the saved aria2-web connection and folders?')) return;
    await chrome.storage.local.remove('aria2');
    form.reset();
    el('forget').hidden = true;
    status.textContent = 'Connection removed.';
  };
  form.onsubmit = async event => {
    event.preventDefault();
    try {
      const config = self.Aria.connection(el('address').value, el('key').value,
        el('default-folder').value, el('folders').value);
      await chrome.storage.local.set({ aria2: config });
      el('forget').hidden = false;
      status.textContent = 'aria2-web saved.';
    } catch (error) {
      status.textContent = error.message;
    }
  };
})();
