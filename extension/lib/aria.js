'use strict';

self.Aria = {
  folder(value = '') {
    const path = value.trim();
    if (path && (path.includes('\\') || /^[a-z]:/i.test(path) ||
      path.split('/').some(part => !part || part === '.' || part === '..'))) {
      throw new Error('Use a relative subfolder such as Media/Shows.');
    }
    return path;
  },

  connection(address, key, folder, folders) {
    let url;
    try { url = new URL(address); } catch {}
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        url.search || url.hash || !key.trim()) throw new Error('Check the server address and API key.');
    return {
      address: url.href.replace(/\/+$/, '').replace(/\/api$/, ''),
      key: key.trim(),
      folder: this.folder(folder),
      folders: [...new Set(folders.split('\n').map(line => this.folder(line)).filter(Boolean))]
    };
  },

  async add(config, link, destination) {
    let url;
    try { url = new URL(link); } catch {}
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        /\.torrent\/*$/i.test(url.pathname)) throw new Error('Enter a direct HTTP or HTTPS file link.');
    if (!config) throw new Error('Set up aria2-web in Settings first.');
    const folder = this.folder(destination ?? config.folder);
    let response;
    try {
      response = await fetch(config.address + '/api', {
        method: 'POST', redirect: 'error', credentials: 'omit',
        headers: { Authorization: 'Bearer ' + config.key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add', url: url.href, folder }),
        signal: AbortSignal.timeout(15000)
      });
      if (response.ok && typeof await response.json() === 'string') return;
    } catch {}
    if (response?.status === 400) throw new Error('Check the file link and subfolder.');
    if ([401, 403].includes(response?.status)) throw new Error('Check your aria2-web API key in Settings.');
    throw new Error('Could not confirm the download. Check aria2-web before retrying.');
  }
};
