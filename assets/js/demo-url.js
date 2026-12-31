/* URL helpers for Crow. Works in the browser and in Node. */
(function (global) {
  'use strict';

  var PREFIX = '/p/';
  var SEARCH_ENGINES = {
    bing: 'https://www.bing.com/search?q=',
    google: 'https://www.google.com/search?q=',
    ddg: 'https://duckduckgo.com/?q='
  };
  var LOCAL_HOST_RE = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i;
  var DOMAIN_RE = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}(?::\d+)?(?:[/?#].*)?$/;
  var IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:[/?#].*)?$/;
  var SCHEME_LIKE_RE = /^[a-z][a-z0-9+.-]*:/i;
  var EXPLICIT_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i;
  var BLOCKED_SCHEME_RE = /^(?:javascript|data|blob|about|file|ftp|ws|wss|chrome|view-source|mailto|tel|sms|magnet):/i;

  function looksLikeUrl(s) {
    return /^(?:https?:)?\/\//i.test(s) || LOCAL_HOST_RE.test(s) || DOMAIN_RE.test(s) || IPV4_RE.test(s);
  }

  // "example.com" -> "https://example.com/", "localhost:3000" -> "http://localhost:3000/".
  // Returns null for invalid or non-http(s) input.
  function normalizeInput(raw) {
    if (typeof raw !== 'string') return null;
    var s = raw.trim();
    if (!s) return null;
    if (s.indexOf('//') === 0) {
      s = 'https:' + s;
    } else if (!EXPLICIT_SCHEME_RE.test(s)) {
      if (SCHEME_LIKE_RE.test(s) && !/^[^/:]+:\d+(?:[/?#]|$)/.test(s)) return null;
      s = (LOCAL_HOST_RE.test(s) ? 'http://' : 'https://') + s;
    }
    var u;
    try {
      u = new URL(s);
    } catch (e) {
      return null;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname) return null;
    // Chrome turns stray spaces into host characters like "not%20a%20url".
    if (/%|\s/.test(u.hostname)) return null;
    return u.href;
  }

  function searchUrlFor(query, engine) {
    var q = String(query == null ? '' : query).trim();
    if (!q) return null;
    var base = SEARCH_ENGINES[engine] || SEARCH_ENGINES.bing;
    return base + encodeURIComponent(q);
  }

  // Links become proxy targets. Other text becomes a search on the chosen engine.
  // Returns { url, kind: 'url' | 'search' }, or null when the input looks like a bad URL.
  function resolveInput(raw, engine) {
    if (typeof raw !== 'string') return null;
    var s = raw.trim();
    if (!s) return null;
    if (looksLikeUrl(s)) {
      var direct = normalizeInput(s);
      return direct ? { url: direct, kind: 'url' } : null;
    }
    if (BLOCKED_SCHEME_RE.test(s)) return null;
    var search = searchUrlFor(s, engine);
    return search ? { url: search, kind: 'search' } : null;
  }

  // "https://example.com/a?b=1#c" -> "/p/https/example.com/a?b=1#c"
  function toProxyPath(targetUrl) {
    var u;
    try {
      u = new URL(targetUrl);
    } catch (e) {
      return null;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return PREFIX + u.protocol.slice(0, -1) + '/' + u.host + u.pathname + u.search + u.hash;
  }

  function buildProxyUrl(origin, targetUrl) {
    var path = toProxyPath(targetUrl);
    if (!path) return null;
    return String(origin).replace(/\/+$/, '') + path;
  }

  // "/p/https/example.com/a?b=1#c" or a full proxy URL -> "https://example.com/a?b=1#c"
  function fromProxyUrl(href) {
    var u;
    try {
      u = new URL(String(href));
    } catch (e) {
      return null;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    var path = u.pathname;
    if (path.indexOf(PREFIX) !== 0) return null;
    var rest = path.slice(PREFIX.length);
    var slash = rest.indexOf('/');
    if (slash === -1) return null;
    var scheme = rest.slice(0, slash);
    if (scheme !== 'http' && scheme !== 'https') return null;
    var hostAndPath = rest.slice(slash + 1);
    if (!hostAndPath) return null;
    return scheme + '://' + hostAndPath + u.search + u.hash;
  }

  var api = {
    normalizeInput: normalizeInput,
    resolveInput: resolveInput,
    searchUrlFor: searchUrlFor,
    toProxyPath: toProxyPath,
    buildProxyUrl: buildProxyUrl,
    fromProxyUrl: fromProxyUrl
  };

  global.CrowDemoUrl = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
