'use strict';

const net = require('node:net');
const tls = require('node:tls');
const { parseProxyUrl } = require('./urls');
const { getSessionId, mergeCookieHeader } = require('./cookies');

function headerName(key) {
  return key.replace(/(^|-)([a-z])/g, (m, dash, ch) => dash + ch.toUpperCase());
}

// Tunnels a browser WebSocket opened to /p/ws/<host>/<path> or /p/wss/<host>/<path>
// to the real upstream WebSocket. After the upgraded handshake, bytes are relayed raw.
function handleUpgrade(req, clientSocket, head, { sessions }) {
  clientSocket.on('error', () => {});

  const target = parseProxyUrl(req.url || '');
  if (!target || (target.url.protocol !== 'ws:' && target.url.protocol !== 'wss:')) {
    clientSocket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  const url = target.url;
  const isSecure = url.protocol === 'wss:';
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = Number(url.port) || (isSecure ? 443 : 80);

  const { session } = sessions.get(getSessionId(req));
  const cookieUrl = {
    protocol: isSecure ? 'https:' : 'http:',
    host: url.host,
    hostname: url.hostname,
    port: url.port,
    pathname: url.pathname,
  };
  const cookies = mergeCookieHeader(session.jar, cookieUrl, req.headers.cookie);

  const lines = [
    `GET ${url.pathname}${url.search} HTTP/1.1`,
    `Host: ${url.host}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
  ];
  if (req.headers['sec-websocket-key']) lines.push(`Sec-WebSocket-Key: ${req.headers['sec-websocket-key']}`);
  lines.push(`Sec-WebSocket-Version: ${req.headers['sec-websocket-version'] || '13'}`);
  for (const key of ['sec-websocket-protocol', 'sec-websocket-extensions', 'user-agent', 'accept-language', 'cache-control', 'pragma']) {
    if (req.headers[key]) lines.push(`${headerName(key)}: ${req.headers[key]}`);
  }
  if (req.headers.origin) lines.push(`Origin: ${isSecure ? 'https' : 'http'}://${url.host}`);
  if (cookies) lines.push(`Cookie: ${cookies}`);
  lines.push('', '');
  const handshake = lines.join('\r\n');

  const upstream = isSecure
    ? tls.connect({
      host,
      port,
      servername: net.isIP(host) ? undefined : host,
      ALPNProtocols: ['http/1.1'],
    })
    : net.connect({ host, port });

  let connected = false;
  let timer = null;
  const armTimer = () => {
    clearTimeout(timer);
    // Covers both the TCP/TLS connect and the upstream upgrade response.
    timer = setTimeout(() => {
      upstream.destroy();
      clientSocket.destroy();
    }, 20000);
  };
  armTimer();

  const onConnected = () => {
    if (connected) return;
    connected = true;
    armTimer();
    upstream.write(handshake);
    if (head && head.length) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  };

  upstream.once(isSecure ? 'secureConnect' : 'connect', onConnected);
  upstream.once('data', () => clearTimeout(timer));
  upstream.on('close', () => {
    clearTimeout(timer);
    if (connected) clientSocket.destroy();
  });
  upstream.on('error', () => {
    clearTimeout(timer);
    if (connected) clientSocket.destroy();
    else clientSocket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  clientSocket.on('close', () => {
    clearTimeout(timer);
    upstream.destroy();
  });
}

module.exports = { handleUpgrade };
