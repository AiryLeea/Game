'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const root = path.resolve(__dirname, '..');

async function freePort() {
  const server = net.createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

async function start(t, exe, args, env, url) {
  const child = spawn(exe, args, { cwd: root, env: {...process.env, ...env}, windowsHide: true, stdio: 'inherit' });
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await closed;
  });
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) throw Error('Failed to launch ' + exe);
    try {
      const res = await fetch(url, {signal: AbortSignal.timeout(500)});
      if (res.ok && (await res.json()).ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error('Timed out waiting for ' + url);
}

test('development serves current source and keeps private files out of the site', async t => {
  const PORT = await freePort();
  const base = 'http://127.0.0.1:' + PORT;
  await start(t, process.execPath, ['server.js','--public'], {PORT}, base + '/health');
  const page = await (await fetch(base)).text();
  assert.match(page, /const production = false/);
  assert.doesNotMatch(page, /<html data-local/);
  assert.equal(await (await fetch(base + '/net-config.js')).text(),
    fs.readFileSync(path.join(root, 'net-config.js'), 'utf8'));
  const socket = new WebSocket(base.replace('http:', 'ws:'));
  await once(socket, 'error', {signal: AbortSignal.timeout(5000)});
  const src = await fetch(base + '/src/99-boot.js');
  assert.equal(src.headers.get('cache-control'), 'no-store');
  assert.equal(await src.text(), fs.readFileSync(path.join(root, 'src/99-boot.js'), 'utf8'));
  for (const file of ['server.js','private/index.js','private/site/index.html','src/local-extension.js','data/rooms.sqlite','signal-server/bc_signal.py','tests/harness.cjs','dist/index.html','release.json'])
    assert.equal((await fetch(base + '/' + file)).status, 404, file);
});

test('a development server can point browsers at an external coordinator without editing files', async t => {
  const PORT = await freePort();
  const base = 'http://127.0.0.1:' + PORT;
  const url = 'wss://rooms.example.org/sig';
  await start(t, process.execPath, ['server.js', '--signal', url], {PORT}, base + '/health');
  const window = {};
  Function('window', await (await fetch(base + '/net-config.js')).text())(window);
  assert.equal(window.BC_NET_CONFIG.signalUrl, url);
  assert.ok(window.BC_NET_CONFIG.stun.length);
  Function('window', fs.readFileSync(path.join(root, 'net-config.js'), 'utf8'))(window);
  assert.equal(window.BC_NET_CONFIG.signalUrl, 'auto');
});

if (process.env.BC_VERIFY_RELEASE === '1') {
  test('preview serves the release and proxies HTTP and WebSocket signaling', {timeout: 30000}, async t => {
    const PORT = await freePort(), SIG_PORT = await freePort();
    const base = 'http://127.0.0.1:' + PORT;
    const env = {PORT, SIG_PORT, SIG_HOST:'127.0.0.1', BC_ARCHIVE:':memory:'};
    await start(t, process.env.BC_PYTHON || 'python', ['-B', 'signal-server/bc_signal.py'], env,
      'http://127.0.0.1:' + SIG_PORT + '/health');
    await start(t, process.execPath, ['server.js','--preview'], env, base + '/health');
    const release = await (await fetch(base + '/release.json')).json();
    const hash = require('node:crypto').hash;
    for (const [name, file] of Object.entries({html:'index.html', game:'bundles/game.' + release.build + '.js',
        round:'bundles/round.' + release.build + '.js'})) {
      const data = await (await fetch(base + '/' + file)).arrayBuffer();
      assert.equal(hash('sha256', new Uint8Array(data)), release[name]);
    }
    assert.equal((await fetch(base + '/src/99-boot.js')).status, 404);
    assert.ok((await (await fetch(base + '/sig/health')).json()).coordinator);
    assert.ok((await fetch(base + '/sig/rooms')).ok);
    const ws = new WebSocket(base.replace('http:', 'ws:') + '/sig?room=LOCALTEST');
    try {
      const signal = AbortSignal.timeout(5000);
      const [ready] = await once(ws, 'message', {signal});
      assert.equal(JSON.parse(ready.data).k, 'ready');
      const response = once(ws, 'message', {signal});
      ws.send(JSON.stringify({k:'ping'}));
      const [message] = await response;
      assert.equal(JSON.parse(message.data).k, 'pong');
    } finally { ws.close(); }
  });
}
