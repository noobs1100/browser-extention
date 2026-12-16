'use strict';

(function () {
  const list = document.getElementById('jobs');
  let busy = false;
  function node(tag, text) {
    const element = document.createElement(tag);
    element.textContent = text;
    return element;
  }
  async function refresh(command) {
    if (busy || list.closest('[hidden]') || document.hidden) return;
    list.querySelectorAll('button').forEach(button => { button.disabled = true; });
    busy = true;
    try {
      if (command) {
        const result = await chrome.runtime.sendMessage({ type: 'downloads', ...command });
        if (!result.ok) throw new Error(result.error);
      }
      const result = await chrome.runtime.sendMessage({ type: 'downloads' });
      if (!result.ok) throw new Error(result.error);
      const rows = [];
      for (const group of result.groups) {
        if (group.error) rows.push(node('p', group.name + ' · ' + group.error));
        for (const job of group.jobs) {
          const row = node('article', '');
          const bar = document.createElement('progress');
          bar.value = job.progress;
          const speed = job.speed >= 1048576 ? (job.speed / 1048576).toFixed(1) + ' MB/s' : Math.round(job.speed / 1024) + ' KB/s';
          row.append(node('strong', job.name), bar, node('small',
            [group.name, job.state, Math.floor(job.progress * 100) + '%', speed].join(' · ')));
          for (const action of [job.paused ? 'resume' : 'pause', 'cancel']) {
            const button = node('button', action === 'resume' ? 'Resume' : action === 'pause' ? 'Pause' : 'Cancel');
            button.className = 'btn';
            button.onclick = () => {
              if (action === 'cancel' && !confirm('Remove “' + job.name + '” from the queue?')) return;
              refresh({ server: group.id, job: job.id, action });
            };
            row.append(button);
          }
          rows.push(row);
        }
      }
      list.replaceChildren(...(rows.length ? rows : [node('small', 'No active downloads')]));
    } catch (error) {
      list.textContent = error.message;
    } finally {
      busy = false;
    }
  }
  document.addEventListener('show-jobs', () => refresh());
  refresh();
  setInterval(() => {
    if (!list.contains(document.activeElement)) refresh();
  }, 5000);
})();
