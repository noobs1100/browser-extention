// Run against a disposable aria2-web instance with a local file source.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { once } = require('node:events');
global.self = global;
require('../extension/lib/aria.js');

(async () => {
  const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'aria-test-'));
  const password = crypto.randomUUID();
  const source = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Length': 10000000 });
    res.write(Buffer.alloc(1024));
  });
  await once(source.listen(0, '127.0.0.1'), 'listening');
  const probe = http.createServer();
  await once(probe.listen(0, '127.0.0.1'), 'listening');
  const addr = '127.0.0.1:' + probe.address().port;
  probe.close();
  const address = 'http://' + addr;
  const child = spawn(process.argv[2], ['-listen', addr, '-dir', dir], {
    env: { ...process.env, ARIA2_WEB_PASSWORD: password, ARIA2_WEB_CONFIG: dir },
    stdio: 'ignore'
  });
  try {
    let key;
    for (let i = 0; i < 50; i++) {
      await delay(100);
      const res = await fetch(address + '/keys', {
        method: 'POST', headers: { 'X-Aria-Web': '1', Authorization: 'Basic ' + Buffer.from('admin:' + password).toString('base64') },
        body: JSON.stringify({ action: 'create', name: 'test' })
      }).catch(() => null);
      if (res?.ok) { key = (await res.json()).secret; break; }
    }
    assert(key);
    const config = { address, key, rules: [{ extensions: ['zip'], folder: 'Archives' }] };
    const link = 'http://127.0.0.1:' + source.address().port + '/sample.zip';
    await assert.rejects(Aria.call({ ...config, key: 'invalid' }, 'list'), /API key/);
    assert.equal(await Aria.add(config, link), 'Archives');
    await delay(300);
    await assert.rejects(Aria.add(config, link), /Already/);
    const [active, waiting] = await Aria.call(config, 'list');
    const job = active.concat(waiting)[0];
    assert(job.dir.endsWith('/Archives'));
    for (const action of ['pause', 'unpause', 'remove']) {
      await Aria.call(config, action, { id: job.gid });
      await delay(500);
    }
    console.log('Live aria2-web authentication, folder routing, duplicates and queue controls passed');
  } finally {
    child.kill();
    source.closeAllConnections();
    source.close();
    await Promise.race([once(child, 'exit'), delay(2000)]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
