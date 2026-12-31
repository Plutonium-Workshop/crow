/* URL helpers for the Crow proxy tester. Works in the browser and in Node. */
(function (global) {
  'use strict';

  var PREFIX = '/p/';
  var STRATOS_PREFIX = '/stratos/';

  // "example.com" -> "https://example.com/". Returns null for invalid or non-http(s) input.
  function normalizeInput(raw) {
    if (typeof raw !== 'string') return null;
    var s = raw.trim();
    if (!s) return null;
    if (s.indexOf('//') === 0) {
      s = 'https:' + s;
    } else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^/:]+:\d+(?:[/?#]|$)/.test(s)) return null;
      s = 'https://' + s;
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

  // Stratos (friend's proxy) addresses look like /stratos/<encoded full URL>.
  // The hash stays outside the encoded URL, as Stratos expects.
  function toStratosPath(targetUrl) {
    var u;
    try {
      u = new URL(targetUrl);
    } catch (e) {
      return null;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    var hash = u.hash;
    u.hash = '';
    return STRATOS_PREFIX + encodeURIComponent(u.href) + hash;
  }

  function buildStratosUrl(origin, targetUrl) {
    var path = toStratosPath(targetUrl);
    if (!path) return null;
    return String(origin).replace(/\/+$/, '') + path;
  }

  var api = {
    normalizeInput: normalizeInput,
    toProxyPath: toProxyPath,
    buildProxyUrl: buildProxyUrl,
    toStratosPath: toStratosPath,
    buildStratosUrl: buildStratosUrl
  };

  global.CrowDemoUrl = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : this);
