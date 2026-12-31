'use strict';

const crypto = require('node:crypto');
const { PREFIX, SESSION_COOKIE, SESSION_TTL_MS, MAX_SESSIONS } = require('./config');
const { cookieNamespace } = require('./urls');

function defaultCookiePath(pathname) {
  if (!pathname || pathname[0] !== '/') return '/';
  const idx = pathname.lastIndexOf('/');
  if (idx <= 0) return '/';
  return pathname.slice(0, idx);
}

// Parse one upstream Set-Cookie line. Returns null for invalid or foreign cookies.
function parseSetCookie(line, requestUrl) {
  if (!line) return null;
  const parts = String(line).split(';');
  const nv = parts.shift();
  const eq = nv.indexOf('=');
  if (eq <= 0) return null;
  const name = nv.slice(0, eq).trim();
  const value = nv.slice(eq + 1).trim();
  if (!name) return null;

  const reqHost = requestUrl.hostname.toLowerCase();
  let domain = null;
  let hostOnly = true;
  let path = null;
  let expiresAt = null;
  let maxAge = null;
  let secure = false;
  let httpOnly = false;
  let sameSite = null;

  for (const part of parts) {
    const idx = part.indexOf('=');
    const key = (idx === -1 ? part : part.slice(0, idx)).trim().toLowerCase();
    const val = idx === -1 ? '' : part.slice(idx + 1).trim();
    switch (key) {
      case 'domain': {
        const d = val.replace(/^\./, '').toLowerCase();
        if (d) {
          domain = d;
          hostOnly = false;
        }
        break;
      }
      case 'path':
        if (val.startsWith('/')) path = val;
        break;
      case 'expires': {
        const t = Date.parse(val);
        if (!Number.isNaN(t)) expiresAt = t;
        break;
      }
      case 'max-age': {
        const n = parseInt(val, 10);
        if (!Number.isNaN(n)) maxAge = n;
        break;
      }
      case 'secure':
        secure = true;
        break;
      case 'httponly':
        httpOnly = true;
        break;
      case 'samesite':
        sameSite = val.toLowerCase();
        break;
      default:
        break;
    }
  }

  if (domain) {
    if (reqHost !== domain && !reqHost.endsWith(`.${domain}`)) return null;
  }
  // The jar is host-only: a parent-domain cookie stays on the exact host that received it,
  // so a site cannot plant cookies for other sites under the same public suffix.
  domain = reqHost;
  hostOnly = true;
  if (!path) path = defaultCookiePath(requestUrl.pathname || '/');

  let expiry = null;
  if (maxAge !== null) expiry = Date.now() + maxAge * 1000;
  else if (expiresAt !== null) expiry = expiresAt;

  return { name, value, domain, hostOnly, path, expiresAt: expiry, secure, httpOnly, sameSite };
}

class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  store(line, requestUrl) {
    const cookie = parseSetCookie(line, requestUrl);
    if (!cookie) return null;
    const key = `${cookie.name}\u0000${cookie.domain}\u0000${cookie.path}`;
    if (cookie.expiresAt !== null && cookie.expiresAt <= Date.now()) this.cookies.delete(key);
    else this.cookies.set(key, cookie);
    return cookie;
  }

  get(url) {
    const host = (url.hostname || '').toLowerCase();
    const path = url.pathname || '/';
    const isSecure = url.protocol === 'https:' || url.protocol === 'wss:';
    const now = Date.now();
    const matched = [];
    for (const [key, cookie] of this.cookies) {
      if (cookie.expiresAt !== null && cookie.expiresAt <= now) {
        this.cookies.delete(key);
        continue;
      }
      if (cookie.secure && !isSecure) continue;
      const domainOk = cookie.hostOnly ? host === cookie.domain : host === cookie.domain || host.endsWith(`.${cookie.domain}`);
      if (!domainOk) continue;
      const p = cookie.path;
      const pathOk = p === '/' || path === p || path.startsWith(p.endsWith('/') ? p : `${p}/`);
      if (!pathOk) continue;
      matched.push(cookie);
    }
    matched.sort((a, b) => b.path.length - a.path.length);
    return matched;
  }

  header(url) {
    return this.get(url).map((c) => `${c.name}=${c.value}`).join('; ');
  }
}

function parseCookieHeader(header) {
  const map = new Map();
  if (!header) return map;
  for (const part of String(header).split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name && !map.has(name)) map.set(name, value);
  }
  return map;
}

class SessionStore {
  constructor() {
    this.sessions = new Map();
    this.lastCleanup = 0;
  }

