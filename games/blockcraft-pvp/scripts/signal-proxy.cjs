'use strict';
const http = require('node:http');
const port = Number(process.env.SIG_PORT || 8765);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid SIG_PORT');

function isSignal(url) {
  return /^\/sig(?:[/?]|$)/.test(url);
}

// Only the local coordinator is a valid upstream. Preserve the /sig prefix.
function proxy(req, client, head) {
  const upgrade = head !== undefined;
  function unavailable() {
    if (upgrade) return client.destroy();
    if (client.headersSent) return client.destroy();
    client.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    client.end('本地协调服务未启动，请另开终端运行 npm run signal');
  }
  const upstream = http.request({
    host: '127.0.0.1', port, method: req.method, path: req.url,
    headers: req.headers, agent: false
  });
  upstream.on('error', unavailable);
  upstream.setTimeout(10000, () => upstream.destroy());
  client.once('close', () => upstream.destroy());
  upstream.on('response', res => {
    if (upgrade) { res.destroy(); return unavailable(); }
    client.writeHead(res.statusCode, res.headers);
    res.on('error', () => client.destroy()).pipe(client);
  });
  upstream.on('upgrade', (res, socket, rest) => {
    if (!upgrade || client.destroyed) return socket.destroy();
    socket.setTimeout(0);
    socket.on('error', () => client.destroy());
    socket.once('close', () => client.destroy());
    client.once('close', () => socket.destroy());
    client.write('HTTP/1.1 101 Switching Protocols\r\n');
    for (let i = 0; i < res.rawHeaders.length; i += 2)
      client.write(res.rawHeaders[i] + ': ' + res.rawHeaders[i+1] + '\r\n');
    client.write('\r\n');
    if (rest.length) client.write(rest);
    if (head.length) socket.write(head);
    socket.pipe(client).pipe(socket);
  });
  if (upgrade) {
    client.on('error', () => upstream.destroy());
    upstream.end();
  } else req.pipe(upstream);
}

module.exports = { isSignal, proxy };
