'use strict';

async function downloads(message) {
  const { aria2 } = await chrome.storage.local.get('aria2');
  const servers = [
    ...self.Aria.servers(aria2).map(client => ({ client, id: 'aria-' + client.id })),
    ...Config.configuredClients(await getSettings()).map(client => ({ client, id: 'qb-' + client.id }))
  ];
  if (message.action) {
    const server = servers.find(item => item.id === message.server);
    if (!server || !['pause', 'resume', 'cancel'].includes(message.action) || !/^[a-f0-9]{1,64}$/i.test(message.job)) {
      throw new Error('Invalid download.');
    }
    const { client } = server;
    if (server.id.startsWith('aria-')) {
      const action = { pause: 'pause', resume: 'unpause', cancel: 'remove' }[message.action];
      await self.Aria.call(client, action, { id: message.job });
    } else {
      const version = (await (await request(client, '/api/v2/app/version')).text()).trim();
      const modern = parseInt(version.replace(/^v/, ''), 10) >= 5;
      const action = { pause: modern ? 'stop' : 'pause', resume: modern ? 'start' : 'resume', cancel: 'delete' }[message.action];
      const body = new FormData();
      body.append('hashes', message.job);
      if (action === 'delete') body.append('deleteFiles', 'false');
      await request(client, '/api/v2/torrents/' + action, { method: 'POST', body });
    }
    return {};
  }
  const groups = await Promise.all(servers.map(async ({ client, id }) => {
    try {
      let jobs;
      if (id.startsWith('aria-')) {
        const [active, waiting] = await self.Aria.call(client, 'list');
        jobs = active.concat(waiting).map(job => ({
          id: job.gid, name: job.files?.[0]?.path?.split('/').pop() || job.gid,
          progress: Number(job.completedLength) / Number(job.totalLength || 0) || 0,
          speed: +job.downloadSpeed, paused: job.status === 'paused', state: job.status
        }));
      } else {
        const result = await request(client, '/api/v2/torrents/info');
        jobs = JSON.parse(await result.text()).filter(job => job.progress < 1).map(job => ({
          id: job.hash, name: job.name, progress: job.progress, speed: job.dlspeed,
          paused: /^(paused|stopped)/i.test(job.state), state: job.state
        }));
      }
      return { id, name: client.name, jobs };
    } catch {
      return { id, name: client.name, error: 'Unavailable', jobs: [] };
    }
  }));
  return { groups };
}
