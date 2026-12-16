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

  servers(saved) {
    if (!saved) return [];
    const { others = [], ...primary } = saved;
    return [{ id: 'default', name: 'aria2-web', ...primary }, ...others];
  },

  async call(config, action, params = {}) {
    if (!config) throw new Error('Choose an aria2-web server.');
    let response;
    try {
      response = await fetch(config.address + '/api', {
        method: 'POST', redirect: 'error', credentials: 'omit',
        headers: { Authorization: 'Bearer ' + config.key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...params }), signal: AbortSignal.timeout(15000)
      });
      if (response.ok) {
        const data = await response.json();
        if (action === 'list' ? Array.isArray(data) && data.length === 3 && data.every(Array.isArray)
          : typeof data === 'string' && data) return data;
      }
    } catch {}
    if ([401, 403].includes(response?.status)) throw new Error('Check your aria2-web API key.');
    if (response?.status === 400) throw new Error('Request rejected. Check the link, folder or job status.');
    throw new Error(action === 'add' ? 'Check the queue before retrying. No confirmation received.' : 'Cannot reach aria2-web. Check the address and connection.');
  },

  destination(config, link) {
    const path = new URL(link).pathname.toLowerCase();
    return config.rules?.find(rule => rule.extensions.some(ext => path.endsWith('.' + ext)))?.folder ?? config.folder ?? '';
  },

  pending: new Set(),
  async add(config, link, destination) {
    if (!config) throw new Error('Set up aria2-web in Settings first.');
    let url;
    try { url = new URL(link); } catch {}
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        /\.torrent\/*$/i.test(url.pathname)) throw new Error('Enter a direct HTTP or HTTPS file link.');
    url.hash = '';
    const folder = this.folder(destination ?? this.destination(config, url.href));
    const token = config.address + ' ' + url.href;
    if (this.pending.has(token)) throw new Error('Already being added.');
    this.pending.add(token);
    try {
      const [active, waiting] = await this.call(config, 'list');
      if (active.concat(waiting).some(job => job.files?.some(file =>
        file.uris?.some(item => item.uri === url.href)))) throw new Error('Already in this download queue.');
      await this.call(config, 'add', { url: url.href, folder });
      return folder;
    } finally {
      this.pending.delete(token);
    }
  }
};
