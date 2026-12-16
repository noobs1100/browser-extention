'use strict';

(function () {
  const el = id => document.getElementById(id);
  const status = el('backup-status');
  const encoder = new TextEncoder();
  const random = length => crypto.getRandomValues(new Uint8Array(length));
  async function derive(password, salt) {
    const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
      material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function transfer(file) {
    const password = el('passphrase').value;
    if (password.length < 10) {
      status.textContent = 'Enter at least 10 characters.';
      return;
    }
    el('restore').disabled = el('export').disabled = true;
    try {
      if (!file) {
        const stored = await chrome.storage.local.get(['settings', 'aria2']);
        if (!stored.settings && !stored.aria2) {
          status.textContent = 'Save a server or preferences before exporting.';
          return;
        }
        const salt = random(16), iv = random(12);
        const key = await derive(password, salt);
        const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(JSON.stringify(stored)));
        const contents = JSON.stringify({ version: 1, salt: [...salt], iv: [...iv], data: [...new Uint8Array(data)] });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([contents], { type: 'application/json' }));
        link.download = 'downloads-settings.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        status.textContent = 'Encrypted backup created.';
      } else {
        const backup = JSON.parse(await file.text());
        if (backup.version !== 1 || !Array.isArray(backup.data)) throw new Error();
        const key = await derive(password, new Uint8Array(backup.salt));
        const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(backup.iv) },
          key, new Uint8Array(backup.data));
        const { settings, aria2 } = JSON.parse(new TextDecoder().decode(plain));
        if (!settings && !aria2) throw new Error();
        const servers = self.Aria.servers(aria2);
        for (const server of servers) self.Aria.connection(server.address, server.key, server.folder, (server.folders || []).join('\n'));
        if (!confirm('Replace saved settings and unsaved edits with this backup? Download queues will stay on their servers.')) return;
        await chrome.storage.local.set({ settings: self.Magnet2QBConfig.normalizeSettings(settings), aria2: aria2 || null });
        location.reload();
      }
    } catch {
      status.textContent = file ? 'Restore failed. Check the password and backup file.' : 'Could not create the backup.';
    } finally {
      el('passphrase').value = '';
      el('restore').disabled = el('export').disabled = false;
    }
  }
  el('export').onclick = () => transfer();
  el('restore').onclick = () => el('backup-file').click();
  el('backup-file').onchange = event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) transfer(file);
  };
})();
