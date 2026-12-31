'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./src/config');
const { SessionStore, getSessionId } = require('./src/cookies');
const {
  parseProxyUrl,
  normalizeEntryUrl,
  proxyPathForUrl,
  originalFromProxyHref,
  isProxyPath,
} = require('./src/urls');
const { handleProxyRequest, readRequestBody } = require('./src/proxy');
const { handleUpgrade } = require('./src/websocket');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

const ROOT_FILES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/demo': 'demo.html',
  '/demo.html': 'demo.html',
};

function sendText(res, status, text) {
  const buf = Buffer.from(String(text), 'utf8');
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': String(buf.length),
    'cache-control': 'no-store',
  });
  res.end(buf);
}

function redirect(res, location, status = 302) {
  res.writeHead(status, {
    location,
    'cache-control': 'no-store',
    'content-length': '0',
  });
  res.end();
}

function sendHtml(res, status, html) {
  const buf = Buffer.from(html, 'utf8');
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': String(buf.length),
    'cache-control': 'no-store',
  });
  res.end(buf);
}

function serveFile(req, res, filePath, contentType) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return sendText(res, 404, 'Not found');
  }
  if (!stat.isFile()) return sendText(res, 404, 'Not found');
  res.writeHead(200, {
    'content-type': contentType || MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    'content-length': String(stat.size),
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

function serveAsset(req, res, pathname) {
  const rel = pathname.slice('/assets/'.length);
  if (!rel || rel.includes('..') || rel.includes('\\') || !/^[a-zA-Z0-9._/-]+$/.test(rel)) {
    return sendText(res, 404, 'Not found');
  }
  const assetsRoot = path.join(config.ROOT, 'assets');
  const filePath = path.resolve(assetsRoot, rel);
  if (!filePath.startsWith(assetsRoot + path.sep)) return sendText(res, 404, 'Not found');
  return serveFile(req, res, filePath, MIME[path.extname(filePath).toLowerCase()]);
}

function sendBadProxyUrl(res) {
  return sendHtml(res, 400, `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Invalid proxy URL · Crow</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0e0e11;color:#f2f2f2;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}main{max-width:560px;padding:32px;text-align:center}h1{font-size:20px;margin:0 0 12px}p{color:#b8b8c2;line-height:1.5;margin:0 0 14px}code{background:#17171c;border:1px solid #2e2e36;border-radius:6px;padding:2px 6px;font-size:13px}a{color:#f2f2f2;text-decoration:none;border:1px solid #2e2e36;background:#17171c;border-radius:999px;padding:8px 16px;font-size:14px;display:inline-block;margin-top:10px}a:hover{text-decoration:underline}</style></head>
<body><main><h1>That is not a valid proxy URL</h1>
<p>Crow URLs look like <code>/p/https/example.com/page</code>. Enter a link in the tester and Crow will build the URL for you.</p>
<a href="/demo.html">Back to the proxy tester</a></main></body></html>`);
}

// The proxied page runtime mirrors document.cookie writes here so cookies set by page
// scripts also reach WebSocket handshakes, which the browser sends without proxy-path cookies.
async function handleCookieSync(req, res, sessions) {
  if (req.method !== 'POST') return sendText(res, 405, 'Method not allowed');
  let body;
  try {
    body = await readRequestBody(req, 16 * 1024);
  } catch {
    return sendText(res, 413, 'Request body too large');
  }
  let data;
  try {
    data = JSON.parse(body.toString('utf8'));
  } catch {
    return sendText(res, 400, 'Bad request');
  }
  if (!data || typeof data.url !== 'string' || typeof data.cookie !== 'string') return sendText(res, 400, 'Bad request');
  let url;
  try {
    url = new URL(data.url);
  } catch {
    url = null;
  }
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return sendText(res, 400, 'Bad request');
  const { session } = sessions.get(getSessionId(req));
  session.jar.store(data.cookie.slice(0, 4096), url);
  res.writeHead(204, { 'cache-control': 'no-store' });
  res.end();
}

// Find and remove the "__crow=w" marker the runtime appends to worker script URLs.
function stripWorkerMarker(rawUrl) {
  const marker = '__crow=w';
  if (rawUrl.endsWith(`?${marker}`)) return { rawUrl: rawUrl.slice(0, -(marker.length + 1)), marked: true };
  if (rawUrl.endsWith(`&${marker}`)) return { rawUrl: rawUrl.slice(0, -(marker.length + 1)), marked: true };
  return { rawUrl, marked: false };
}

async function route(req, res, sessions) {
  if (!req.url || req.url[0] !== '/') return sendText(res, 400, 'Bad request');
  const qIdx = req.url.indexOf('?');
  const pathname = qIdx === -1 ? req.url : req.url.slice(0, qIdx);
  const search = qIdx === -1 ? '' : req.url.slice(qIdx);

  // 1. Proxied pages and resources.
  if (isProxyPath(pathname)) {
    const stripped = stripWorkerMarker(req.url);
    const parsed = parseProxyUrl(stripped.rawUrl);
    if (!parsed) return sendBadProxyUrl(res);
    const url = parsed.url;
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return sendText(res, 400, 'WebSocket URLs (ws://, wss://) are used from inside proxied pages, not opened directly.');
    }
    // Canonical form has a slash after the host: /p/https/example.com/
    if (url.pathname === '/') {
      const qMark = stripped.rawUrl.indexOf('?');
      const rawPath = qMark === -1 ? stripped.rawUrl : stripped.rawUrl.slice(0, qMark);
      if (!rawPath.endsWith('/')) {
        return redirect(res, `${rawPath}/${qMark === -1 ? '' : stripped.rawUrl.slice(qMark)}`, 301);
      }
    }
    return handleProxyRequest(req, res, url, { sessions, workerHint: stripped.marked });
  }

  // 2. Crow runtime files.
  if (pathname.startsWith(config.RUNTIME_PREFIX)) {
    const name = pathname.slice(config.RUNTIME_PREFIX.length);
    if (name === 'client.js' || name === 'worker.js') {
      return serveFile(req, res, path.join(config.PUBLIC_DIR, `crow.${name}`), 'text/javascript; charset=utf-8');
    }
    if (name === 'cookie') {
      return handleCookieSync(req, res, sessions);
    }
    return sendText(res, 404, 'Not found');
  }

  // 3. Entry point: /go?url=... sends the browser to the canonical proxy URL.
  if (pathname === '/go') {
    const input = new URLSearchParams(search).get('url') || '';
    const normalized = normalizeEntryUrl(input);
    if (!normalized) return redirect(res, '/demo.html?error=invalid');
    return redirect(res, proxyPathForUrl(new URL(normalized), true));
  }

  // 4. Crow pages and static assets.
  if (Object.prototype.hasOwnProperty.call(ROOT_FILES, pathname)) {
    return serveFile(req, res, path.join(config.ROOT, ROOT_FILES[pathname]), 'text/html; charset=utf-8');
  }
  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    return res.end();
  }
  if (pathname.startsWith('/assets/')) {
    return serveAsset(req, res, pathname);
  }

  // 5. Root-relative fallback. A proxied page asked for "/something" on the proxy origin.
  const referer = req.headers.referer;
  if (referer) {
    let refUrl = null;
    try {
      refUrl = new URL(referer);
    } catch {
      refUrl = null;
    }
    if (refUrl && refUrl.host === req.headers.host && isProxyPath(refUrl.pathname)) {
      const original = originalFromProxyHref(refUrl.href);
      if (original) {
        let target = null;
        try {
          target = new URL(pathname + search, original);
        } catch {
          target = null;
        }
        if (target && (target.protocol === 'http:' || target.protocol === 'https:')) {
          const isNavigation = req.method === 'GET'
            && (req.headers['sec-fetch-mode'] === 'navigate' || /text\/html/.test(req.headers.accept || ''));
          if (isNavigation) return redirect(res, proxyPathForUrl(target, true));
          return handleProxyRequest(req, res, target, { sessions, workerHint: false });
        }
      }
    }
  }

  return sendHtml(res, 404, `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not found · Crow</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0e0e11;color:#f2f2f2;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}main{max-width:480px;padding:32px;text-align:center}h1{font-size:20px;margin:0 0 12px}p{color:#b8b8c2;line-height:1.5;margin:0 0 20px}a{color:#f2f2f2;text-decoration:none;border:1px solid #2e2e36;background:#17171c;border-radius:999px;padding:8px 16px;font-size:14px;display:inline-block}a:hover{text-decoration:underline}</style></head>
<body><main><h1>Page not found</h1><p>Crow does not have a file at this path, and it could not find a proxied page that asked for it.</p><a href="/demo.html">Open the proxy tester</a></main></body></html>`);
}

function createServer() {
  const sessions = new SessionStore();
  const server = http.createServer((req, res) => {
    route(req, res, sessions).catch((err) => {
      console.error('[crow] request error:', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Crow internal error');
      } else {
        res.destroy();
      }
    });
  });
  server.on('upgrade', (req, socket, head) => {
    try {
      handleUpgrade(req, socket, head, { sessions });
    } catch {
      socket.destroy();
    }
  });
  server.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  });
  return server;
}

function start() {
  const server = createServer();
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[crow] Port ${config.PORT} is already in use. Start Crow with another port, for example: PORT=3002 npm start`);
    } else {
      console.error('[crow] Server error:', err);
    }
    process.exit(1);
  });
  server.listen(config.PORT, config.HOST, () => {
    const base = `http://${config.HOST}:${config.PORT}`;
    console.log(`Crow proxy is running at ${base}`);
    console.log(`Test the proxy at ${base}/demo.html`);
  });
  return server;
}

if (require.main === module) start();

module.exports = { createServer, start };
