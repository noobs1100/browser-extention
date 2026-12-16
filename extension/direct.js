'use strict';

(async function () {
  const el = id => document.getElementById(id);
  const form = el('download');
  const status = form.querySelector('output');
  const send = form.querySelector('[type=submit]');
  const { aria2, lastDirect } = await chrome.storage.local.get(['aria2', 'lastDirect']);
  if (lastDirect && Date.now() - lastDirect.time < 60000) {
    el('direct').open = true;
    status.textContent = lastDirect.title + ' · ' + lastDirect.message;
  }
  const servers = self.Aria.servers(aria2);
  const picker = el('aria-server');
  servers.forEach(server => picker.add(new Option(server.name, server.id)));
  picker.parentElement.hidden = servers.length < 2;
  let manual = false;
  function suggest() {
    const server = servers[picker.selectedIndex];
    if (!server || manual) return;
    const choices = new Set([server.folder, ...(server.folders || []), ...(server.rules || []).map(rule => rule.folder)]);
    el('destinations').replaceChildren(...[...choices].filter(Boolean).map(path => new Option(path, path)));
    try { el('folder').value = self.Aria.destination(server, el('file-url').value); }
    catch { el('folder').value = server.folder || ''; }
  }
  picker.onchange = () => { manual = false; suggest(); };
  el('file-url').oninput = suggest;
  el('folder').oninput = () => { manual = true; };
  suggest();
  form.onsubmit = async event => {
    event.preventDefault();
    if (send.disabled) return;
    send.disabled = true;
    status.textContent = 'Sending…';
    try {
      const result = await chrome.runtime.sendMessage({
        type: 'aria:add', server: picker.value, link: el('file-url').value, folder: el('folder').value
      });
      if (!result.ok) throw new Error(result.error);
      el('file-url').value = '';
      manual = false;
      suggest();
      status.textContent = 'Added to aria2-web.';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      send.disabled = false;
    }
  };
})();
