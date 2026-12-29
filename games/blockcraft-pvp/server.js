#!/usr/bin/env node
// Serve the game and forward /sig to the local room coordinator.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const preview = process.argv.includes('--preview');
const privatePreview = preview && process.argv.includes('--private');
const ROOT = privatePreview ? path.join(__dirname, 'private', 'site') :
  preview ? path.join(__dirname, 'dist') : __dirname;
const PORT = Number(process.env.PORT || (privatePreview ? 8082 : preview ? 8081 : 8080));
const signal = require('./scripts/signal-proxy.cjs');
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535 || PORT === Number(process.env.SIG_PORT || 8765)) {
  console.error('PORT 应为 1 至 65535，且不能与 SIG_PORT 相同。');
  process.exit(1);
}
if (preview && !fs.existsSync(path.join(ROOT, 'release.json'))) {
  console.error('请先运行 npm run build' + (privatePreview ? ' -- --private' : ''));
  process.exit(1);
}
const signalArg = process.argv.indexOf('--signal');
let signalUrl;
if (signalArg !== -1) {
  const value = process.argv[signalArg + 1];
  if (!URL.canParse(value) || !/^wss?:\/\//i.test(value)) {
    console.error('--signal 需要 ws:// 或 wss:// 地址。');
    process.exit(1);
  }
  signalUrl = new URL(value);
  if (signalUrl.username || signalUrl.password || signalUrl.search || signalUrl.hash) {
    console.error('协调服务地址不能包含凭据、查询参数或片段。');
    process.exit(1);
  }
}

function log(...args) {
  console.log('[blockcraft]', ...args);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

/* Static files live next to server.js: index.html plus the src/ scripts. */
const extension = path.join(ROOT, 'private', 'index.js');
const localBuild = !preview && !process.argv.includes('--public') && fs.existsSync(extension);
function localRequest(req) {
  const host = req.headers.host || '';
  return localBuild && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
    ['localhost', '127.0.0.1', '[::1]'].some(name => host === name + ':' + PORT || PORT === 80 && host === name);
}

function serveFile(res, filePath, local = false) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found: ' + path.basename(filePath));
      return;
    }
    if (local && filePath === path.join(ROOT, 'index.html')) {
      data = data.toString('utf8').replace('<html ', '<html data-local ');
    }
    if (signalUrl && filePath === path.join(ROOT, 'net-config.js')) {
      data = data.toString('utf8') + '\nwindow.BC_NET_CONFIG.signalUrl = ' + JSON.stringify(signalUrl.href) + ';\n';
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      ...(local || privatePreview ? { 'Cross-Origin-Resource-Policy': 'same-origin' } : { 'Access-Control-Allow-Origin': '*' })
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  if (signal.isSignal(req.url)) return signal.proxy(req, res);
  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, uptime: Math.round(process.uptime()) }));
    return;
  }

  let rel = url.pathname;
  if (rel === '/' || rel === '') rel = '/index.html';
  let decoded;
  try {
    decoded = decodeURIComponent(rel);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad request');
    return;
  }

  const filePath = path.resolve(ROOT, '.' + path.posix.normalize('/' + decoded));
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  const relative = path.relative(ROOT, filePath).replaceAll('\\', '/');
  const local = localRequest(req);
  if (relative === 'src/local-extension.js' && local && req.headers['sec-fetch-site'] === 'same-origin' &&
      !req.headers.forwarded && !req.headers['x-forwarded-for']) {
    return serveFile(res, extension, true);
  }
  const allowed = /^(?:index\.html|manifest\.json|net-config\.js|balance\.json|assets\/[\w./-]+)$/.test(relative) ||
    (preview ? /^(?:bundles\/[\w.-]+\.js|release\.json|sw\.js|LICENSE)$/ : /^src\/[\w.-]+\.js$/).test(relative);
  if (!allowed) {
    res.writeHead(404);
    return res.end();
  }
  serveFile(res, filePath, local && relative === 'index.html');
});

server.on('upgrade', (req, socket, head) => {
  if (signal.isSignal(req.url)) return signal.proxy(req, socket, head);
  socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error('端口 ' + PORT + ' 已被占用，请设置其他 PORT 后重试。');
  } else {
    console.error('[blockcraft] server error:', err);
  }
  process.exit(1);
});

server.listen(PORT, privatePreview ? '127.0.0.1' : undefined, () => {
  if (signalUrl) log('协调服务 ' + signalUrl.href);
  const url = (privatePreview ? 'http://127.0.0.1:' : 'http://localhost:') + PORT;
  log(preview ? '发行预览' : '源码开发模式，修改后刷新页面即可生效');
  log('本机访问 ' + url);
  if (!privatePreview) {
    for (const nic of Object.values(require('node:os').networkInterfaces()).flat()) {
      if (nic.family === 'IPv4' && !nic.internal) log('局域网访问 http://' + nic.address + ':' + PORT);
    }
  }
  log('按 Ctrl+C 停止服务');
  if (process.platform === 'win32' && process.argv.includes('--open')) {
    require('node:child_process').execFile('rundll32.exe', ['url.dll,FileProtocolHandler', url],
      { windowsHide: true }, err => { if (err) log('请手动打开 ' + url); });
  }
});
