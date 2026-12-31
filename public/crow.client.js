/* Crow client runtime. Injected as the first script of every proxied HTML page. */
(function () {
  'use strict';
  var cfg = window.__CROW__;
  if (!cfg || window.__crowInstalled) return;
  window.__crowInstalled = true;

  var PREFIX = cfg.prefix || '/p/';
  var RUNTIME_PREFIX = cfg.runtimePrefix || '/__crow/';
  var PROXY_ORIGIN = location.origin;
  var NativeURL = window.URL;
  var nativeFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;
  var SPECIAL = /^(?:data|blob|javascript|about|mailto|tel|sms|magnet|filesystem|file):/i;
  var PROXY_SCHEMES = { http: 1, https: 1, ws: 1, wss: 1 };
  var URL_ATTRS = { src: 1, href: 1, action: 1, formaction: 1, poster: 1, background: 1, cite: 1, longdesc: 1, manifest: 1, 'xlink:href': 1, lowsrc: 1, dynsrc: 1, codebase: 1 };

  function parseAbs(input, base) {
    try {
      return base !== undefined ? new NativeURL(input, base) : new NativeURL(input);
    } catch (e) {
      return null;
    }
  }

  function encodeTarget(u) {
    return PREFIX + u.protocol.slice(0, -1) + '/' + u.host + u.pathname + u.search + u.hash;
  }

  // /p/https/example.com/a -> https://example.com/a
  function unproxyHref(href) {
    var u = parseAbs(String(href), location.href);
    if (!u) return String(href);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return u.href;
    if (u.origin !== PROXY_ORIGIN || u.pathname.indexOf(PREFIX) !== 0) return u.href;
    var rest = u.pathname.slice(PREFIX.length);
    var slash = rest.indexOf('/');
    var scheme = slash === -1 ? rest : rest.slice(0, slash);
    if (!PROXY_SCHEMES[scheme]) return u.href;
    var hostAndPath = slash === -1 ? '' : rest.slice(slash + 1);
    if (!hostAndPath) return u.href;
    return scheme + '://' + hostAndPath + u.search + u.hash;
  }

  // /p/https/example.com/a -> https://example.com/a (null when the URL is not a proxy path)
  function decodeProxyHref(href) {
    var u = parseAbs(String(href), location.href);
    if (!u) return null;
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.origin !== PROXY_ORIGIN || u.pathname.indexOf(PREFIX) !== 0) return null;
    var rest = u.pathname.slice(PREFIX.length);
    var slash = rest.indexOf('/');
    var scheme = slash === -1 ? rest : rest.slice(0, slash);
    if (!PROXY_SCHEMES[scheme]) return null;
    var hostAndPath = slash === -1 ? '' : rest.slice(slash + 1);
    if (!hostAndPath) return null;
    return scheme + '://' + hostAndPath + u.search + u.hash;
  }

  function toSiteUrl(href) {
    if (href == null) return href;
    var s = String(href);
    var decoded = decodeProxyHref(s);
    if (decoded) return decoded;
    var u = parseAbs(s, location.href);
    if (u && (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === PROXY_ORIGIN) {
      var mapped = parseAbs(u.pathname + u.search + u.hash, cfg.origin);
      if (mapped) return mapped.href;
    }
    return s;
  }

  // Map any proxy-origin URL back to the site URL it represents.
  function proxyOriginToSite(href) {
    var u = parseAbs(String(href), location.href);
    if (!u) return String(href);
    // blob:, data: and other non-network schemes carry the proxy origin inside them; leave them alone.
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return u.href;
    if (u.origin !== PROXY_ORIGIN) return u.href;
    if (u.pathname.indexOf(PREFIX) === 0) return unproxyHref(u.href);
    var mapped = parseAbs(u.pathname + u.search + u.hash, cfg.origin);
    return mapped ? mapped.href : u.href;
  }

  var baseGetter = null;
  var baseProto = null;
  try {
    var nodeDesc = typeof Node !== 'undefined' ? Object.getOwnPropertyDescriptor(Node.prototype, 'baseURI') : null;
    baseProto = nodeDesc ? Node.prototype : Document.prototype;
    var baseDesc = Object.getOwnPropertyDescriptor(baseProto, 'baseURI');
    baseGetter = baseDesc && baseDesc.get ? baseDesc.get : null;
  } catch (e) {
    baseGetter = null;
    baseProto = null;
  }

  function rawBaseURI() {
    try {
      return baseGetter ? baseGetter.call(document) : document.baseURI || location.href;
    } catch (e) {
      return location.href;
    }
  }

  function originalBase() {
    var h = proxyOriginToSite(rawBaseURI());
    if (h.indexOf(PROXY_ORIGIN + '/') === 0) return cfg.target || h;
    return h;
  }

  // Resolve any URL against the original page URL, then return its proxy URL.
  function toProxied(input, base) {
    if (input == null) return input;
    var raw = String(input);
    var s = raw.replace(/^[\s\uFEFF\xA0]+|[\s\uFEFF\xA0]+$/g, '');
    if (!s || s.charAt(0) === '#' || SPECIAL.test(s)) return raw;
    if (s.indexOf(PREFIX) === 0) return s;
    var b = base !== undefined ? proxyOriginToSite(base) : originalBase();
    var u = parseAbs(s, b);
    if (!u) return raw;
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      if (u.origin === PROXY_ORIGIN) {
        if (u.pathname.indexOf(PREFIX) === 0) return s;
        var mapped = parseAbs(u.pathname + u.search + u.hash, cfg.origin);
        return mapped ? encodeTarget(mapped) : raw;
      }
      return encodeTarget(u);
    }
    return raw;
  }

  function wsToProxied(input) {
    var raw = String(input);
    var u = parseAbs(raw, originalBase());
    if (!u) return raw;
    if (u.protocol === 'http:') u.protocol = 'ws:';
    else if (u.protocol === 'https:') u.protocol = 'wss:';
    if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return raw;
    if (u.host === location.host && u.pathname.indexOf(PREFIX) === 0) return raw;
    var wsProto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    return wsProto + location.host + encodeTarget(u);
  }

  // ---------------------------------------------------------------- URL API

  // Sites build URLs from location.origin/location.href. Present them with the original
  // site URL so new URL('/api', location.origin) and new URL(location.href) behave normally.
  function CrowURL(input, base) {
    if (!(this instanceof CrowURL)) {
      throw new TypeError("Failed to construct 'URL': Please use the 'new' operator.");
    }
    var inp = String(input);
    if (base !== undefined) {
      return new NativeURL(inp, proxyOriginToSite(String(base)));
    }
    var u = parseAbs(inp, location.href);
    if (u && (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === PROXY_ORIGIN) {
      return new NativeURL(proxyOriginToSite(inp));
    }
    return new NativeURL(inp);
  }
  CrowURL.prototype = NativeURL.prototype;
  try { Object.setPrototypeOf(CrowURL, NativeURL); } catch (e) {}
  ['createObjectURL', 'revokeObjectURL', 'canParse'].forEach(function (key) {
    if (typeof NativeURL[key] === 'function') {
      CrowURL[key] = function () { return NativeURL[key].apply(NativeURL, arguments); };
    }
  });
  if (typeof NativeURL.parse === 'function') {
    CrowURL.parse = function () { return NativeURL.parse.apply(NativeURL, arguments); };
  }
  try { window.URL = CrowURL; } catch (e) {}

  // ------------------------------------------------------------------ location

  // Pages should see their real address, not the /p/ proxy path. Static scripts have
  // `location` rewritten to window.__crow$location; document.location and the document
  // URL getters are patched here for everything else.
  var nativeLocation = window.location;

  function siteHref() {
    return decodeProxyHref(nativeLocation.href) || cfg.target || nativeLocation.href;
  }

  function siteUrlObject() {
    return parseAbs(siteHref()) || parseAbs(cfg.target) || parseAbs('https://example.invalid/');
  }

  function navigateTo(raw, replace) {
    var target;
    try {
      target = new NativeURL(String(raw), siteHref());
    } catch (e) {
      return;
    }
    if (target.protocol === 'http:' || target.protocol === 'https:') {
      var proxied = toProxied(target.href);
      try {
        if (replace) nativeLocation.replace(proxied);
        else nativeLocation.assign(proxied);
        return;
      } catch (e) {}
    }
    try {
      if (replace) nativeLocation.replace(String(raw));
      else nativeLocation.assign(String(raw));
    } catch (e) {}
  }

  var fakeLocation = {};
  ['href', 'origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'].forEach(function (prop) {
    var desc = {
      configurable: true,
      enumerable: true,
      get: function () {
        var u = siteUrlObject();
        return prop === 'href' ? u.href : u[prop];
      }
    };
    if (prop === 'href') {
      desc.set = function (value) { navigateTo(value, false); };
    } else if (prop === 'pathname' || prop === 'search' || prop === 'hash') {
      desc.set = function (value) {
        try {
          var u = new NativeURL(siteHref());
          u[prop] = String(value);
          navigateTo(u.href, false);
        } catch (e) {}
      };
    }
    try { Object.defineProperty(fakeLocation, prop, desc); } catch (e) {}
  });
  fakeLocation.ancestorOrigins = [];
  fakeLocation.assign = function (value) { navigateTo(value, false); };
  fakeLocation.replace = function (value) { navigateTo(value, true); };
  fakeLocation.reload = function () {
    try { nativeLocation.reload(); } catch (e) {}
  };
  fakeLocation.toString = function () { return siteHref(); };
  fakeLocation.valueOf = function () { return siteHref(); };
  window.__crow$location = fakeLocation;
  try {
    var docLocationDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'location');
    if (docLocationDesc && docLocationDesc.configurable) {
      Object.defineProperty(Document.prototype, 'location', {
        configurable: true,
        enumerable: docLocationDesc.enumerable,
        get: function () { return fakeLocation; },
        set: function (value) { navigateTo(value, false); }
      });
    }
  } catch (e) {}

  // ------------------------------------------------------------- per-site storage

  function isolateStorage(name) {
    var real = null;
    try { real = window[name]; } catch (e) { return; }
    if (!real) return;
    var prefix = '__crow:' + (cfg.origin || 'site') + ':';
    function keys() {
      var list = [];
      try {
        for (var i = 0; i < real.length; i++) {
          var k = real.key(i);
          if (typeof k === 'string' && k.indexOf(prefix) === 0) list.push(k.slice(prefix.length));
        }
      } catch (e) {}
      return list;
    }
    var shim = new Proxy({}, {
      get: function (t, prop) {
        if (typeof prop === 'symbol') return undefined;
        if (prop === 'length') return keys().length;
        if (prop === 'getItem') return function (k) { return real.getItem(prefix + String(k)); };
        if (prop === 'setItem') return function (k, v) { real.setItem(prefix + String(k), String(v)); };
        if (prop === 'removeItem') return function (k) { real.removeItem(prefix + String(k)); };
        if (prop === 'clear') return function () { keys().forEach(function (k) { real.removeItem(prefix + k); }); };
        if (prop === 'key') return function (i) { var list = keys(); return i >= 0 && i < list.length ? list[i] : null; };
        if (prop === 'constructor') return Storage;
        var val = real.getItem(prefix + prop);
        return val === null ? undefined : val;
      },
      set: function (t, prop, value) {
        if (typeof prop === 'symbol') return true;
        real.setItem(prefix + String(prop), String(value));
        return true;
      },
      has: function (t, prop) { return typeof prop === 'string' && real.getItem(prefix + prop) !== null; },
      deleteProperty: function (t, prop) { if (typeof prop === 'string') real.removeItem(prefix + prop); return true; },
      ownKeys: function () { return keys(); },
      getOwnPropertyDescriptor: function (t, prop) {
        if (typeof prop !== 'string') return undefined;
        var val = real.getItem(prefix + prop);
        if (val === null) return undefined;
        return { value: val, writable: true, enumerable: true, configurable: true };
      }
    });
    try {
      Object.defineProperty(window, name, { configurable: true, enumerable: true, get: function () { return shim; } });
    } catch (e) {}
  }
  isolateStorage('localStorage');
  isolateStorage('sessionStorage');

  // ------------------------------------------------------------ document.cookie

  // Browser cookies are namespaced and path-scoped per site on the shared proxy origin.
  // document.cookie shows original names and only this site's cookies.
  var COOKIE_PREFIX = cfg.cookie || '';
  var cookieDescriptor = null;
  try { cookieDescriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie'); } catch (e) { cookieDescriptor = null; }
  if (COOKIE_PREFIX && cookieDescriptor && cookieDescriptor.get && cookieDescriptor.set) {
    var cookieScopePath = null;
    try {
      var cookieTarget = new NativeURL(cfg.target);
      cookieScopePath = PREFIX + cookieTarget.protocol.slice(0, -1) + '/' + cookieTarget.host;
    } catch (e) { cookieScopePath = null; }

    var cookieDefaultPath = function () {
      if (!cookieScopePath) return '/';
      var raw = '';
      try { raw = baseGetter ? baseGetter.call(document) : (document.baseURI || location.href); } catch (e) { raw = ''; }
      var p = '';
      try { p = new NativeURL(raw).pathname; } catch (e) { p = ''; }
      if (p.indexOf(cookieScopePath + '/') !== 0) return cookieScopePath + '/';
      var idx = p.lastIndexOf('/');
      if (idx <= cookieScopePath.length) return cookieScopePath + '/';
      return p.slice(0, idx);
    };

    Object.defineProperty(Document.prototype, 'cookie', {
      configurable: true,
      enumerable: cookieDescriptor.enumerable,
      get: function () {
        var raw = '';
        try { raw = String(cookieDescriptor.get.call(document) || ''); } catch (e) { raw = ''; }
        var parts = raw.split(';');
        var visible = [];
        var seen = {};
        for (var i = 0; i < parts.length; i++) {
          var part = parts[i].trim();
          if (!part) continue;
          var eq = part.indexOf('=');
          if (eq === -1) continue;
          var name = part.slice(0, eq).trim();
          if (name.indexOf(COOKIE_PREFIX) === 0) {
            var original = name.slice(COOKIE_PREFIX.length);
            // The scoped copy and the /p/ mirror copy have the same name; show it once.
            if (Object.prototype.hasOwnProperty.call(seen, original)) continue;
            seen[original] = true;
            visible.push(original + '=' + part.slice(eq + 1));
          }
        }
        return visible.join('; ');
      },
      set: function (value) {
        try {
          var parts = String(value).split(';');
          var pair = parts.shift();
          var eq = pair.indexOf('=');
          if (eq <= 0) return;
          var name = pair.slice(0, eq).trim();
          if (!name) return;
          var cookieValue = pair.slice(eq + 1).trim();
          var attrs = [];
          var expiryAttrs = [];
          var hasPath = false;
          for (var i = 0; i < parts.length; i++) {
            var part = parts[i].trim();
            if (!part) continue;
            var idx = part.indexOf('=');
            var key = (idx === -1 ? part : part.slice(0, idx)).trim().toLowerCase();
            var val = idx === -1 ? '' : part.slice(idx + 1).trim();
            if (key === 'domain' || key === 'secure' || key === 'httponly' || key === 'partitioned' || key === 'samesite' || key === 'priority') continue;
            if (key === 'path') {
              hasPath = true;
              var p = val && val.charAt(0) === '/' ? val : '/';
              attrs.push('Path=' + (cookieScopePath ? cookieScopePath + (p === '/' ? '/' : p) : p));
              continue;
            }
            if (key === 'max-age' || key === 'expires') {
              attrs.push(part);
              expiryAttrs.push(part);
            }
          }
          if (!hasPath) attrs.push('Path=' + cookieDefaultPath());
          cookieDescriptor.set.call(document, COOKIE_PREFIX + name + '=' + cookieValue + '; ' + attrs.join('; '));
          // Mirror on the whole /p/ path so WebSocket handshakes (/p/ws/...) carry the cookie.
          cookieDescriptor.set.call(document, COOKIE_PREFIX + name + '=' + cookieValue + '; Path=' + PREFIX + (expiryAttrs.length ? '; ' + expiryAttrs.join('; ') : ''));
          // Send the cookie to the Crow server jar too, so WebSocket handshakes get it.
          if (nativeFetch) {
            try {
              nativeFetch(PROXY_ORIGIN + RUNTIME_PREFIX + 'cookie', {
                method: 'POST',
                credentials: 'same-origin',
                keepalive: true,
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ url: cfg.target, cookie: String(value) })
              }).catch(function () {});
            } catch (e) {}
          }
        } catch (e) {}
      }
    });
  }

  // ------------------------------------------------------------------- fetch

  if (nativeFetch) {
    var isRequestLike = function (input) {
      return typeof input === 'object' && input !== null && typeof input.url === 'string' && typeof input.method === 'string';
    };
    var isStreamBody = function (body) {
      return typeof ReadableStream !== 'undefined' && body !== null && typeof body === 'object' && typeof body.getReader === 'function';
    };
    var normalizeFetchInit = function (base, init) {
      var opts = {};
      var key;
      if (base) for (key in base) if (Object.prototype.hasOwnProperty.call(base, key)) opts[key] = base[key];
      if (init) for (key in init) if (Object.prototype.hasOwnProperty.call(init, key)) opts[key] = init[key];
      // Chrome only allows streamed request bodies over HTTP/2, so stream bodies are buffered.
      opts.mode = opts.cache === 'only-if-cached' ? 'same-origin' : 'cors';
      if (opts.credentials !== 'omit') opts.credentials = 'same-origin';
      if ('integrity' in opts) opts.integrity = '';
      if (opts.redirect === 'error') opts.redirect = 'follow';
      return opts;
    };
    var resolveFetchArgs = function (input, init) {
      if (isRequestLike(input)) {
        var base = {
          method: input.method,
          headers: input.headers,
          credentials: input.credentials === 'omit' ? 'omit' : 'same-origin',
          cache: input.cache,
          redirect: 'follow',
          referrerPolicy: input.referrerPolicy
        };
        var opts = normalizeFetchInit(base, init);
        var bodyPromise;
        if (opts.body === undefined && input.body !== null && input.body !== undefined) {
          bodyPromise = input.arrayBuffer().then(function (buffer) { opts.body = buffer; return opts; });
        } else if (isStreamBody(opts.body)) {
          bodyPromise = new Response(opts.body).arrayBuffer().then(function (buffer) { opts.body = buffer; return opts; });
        } else {
          bodyPromise = Promise.resolve(opts);
        }
        return bodyPromise.then(function (finalOpts) {
          if (finalOpts.signal === undefined && input.signal) finalOpts.signal = input.signal;
          if (init && init.keepalive !== undefined) finalOpts.keepalive = init.keepalive;
          else if (input.keepalive) finalOpts.keepalive = true;
          return { url: toProxied(input.url), opts: finalOpts };
        });
      }
      var url = (typeof input === 'string' || input instanceof NativeURL) ? toProxied(String(input)) : input;
      var o = normalizeFetchInit(null, init);
      if (isStreamBody(o.body)) {
        return new Response(o.body).arrayBuffer().then(function (buffer) {
          o.body = buffer;
          return { url: url, opts: o };
        });
      }
      return Promise.resolve({ url: url, opts: o });
    };
    window.fetch = function (input, init) {
      try {
        return resolveFetchArgs(input, init).then(function (args) {
          return nativeFetch.call(window, args.url, args.opts);
        }, function () {
          // Body was already used or invalid: let native fetch raise its usual error.
          return nativeFetch.call(window, input, init);
        });
      } catch (e) {
        return nativeFetch.apply(window, arguments);
      }
    };
  }

  // Response.url should show the site URL, not the proxy path.
  try {
    var responseUrlDesc = Object.getOwnPropertyDescriptor(Response.prototype, 'url');
    if (responseUrlDesc && responseUrlDesc.get && responseUrlDesc.configurable) {
      Object.defineProperty(Response.prototype, 'url', {
        configurable: true,
        enumerable: responseUrlDesc.enumerable,
        get: function () {
          var raw = responseUrlDesc.get.call(this);
          return decodeProxyHref(raw) || raw;
        }
      });
    }
  } catch (e) {}

  // --------------------------------------------------------------------- XHR

  if (window.XMLHttpRequest) {
    var nativeXhrOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
      var args = Array.prototype.slice.call(arguments);
      try {
        if (typeof args[1] === 'string' || args[1] instanceof NativeURL) args[1] = toProxied(String(args[1]));
      } catch (e) {}
      return nativeXhrOpen.apply(this, args);
    };
  }

  // ----------------------------------------------- WebSocket, EventSource, workers

  function wrapConstructor(name, transform) {
    var Native = window[name];
    if (!Native) return;
    function Wrapped() {
      var args = Array.prototype.slice.call(arguments);
      if (args.length > 0) {
        try { args[0] = transform(args[0]); } catch (e) {}
      }
      return new (Function.prototype.bind.apply(Native, [null].concat(args)))();
    }
    Wrapped.prototype = Native.prototype;
    try { Object.setPrototypeOf(Wrapped, Native); } catch (e) {}
    try { Object.defineProperty(Wrapped, 'name', { value: name }); } catch (e) {}
    window[name] = Wrapped;
  }

  function workerURL(input) {
    var p = toProxied(String(input));
    if (p.indexOf(PREFIX) !== 0 && p.indexOf(PROXY_ORIGIN + PREFIX) !== 0) return p;
    var hashAt = p.indexOf('#');
    var hash = '';
    if (hashAt !== -1) {
      hash = p.slice(hashAt);
      p = p.slice(0, hashAt);
    }
    return p + (p.indexOf('?') === -1 ? '?' : '&') + '__crow=w' + hash;
  }

  wrapConstructor('WebSocket', wsToProxied);
  wrapConstructor('EventSource', function (u) { return toProxied(String(u)); });
  wrapConstructor('Worker', workerURL);
  wrapConstructor('SharedWorker', workerURL);

  if (navigator.sendBeacon) {
    var nativeBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function (url, data) {
      try { url = toProxied(String(url)); } catch (e) {}
      return arguments.length > 1 ? nativeBeacon(url, data) : nativeBeacon(url);
    };
  }

  // ----------------------------------------------------------- history & popups

  // Rewrite URLs passed to pushState/replaceState so SPA navigations keep the proxy
  // prefix. Patch the prototype, not the history instance: sites (YouTube) bind these
  // methods from History.prototype and from a fresh about:blank iframe realm to bypass
  // overrides placed on window.history.
  var patchedHistoryProtos = new WeakSet();
  function patchHistoryProto(proto, ownWindowOnly) {
    try {
      if (!proto || patchedHistoryProtos.has(proto)) return;
      patchedHistoryProtos.add(proto);
      ['pushState', 'replaceState'].forEach(function (name) {
        var native = proto[name];
        if (typeof native !== 'function') return;
        proto[name] = function (state, title, url) {
          try {
            if ((!ownWindowOnly || this === window.history) && arguments.length >= 3 && url !== undefined && url !== null) {
              var args = Array.prototype.slice.call(arguments);
              args[2] = toProxied(String(url));
              return native.apply(this, args);
            }
          } catch (e) {}
          return native.apply(this, arguments);
        };
      });
    } catch (e) {}
  }
  patchHistoryProto(History.prototype, false);

  // Same-origin child realms (hidden helper iframes) have their own History prototypes.
  // Patch them when their window is accessed; calls made with this window's history as
  // the receiver still get a proxied URL.
  function patchChildHistory(win) {
    try {
      if (win && win !== window) patchHistoryProto(win.History && win.History.prototype, true);
    } catch (e) {}
  }

  try {
    var frameCwDesc = typeof HTMLIFrameElement !== 'undefined'
      ? Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow')
      : null;
    if (frameCwDesc && frameCwDesc.get && frameCwDesc.configurable) {
      var nativeContentWindow = frameCwDesc.get;
      Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
        configurable: true,
        enumerable: frameCwDesc.enumerable,
        get: function () {
          var win = nativeContentWindow.call(this);
          try { if (win) patchChildHistory(win); } catch (e) {}
          return win;
        }
      });
    }
  } catch (e) {}

  // Modern SPAs (YouTube, for example) use the Navigation API, which bypasses
  // history.pushState. Rewrite URLs passed to it so same-document navigations keep
  // the proxy prefix.
  try {
    var navProto = window.navigation && Object.getPrototypeOf(window.navigation);
    if (navProto && typeof navProto.navigate === 'function') {
      var nativeNavigate = navProto.navigate;
      navProto.navigate = function (url, options) {
        try {
          if (url !== undefined && url !== null) url = toProxied(String(url));
        } catch (e) {}
        return options !== undefined ? nativeNavigate.call(this, url, options) : nativeNavigate.call(this, url);
      };
    }
    if (navProto && typeof navProto.updateCurrentEntry === 'function') {
      var nativeUpdateEntry = navProto.updateCurrentEntry;
      navProto.updateCurrentEntry = function (options) {
        try {
          if (options && typeof options === 'object' && options.url !== undefined && options.url !== null) {
            options = Object.assign({}, options, { url: toProxied(String(options.url)) });
          }
        } catch (e) {}
        return nativeUpdateEntry.call(this, options);
      };
    }
  } catch (e) {}

  if (window.open) {
    var nativeOpen = window.open;
    window.open = function (url, name, features) {
      var args = Array.prototype.slice.call(arguments);
      try {
        if (args.length > 0 && args[0] !== undefined && args[0] !== null && String(args[0]) !== '') {
          args[0] = toProxied(String(args[0]));
        }
      } catch (e) {}
      return nativeOpen.apply(this, args);
    };
  }

  // ------------------------------------------------------- DOM URL attributes

  function rewriteCssUrls(css) {
    return String(css).replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s][^)]*?))\s*\)/gi, function (m, dq, sq, bare) {
      var v = dq !== undefined ? dq : sq !== undefined ? sq : bare;
      var t = v.trim();
      if (!t || t.charAt(0) === '#' || SPECIAL.test(t)) return m;
      var r = toProxied(t);
      if (r === v) return m;
      return 'url("' + r.replace(/"/g, '%22') + '")';
    });
  }

  function rewriteSrcset(value) {
    var s = String(value);
    var out = '';
    var i = 0;
    var n = s.length;
    while (i < n) {
      while (i < n && /[\s,]/.test(s.charAt(i))) i++;
      if (i >= n) break;
      var start = i;
      while (i < n && !/\s/.test(s.charAt(i))) i++;
      var url = s.slice(start, i);
      var trailing = false;
      if (url.charAt(url.length - 1) === ',') {
        url = url.replace(/,+$/, '');
        trailing = true;
      }
      var desc = '';
      if (!trailing) {
        while (i < n && /\s/.test(s.charAt(i))) i++;
        var dStart = i;
        var depth = 0;
        while (i < n) {
          var c = s.charAt(i);
          if (c === '(') depth++;
          else if (c === ')') depth = Math.max(0, depth - 1);
          else if (c === ',' && depth === 0) break;
          i++;
        }
        desc = s.slice(dStart, i).trim();
        if (i < n && s.charAt(i) === ',') i++;
      }
      if (!url) continue;
      out += toProxied(url) + (desc ? ' ' + desc : '') + ', ';
    }
    return out.replace(/, $/, '');
  }

  function rewriteAttrValue(el, name, value) {
    if (value == null) return value;
    var v = String(value);
    if (!v) return v;
    if (URL_ATTRS[name]) return toProxied(v);
    if (name === 'data' && el && el.localName === 'object') return toProxied(v);
    if (name === 'srcset' || name === 'imagesrcset') return rewriteSrcset(v);
    if (name === 'style') return rewriteCssUrls(v);
    if (name === 'integrity') return null;
    return v;
  }

  try {
    var nativeGetAttribute = Element.prototype.getAttribute;
    Element.prototype.getAttribute = function (name) {
      var value = nativeGetAttribute.call(this, name);
      if (typeof value === 'string' && typeof name === 'string' && this && this.localName) {
        var lname = name.toLowerCase();
        if (URL_ATTRS[lname] || (lname === 'data' && this.localName === 'object')) {
          var decoded = decodeProxyHref(value);
          if (decoded) return decoded;
        }
      }
      return value;
    };
  } catch (e) {}

  try {
    var nativeSetAttribute = Element.prototype.setAttribute;
    Element.prototype.setAttribute = function (name, value) {
      try {
        if (typeof name === 'string' && this && this.localName) {
          var lname = name.toLowerCase();
          var next = rewriteAttrValue(this, lname, value);
          if (next === null) return undefined;
          if (next !== value) value = next;
        }
      } catch (e) {}
      return nativeSetAttribute.call(this, name, value);
    };
  } catch (e) {}

  var PROPS = [
    ['HTMLAnchorElement', 'href', 'url'], ['HTMLAreaElement', 'href', 'url'],
    ['HTMLLinkElement', 'href', 'url'], ['HTMLBaseElement', 'href', 'url'],
    ['HTMLImageElement', 'src', 'url'], ['HTMLImageElement', 'srcset', 'srcset'],
    ['HTMLScriptElement', 'src', 'url'], ['HTMLIFrameElement', 'src', 'url'],
    ['HTMLFrameElement', 'src', 'url'], ['HTMLMediaElement', 'src', 'url'],
    ['HTMLSourceElement', 'src', 'url'], ['HTMLSourceElement', 'srcset', 'srcset'],
    ['HTMLTrackElement', 'src', 'url'], ['HTMLEmbedElement', 'src', 'url'],
    ['HTMLObjectElement', 'data', 'url'], ['HTMLFormElement', 'action', 'url'],
    ['HTMLInputElement', 'src', 'url'], ['HTMLInputElement', 'formAction', 'url'],
    ['HTMLButtonElement', 'formAction', 'url'], ['HTMLVideoElement', 'poster', 'url'],
    ['HTMLLinkElement', 'imageSrcset', 'srcset']
  ];
  PROPS.forEach(function (entry) {
    var ctor = window[entry[0]];
    if (!ctor) return;
    var proto = ctor.prototype;
    var desc;
    try { desc = Object.getOwnPropertyDescriptor(proto, entry[1]); } catch (e) { desc = null; }
    if (!desc || !desc.set || !desc.configurable) return;
    var kind = entry[2];
    var transform = kind === 'srcset' ? rewriteSrcset : function (v) { return toProxied(v); };
    try {
      Object.defineProperty(proto, entry[1], {
        configurable: true,
        enumerable: desc.enumerable,
        get: kind === 'url' ? function () {
          var value = desc.get.call(this);
          if (typeof value === 'string') {
            var decoded = decodeProxyHref(value);
            if (decoded) return decoded;
          }
          return value;
        } : desc.get,
        set: function (value) {
          try { value = transform(String(value)); } catch (e) {}
          return desc.set.call(this, value);
        }
      });
    } catch (e) {}
  });

  // Catch URL attributes added through innerHTML / insertAdjacentHTML / document.write.
  function fixElement(el) {
    if (!el || el.nodeType !== 1) return;
    var tag = el.localName;
    var attrs = el.attributes;
    if (attrs && attrs.length) {
      for (var i = attrs.length - 1; i >= 0; i--) {
        var attr = attrs[i];
        if (!attr) continue;
        var name = attr.name.toLowerCase();
        if (name === 'integrity' && (tag === 'script' || tag === 'link')) {
          el.removeAttribute(attr.name);
          continue;
        }
        if (!(URL_ATTRS[name] || name === 'srcset' || name === 'imagesrcset' || name === 'style' || (name === 'data' && tag === 'object'))) continue;
        var value = attr.value;
        var next = rewriteAttrValue(el, name, value);
        if (next !== null && next !== value) nativeSetAttribute.call(el, attr.name, next);
      }
    }
    var children = el.children;
    if (children && children.length) {
      for (var j = 0; j < children.length; j++) fixElement(children[j]);
    }
  }

  try {
    var observer = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var m = mutations[i];
        if (m.type === 'childList') {
          for (var j = 0; j < m.addedNodes.length; j++) {
            var node = m.addedNodes[j];
            if (node && node.nodeType === 1) fixElement(node);
          }
        } else if (m.type === 'attributes' && m.target && m.target.nodeType === 1) {
          var el = m.target;
          var attrName = m.attributeName.toLowerCase();
          if (attrName === 'integrity') {
            if (el.localName === 'script' || el.localName === 'link') el.removeAttribute('integrity');
            continue;
          }
          var attr = el.getAttributeNode(m.attributeName);
          if (!attr) continue;
          var next = rewriteAttrValue(el, attrName, attr.value);
          if (next !== null && next !== attr.value) nativeSetAttribute.call(el, m.attributeName, next);
        }
      }
    });
    observer.observe(document.documentElement || document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src', 'href', 'srcset', 'imagesrcset', 'poster', 'action', 'formaction', 'data', 'integrity']
    });
  } catch (e) {}

  // ------------------------------------------------------- document semantics

  function patchDocumentGetter(prop, transform) {
    try {
      var owner = document;
      var desc = null;
      while (owner && !desc) {
        desc = Object.getOwnPropertyDescriptor(owner, prop);
        if (!desc) owner = Object.getPrototypeOf(owner);
      }
      if (!owner || !desc || !desc.get || !desc.configurable) return;
      Object.defineProperty(owner, prop, {
        configurable: true,
        enumerable: desc.enumerable,
        get: function () { return transform(desc.get.call(this)); },
        set: desc.set
      });
    } catch (e) {}
  }
  patchDocumentGetter('URL', function (value) { return toSiteUrl(value); });
  patchDocumentGetter('documentURI', function (value) { return toSiteUrl(value); });
  patchDocumentGetter('referrer', function (value) {
    return typeof value === 'string' && value ? (decodeProxyHref(value) || value) : value;
  });

  try {
    if (baseGetter && baseProto) {
      Object.defineProperty(baseProto, 'baseURI', {
        configurable: true,
        enumerable: true,
        get: function () {
          try { return proxyOriginToSite(baseGetter.call(this)); } catch (e) { return location.href; }
        }
      });
    }
  } catch (e) {}

  var setDomain = null;
  try {
    var domainDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'domain');
    if (domainDesc && domainDesc.set) {
      Object.defineProperty(Document.prototype, 'domain', {
        configurable: true,
        enumerable: domainDesc.enumerable,
        get: function () { return setDomain || location.hostname; },
        set: function (value) { setDomain = String(value); }
      });
    }
  } catch (e) {}

  // Proxied pages are already same-origin with each other, and a site's service worker
  // registered on the proxy origin would break rewriting. Hide the API so sites skip it.
  try { delete Navigator.prototype.serviceWorker; } catch (e) {}

  // ------------------------------------------------- view transition workaround

  // Chromium's Blink ViewTransitions implementation crashes the compositor
  // (STATUS_BREAKPOINT, crbug.com/588541111) when a framed page runs a view transition.
  // The bug is present through Chrome 160 and fixed in Chrome 161. YouTube calls
  // document.startViewTransition() during SPA navigation, so on affected versions start
  // the transition and skip it immediately: the DOM update callback still runs, but no
  // transition animation is drawn. Remove this once Chrome 161 is the minimum target.
  try {
    var nativeStartViewTransition = Document.prototype.startViewTransition;
    var chromium = /Chrome(?:ium)?\/(\d+)/.exec(navigator.userAgent || '');
    var chromiumMajor = chromium ? Number(chromium[1]) : 0;
    if (typeof nativeStartViewTransition === 'function' && chromiumMajor > 0 && chromiumMajor < 161) {
      Document.prototype.startViewTransition = function () {
        var transition = nativeStartViewTransition.apply(this, arguments);
        try {
          if (transition && typeof transition.skipTransition === 'function') transition.skipTransition();
        } catch (e) {}
        return transition;
      };
    }
  } catch (e) {}

  window.__crow = {
    version: '0.3.0',
    prefix: PREFIX,
    toProxied: toProxied,
    toOriginal: unproxyHref,
    originalBase: originalBase
  };
})();
