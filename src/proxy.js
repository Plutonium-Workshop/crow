'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const config = require('./config');
const { decodeText, withUtf8Charset } = require('./charset');
const { buildUpstreamHeaders, buildBrowserHeaders } = require('./headers');
const {
  getSessionId,
  mergeCookieHeader,
  rewriteSetCookieForBrowser,
  mirrorSetCookieForBrowser,
} = require('./cookies');
const { rewriteHtml } = require('./rewrite/html');
const { rewriteCss } = require('./rewrite/css');
const { rewriteJsSpecifiers } = require('./rewrite/js');
const { cookieNamespace } = require('./urls');

const JS_MIMES = new Set([
  'text/javascript', 'application/javascript', 'application/x-javascript', 'text/ecmascript',
  'application/ecmascript', 'text/jscript', 'application/x-ecmascript',
]);

let workerShimSource = null;
function getWorkerShim() {
  if (workerShimSource === null) {
    try {
      workerShimSource = fs.readFileSync(path.join(config.PUBLIC_DIR, 'crow.worker.js'), 'utf8');
    } catch {
      workerShimSource = '';
    }
  }
  return workerShimSource;
}

function classify(mime, pathname) {
  if (mime === 'text/html' || mime === 'application/xhtml+xml') return 'html';
  if (mime === 'text/css') return 'css';
  if (JS_MIMES.has(mime)) return 'js';
  if (mime === 'text/event-stream') return 'sse';
  if (!mime || mime === 'application/octet-stream') {
    if (/\.(?:m?js|cjs)$/i.test(pathname)) return 'js';
    if (/\.css$/i.test(pathname)) return 'css';
    if (/\.x?html?$/i.test(pathname)) return 'html';
  }
  return 'binary';
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function sendError(res, status, title, message) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} · Crow</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0e0e11;color:#f2f2f2;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
  main{max-width:560px;padding:32px;text-align:center}
  h1{font-size:20px;margin:0 0 12px}
  p{color:#b8b8c2;line-height:1.5;margin:0 0 20px;overflow-wrap:anywhere}
  a{color:#f2f2f2;text-decoration:none;border:1px solid #2e2e36;background:#17171c;border-radius:999px;padding:8px 16px;font-size:14px;display:inline-block}
  a:hover{text-decoration:underline}
</style></head>
<body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p><a href="/demo.html">Back to the proxy tester</a></main></body></html>`;
  const buf = Buffer.from(body, 'utf8');
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': String(buf.length),
    'cache-control': 'no-store',
  });
  res.end(buf);
}

function readRequestBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        const err = new Error('The request body is too large for Crow to forward.');
        err.status = 413;
        reject(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!done) {
        done = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on('error', (err) => {
      if (!done) {
        done = true;
        reject(err);
      }
    });
  });
}

async function pipeWebStream(webStream, res) {
  const nodeStream = Readable.fromWeb(webStream);
  await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    nodeStream.on('error', () => {
      res.destroy();
      finish();
    });
    res.on('error', () => {
      nodeStream.destroy();
      finish();
    });
    res.on('close', () => {
      nodeStream.destroy();
      finish();
    });
    nodeStream.on('end', finish);
    nodeStream.pipe(res);
  });
}

async function handleProxyRequest(req, res, targetUrl, options = {}) {
  const { sessions, workerHint = false } = options;
  const { sid, session, isNew } = sessions.get(getSessionId(req));
  const method = (req.method || 'GET').toUpperCase();

  let body = null;
  if (method !== 'GET' && method !== 'HEAD') {
    try {
      body = await readRequestBody(req, config.MAX_BODY_BYTES);
    } catch (err) {
      return sendError(res, err.status || 400, 'Request failed', err.message || 'The request could not be read.');
    }
  }

  const cookieHeader = mergeCookieHeader(session.jar, targetUrl, req.headers.cookie);
  const headers = buildUpstreamHeaders(req, targetUrl, cookieHeader);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.FETCH_TIMEOUT_MS);
  const onClose = () => {
    if (!res.writableEnded) controller.abort();
  };
  res.on('close', onClose);

  let upstream;
  try {
    upstream = await fetch(targetUrl.href, {
      method,
      headers,
      body: body && body.length ? body : undefined,
      redirect: 'manual',
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timeout);
    res.off('close', onClose);
    const cause = err && err.cause ? err.cause.code || err.cause.message : null;
    const detail = cause || (err && err.name === 'AbortError' ? 'The request timed out or was cancelled.' : String((err && err.message) || err));
    return sendError(res, 502, 'Upstream request failed', `Crow could not load ${targetUrl.href} (${detail}).`);
  }
  clearTimeout(timeout);

  try {
    const status = upstream.status;
    const upstreamType = upstream.headers.get('content-type') || '';
    const mime = upstreamType.split(';')[0].trim().toLowerCase();
    const kind = classify(mime, targetUrl.pathname);

    const proxyScope = { scheme: targetUrl.protocol.slice(0, -1), host: targetUrl.host };
    const cookiePrefix = cookieNamespace(targetUrl.origin);
    const mirroredCookies = [];
    for (const line of upstream.headers.getSetCookie()) {
      const stored = session.jar.store(line, targetUrl);
      const mirrored = rewriteSetCookieForBrowser(line, targetUrl, proxyScope, stored, cookiePrefix);
      if (mirrored) mirroredCookies.push(mirrored);
      const mirror = mirrorSetCookieForBrowser(line, targetUrl, stored, cookiePrefix);
      if (mirror) mirroredCookies.push(mirror);
    }
    if (isNew) {
      mirroredCookies.push(`${config.SESSION_COOKIE}=${sid}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`);
    }

    const withCookies = (h) => {
      if (mirroredCookies.length) h['set-cookie'] = mirroredCookies;
      return h;
    };

    // Responses without a body.
    if (method === 'HEAD' || status === 204 || status === 304 || status === 205) {
      if (upstream.body) upstream.body.cancel().catch(() => {});
      res.writeHead(status, withCookies(buildBrowserHeaders(upstream.headers, targetUrl)));
      res.end();
      return;
    }

    // Server-sent events stream directly so events arrive as they happen.
    if (kind === 'sse' && upstream.body) {
      res.writeHead(status, withCookies(buildBrowserHeaders(upstream.headers, targetUrl)));
      if (res.socket) res.socket.setNoDelay(true);
      res.flushHeaders();
      await pipeWebStream(upstream.body, res);
      return;
    }

    // Binary responses (images, media, fonts, archives, range requests) stream untouched.
    if (kind === 'binary') {
      res.writeHead(status, withCookies(buildBrowserHeaders(upstream.headers, targetUrl)));
      if (upstream.body) await pipeWebStream(upstream.body, res);
      else res.end();
      return;
    }

    // Text responses: decode, rewrite, and send as UTF-8.
    if (!upstream.body) {
      res.writeHead(status, withCookies(buildBrowserHeaders(upstream.headers, targetUrl)));
      res.end();
      return;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.length > config.MAX_TEXT_BYTES) {
      res.writeHead(status, withCookies(buildBrowserHeaders(upstream.headers, targetUrl)));
      res.end(buf);
      return;
    }

    const { text } = decodeText(buf, upstreamType, kind === 'html' ? 'html' : kind === 'css' ? 'css' : 'js');
    let output = text;
    let outMime = mime || (kind === 'html' ? 'text/html' : kind === 'css' ? 'text/css' : 'text/javascript');

    if (kind === 'html') {
      output = rewriteHtml(text, {
        pageUrl: targetUrl.href,
        baseUrl: targetUrl.href,
        prefix: config.PREFIX,
        runtimePrefix: config.RUNTIME_PREFIX,
      });
    } else if (kind === 'css') {
      output = rewriteCss(text, targetUrl.href);
    } else if (kind === 'js') {
      output = rewriteJsSpecifiers(text, targetUrl.href);
      const dest = req.headers['sec-fetch-dest'];
      const shim = getWorkerShim();
      if (shim && (workerHint || dest === 'worker' || dest === 'sharedworker')) {
        output = `${shim}\n;\n${output}`;
      }
    }
    outMime = outMime || 'text/plain';

    const finalBuf = Buffer.from(output, 'utf8');
    const finalHeaders = withCookies(buildBrowserHeaders(upstream.headers, targetUrl, {
      contentType: withUtf8Charset(upstreamType, outMime),
    }));
    finalHeaders['content-length'] = String(finalBuf.length);
    res.writeHead(status, finalHeaders);
    res.end(finalBuf);
  } catch (err) {
    sendError(res, 502, 'Response failed', `Crow lost the connection while loading ${targetUrl.href}.`);
  } finally {
    res.off('close', onClose);
  }
}

module.exports = { handleProxyRequest, sendError, classify, readRequestBody };