  get(sid) {
    const now = Date.now();
    if (now - this.lastCleanup > 60000) this.cleanup(now);
    if (sid) {
      const existing = this.sessions.get(sid);
      if (existing) {
        existing.lastSeen = now;
        return { sid, session: existing, isNew: false };
      }
    }
    const newSid = crypto.randomBytes(18).toString('base64url');
    const session = { jar: new CookieJar(), lastSeen: now };
    this.sessions.set(newSid, session);
    return { sid: newSid, session, isNew: true };
  }

  cleanup(now) {
    this.lastCleanup = now;
    for (const [sid, session] of this.sessions) {
      if (now - session.lastSeen > SESSION_TTL_MS) this.sessions.delete(sid);
    }
    while (this.sessions.size > MAX_SESSIONS) {
      const oldest = this.sessions.keys().next().value;
      this.sessions.delete(oldest);
    }
  }
}

function getSessionId(req) {
  return parseCookieHeader(req.headers.cookie).get(SESSION_COOKIE) || null;
}

// Canonical origin string used to namespace a target URL. WebSocket targets use the
// http(s) origin of the page that opened them, so wss:// maps to https://.
function cookieOriginKey(url) {
  const proto = url.protocol === 'https:' || url.protocol === 'wss:' ? 'https' : 'http';
  const host = url.host || `${url.hostname}${url.port ? ':' + url.port : ''}`;
  return `${proto}://${host}`;
}

// Server-side jar first, then browser cookies (JS-set cookies, mirrored copies) override by name.
// Only browser cookies namespaced for this exact site are accepted; other sites' mirrored
// cookies, stale cookies, and Crow's own session cookie are never forwarded upstream.
function mergeCookieHeader(jar, url, browserCookieHeader) {
  const merged = new Map();
  for (const cookie of jar.get(url)) merged.set(cookie.name, cookie.value);
  const browser = parseCookieHeader(browserCookieHeader);
  const prefix = cookieNamespace(cookieOriginKey(url));
  for (const [name, value] of browser) {
    if (name === SESSION_COOKIE) continue;
    if (!name.startsWith(prefix)) continue;
    merged.set(name.slice(prefix.length), value);
  }
  return Array.from(merged, ([name, value]) => `${name}=${value}`).join('; ');
}

function cookieAttributeParts(parts) {
  const keep = [];
  let hasSameSite = false;
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i].trim();
    if (!part) continue;
    const idx = part.indexOf('=');
    const key = (idx === -1 ? part : part.slice(0, idx)).trim().toLowerCase();
    if (key === 'domain' || key === 'secure' || key === 'partitioned' || key === 'path') continue;
    if (key === 'samesite') {
      hasSameSite = true;
      keep.push('SameSite=Lax');
    } else if (key === 'max-age' || key === 'expires' || key === 'httponly' || key === 'priority') {
      keep.push(part);
    }
  }
  if (!hasSameSite) keep.push('SameSite=Lax');
  return keep;
}

// Scope an upstream cookie to the proxy path of its site and namespace its name, so browser
// cookies stay isolated per site. The runtime exposes original names through document.cookie.
function rewriteSetCookieForBrowser(line, requestUrl, proxyScope, jarCookie, cookiePrefix) {
  const parts = String(line).split(';');
  const nv = parts[0].trim();
  if (nv.indexOf('=') <= 0) return null;
  const cookie = jarCookie || parseSetCookie(line, requestUrl);
  if (!cookie) return null;
  const base = `/p/${proxyScope.scheme}/${proxyScope.host}`;
  const cookiePath = base + (cookie.path.startsWith('/') ? cookie.path : `/${cookie.path}`);
  const scopedName = `${cookiePrefix || ''}${cookie.name}=${cookie.value}`;
  return [scopedName, `Path=${cookiePath}`, ...cookieAttributeParts(parts)].join('; ');
}

// A second copy on the whole /p/ path, so requests to /p/ws/... (WebSocket handshakes)
// carry the cookie too. The server filters mirrored cookies by site namespace.
function mirrorSetCookieForBrowser(line, requestUrl, jarCookie, cookiePrefix) {
  const parts = String(line).split(';');
  const nv = parts[0].trim();
  if (nv.indexOf('=') <= 0) return null;
  const cookie = jarCookie || parseSetCookie(line, requestUrl);
  if (!cookie) return null;
  const scopedName = `${cookiePrefix || ''}${cookie.name}=${cookie.value}`;
  return [scopedName, `Path=${PREFIX}`, ...cookieAttributeParts(parts)].join('; ');
}

module.exports = {
  CookieJar,
  SessionStore,
  parseSetCookie,
  parseCookieHeader,
  getSessionId,
  mergeCookieHeader,
  rewriteSetCookieForBrowser,
  mirrorSetCookieForBrowser,
};
