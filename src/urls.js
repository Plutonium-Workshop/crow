'use strict';

const crypto = require('node:crypto');
const { PREFIX } = require('./config');

// Schemes that must never be rewritten into proxy URLs.
const IGNORED_SCHEME = /^(?:data|blob|javascript|mailto|tel|sms|magnet|about|file|filesystem|chrome|chrome-extension|moz-extension|edge|view-source|jar):/i;
const HTTP_SCHEME = /^https?:\/\//i;
const HOST_RE = /^(?:\[[0-9a-fA-F:.]+\]|[a-zA-Z0-9._-]+)(?::\d{1,5})?$/;

function isProxyPath(pathname) {
  return typeof pathname === 'string' && pathname.startsWith(PREFIX);
}

// Proxy URLs mirror the target path: /p/<scheme>/<host>/<path>?<query>
// This keeps relative URL resolution native in the browser.
function parseProxyPath(pathname) {
  if (!isProxyPath(pathname)) return null;
  const rest = pathname.slice(PREFIX.length);
  const slash = rest.indexOf('/');
  if (slash === -1) return null;
  const scheme = rest.slice(0, slash);
  if (scheme !== 'http' && scheme !== 'https' && scheme !== 'ws' && scheme !== 'wss') return null;
  const afterScheme = rest.slice(slash + 1);
  const hostEnd = afterScheme.indexOf('/');
  const host = hostEnd === -1 ? afterScheme : afterScheme.slice(0, hostEnd);
  const path = hostEnd === -1 ? '/' : afterScheme.slice(hostEnd);
  if (!host || !HOST_RE.test(host)) return null;
  return { scheme, host, path };
}

// Parse a full request URL ("/p/https/example.com/a?b=1") into a URL object.
function parseProxyUrl(rawUrl) {
  const q = rawUrl.indexOf('?');
  const pathname = q === -1 ? rawUrl : rawUrl.slice(0, q);
  const search = q === -1 ? '' : rawUrl.slice(q);
  const parsed = parseProxyPath(pathname);
  if (!parsed) return null;
  let url;
  try {
    url = new URL(`${parsed.scheme}://${parsed.host}${parsed.path}${search}`);
  } catch {
    return null;
  }
  if (url.protocol !== `${parsed.scheme}:`) return null;
  return { url };
}

function proxyPathForUrl(url, includeHash = false) {
  const proto = url.protocol.slice(0, -1);
  let out = `${PREFIX}${proto}/${url.host}${url.pathname || '/'}${url.search}`;
  if (includeHash && url.hash) out += url.hash;
  return out;
}

// Rewrite one URL reference found in HTML/CSS/JS/headers into a root-relative proxy URL.
function toProxyHref(raw, baseUrl) {
  if (raw == null) return raw;
  const s = String(raw).trim();
  if (!s || s[0] === '#' || IGNORED_SCHEME.test(s)) return raw;
  let u;
  try {
    u = new URL(s, baseUrl);
  } catch {
    return raw;
  }
  if (u.protocol === 'http:' || u.protocol === 'https:') return proxyPathForUrl(u, true);
  return raw;
}

// Turn a proxied URL back into the original URL. Returns null when it is not a proxy URL.
function originalFromProxyHref(href) {
  let u;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  const parsed = parseProxyPath(u.pathname);
  if (!parsed) return null;
  if (parsed.scheme !== 'http' && parsed.scheme !== 'https') return null;
  return `${parsed.scheme}://${parsed.host}${parsed.path}${u.search}${u.hash}`;
}

// Normalize user input from the address bar. Returns an absolute http(s) URL or null.
function normalizeEntryUrl(input) {
  if (typeof input !== 'string') return null;
  let s = input.trim();
  if (!s) return null;
  const localHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(s);
  if (s.startsWith('//')) {
    s = `https:${s}`;
  } else if (!HTTP_SCHEME.test(s)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^/:]+:\d+(?:[/?#]|$)/.test(s)) return null;
    s = `${localHost ? 'http' : 'https'}://${s}`;
  }
  let u;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!u.hostname) return null;
  if (/%|\s/.test(u.hostname)) return null;
  return u.href;
}

// "0; url=/next" -> "0; url=/p/https/site.com/next"
function rewriteRefreshValue(value, baseUrl) {
  if (!value) return value;
  const m = /^\s*([\d.]+)\s*[;,]\s*(?:url\s*=\s*)?([\s\S]*)$/i.exec(String(value));
  if (!m) return value;
  let rest = m[2].trim();
  if ((rest.startsWith('"') && rest.endsWith('"')) || (rest.startsWith("'") && rest.endsWith("'"))) {
    rest = rest.slice(1, -1).trim();
  }
  if (!rest) return value;
  const rewritten = toProxyHref(rest, baseUrl);
  if (rewritten === rest) return value;
  return `${m[1]}; url=${rewritten}`;
}

// Rewrite URLs inside an HTTP Link header: <https://a/x>; rel=preload, <...>; rel=stylesheet
function rewriteLinkHeader(value, baseUrl) {
  return String(value).replace(/<([^>]*)>/g, (match, url) => `<${toProxyHref(url, baseUrl)}>`);
}

// Deterministic cookie name prefix for one site origin. Browser cookies on the shared proxy
// origin are namespaced with it so sites cannot read or receive each other's cookies.
function cookieNamespace(origin) {
  const hash = crypto.createHash('sha256').update(String(origin)).digest('hex').slice(0, 12);
  return `__crowc_${hash}_`;
}

const COOKIE_NAMESPACE_RE = /^__crowc_[0-9a-f]{12}_(.+)$/;

module.exports = {
  IGNORED_SCHEME,
  cookieNamespace,
  COOKIE_NAMESPACE_RE,
  isProxyPath,
  parseProxyPath,
  parseProxyUrl,
  proxyPathForUrl,
  toProxyHref,
  originalFromProxyHref,
  normalizeEntryUrl,
  rewriteRefreshValue,
  rewriteLinkHeader,
};
