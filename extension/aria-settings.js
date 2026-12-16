'use strict';

(async function () {
  const el = id => document.getElementById(id);
  const form = el('aria');
  const picker = el('aria-picker');
  const status = form.querySelector('output');
  const servers = self.Aria.servers((await chrome.storage.local.get('aria2')).aria2);
  let index, dirty = false;
  function edit(i) {
    index = i;
    const server = servers[i] || {};
    form.reset();
    picker.replaceChildren(...servers.map((item, n) => new Option(item.name + (n ? '' : ' · Default'), n)));
    if (!servers[i]) picker.add(new Option('New server', i));
    picker.value = i;
    el('aria-name').value = server.name || '';
    el('address').value = server.address || '';
    el('key').value = server.key || '';
    el('default-folder').value = server.folder || '';
    el('folders').value = (server.folders || []).join('\n');
    el('routes').value = (server.rules || []).map(rule => rule.extensions.join(', ') + ' = ' + rule.folder).join('\n');
    el('primary').checked = i === 0;
    el('primary').disabled = i === 0;
    el('forget').hidden = !servers[i];
    status.textContent = '';
    dirty = false;
  }
  edit(0);
  function switchTo(i) {
    if (!dirty || confirm('Discard unsaved aria2-web changes?')) edit(i);
    else picker.value = index;
  }
  picker.onchange = () => switchTo(+picker.value);
  el('new-aria').onclick = () => switchTo(servers.length);
  form.oninput = event => {
    if (event.target === picker) return;
    dirty = true;
    status.textContent = 'Unsaved changes';
  };
  window.addEventListener('beforeunload', event => {
    if (dirty) { event.preventDefault(); event.returnValue = ''; }
  });
  el('address').oninput = () => { el('key').value = ''; };
  async function persist(next, selected) {
    const [primary, ...others] = next;
    if (primary) await chrome.storage.local.set({ aria2: { ...primary, others } });
    else await chrome.storage.local.remove('aria2');
    servers.splice(0, servers.length, ...next);
    edit(selected);
  }
  el('forget').onclick = async () => {
    if (!confirm('Remove this server and its folders?')) return;
    await persist(servers.filter((_, i) => i !== index), 0);
    status.textContent = 'Connection removed.';
  };
  async function check(save) {
    if (!form.reportValidity() || form.inert) return;
    try {
      const config = self.Aria.connection(el('address').value, el('key').value,
        el('default-folder').value, el('folders').value);
      config.id = servers[index]?.id || crypto.randomUUID();
      config.name = el('aria-name').value.trim() || new URL(config.address).host;
      config.rules = el('routes').value.split('\n').filter(line => line.trim()).map(line => {
        const [types, path, extra] = line.split('=');
        const extensions = types.split(',').map(ext => ext.trim().toLowerCase().replace(/^\./, ''));
        if (!path?.trim() || extra !== undefined || extensions.some(ext => !/^[a-z0-9._-]+$/.test(ext))) {
          throw new Error('Use a rule such as zip, rar = Archives.');
        }
        return { extensions, folder: self.Aria.folder(path) };
      });
      form.inert = true;
      status.textContent = 'Testing connection…';
      const result = await chrome.runtime.sendMessage({ type: 'aria:test', config });
      if (!result.ok) throw new Error(result.error);
      if (save) {
        const next = servers.slice();
        next[index] = config;
        if (el('primary').checked) next.unshift(...next.splice(index, 1));
        await persist(next, next.indexOf(config));
      }
      status.textContent = save ? 'aria2-web saved.' : 'Connected successfully.';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      form.inert = false;
    }
  }
  el('test-aria').onclick = () => check(false);
  form.onsubmit = event => { event.preventDefault(); check(true); };
})();
