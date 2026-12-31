/* Crow worker runtime. Prepended to worker scripts (classic, module, and shared workers). */
(function () {
  'use strict';
  if (typeof self === 'undefined' || self.__crowWorkerInstalled) return;
  self.__crowWorkerInstalled = true;

  var PREFIX = '/p/';
  var PROXY_ORIGIN = self.location.origin;
  var SPECIAL = /^(?:data|blob|javascript|about|mailto|tel|sms|magnet|filesystem|file):/i;

  function parseAbs(input, base) {
    try {
      return base !== undefined ? new URL(input, base) : new URL(input);
    } catch (e) {
      return null;
    }
  }

  function unproxyHref(href) {
    var u = parseAbs(String(href), self.location.href);
    if (!u) return String(href);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return u.href;
    if (u.origin !== PROXY_ORIGIN || u.pathname.indexOf(PREFIX) !== 0) return u.href;
    var rest = u.pathname.slice(PREFIX.length);
    var slash = rest.indexOf('/');
    var scheme = slash === -1 ? rest : rest.slice(0, slash);
    if (scheme !== 'http' && scheme !== 'https' && scheme !== 'ws' && scheme !== 'wss') return u.href;
    var hostAndPath = slash === -1 ? '' : rest.slice(slash + 1);
    if (!hostAndPath) return u.href;
    return scheme + '://' + hostAndPath + u.search + u.hash;
  }

  function stripWorkerMarker(raw) {
    if (raw.indexOf('__crow=w') === -1) return raw;
    return raw
      .replace(/([?&])__crow=w&/, '$1')
      .replace(/([?&])__crow=w(?=#|$)/, '');
  }

  function originalBase() {
    return unproxyHref(stripWorkerMarker(self.location.href));
  }

  // WorkerLocation is read-only and stays on the proxy path; expose the site address too.
  try {
    var siteUrl = originalBase();
    var siteParts = parseAbs(siteUrl);
    var fakeLocation = {};
    if (siteParts) {
      ['href', 'origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'].forEach(function (prop) {
        Object.defineProperty(fakeLocation, prop, {
          configurable: true,
          enumerable: true,
          get: function () { return siteParts[prop]; },
          set: function () {}
        });
      });
    }
    fakeLocation.assign = function () {};
    fakeLocation.replace = function () {};
    fakeLocation.reload = function () {};
    fakeLocation.toString = function () { return siteUrl; };
    fakeLocation.valueOf = function () { return siteUrl; };
    self.__crow$location = fakeLocation;
  } catch (e) {}

  function encodeTarget(u) {
    return PREFIX + u.protocol.slice(0, -1) + '/' + u.host + u.pathname + u.search + u.hash;
  }

  function toProxied(input) {
    var raw = String(input);
    var s = raw.replace(/^[\s\uFEFF\xA0]+|[\s\uFEFF\xA0]+$/g, '');
    if (!s || s.charAt(0) === '#' || SPECIAL.test(s) || s.indexOf(PREFIX) === 0) return raw;
    var u = parseAbs(s, originalBase());
    if (!u) return raw;
    if ((u.protocol === 'http:' || u.protocol === 'https:') && u.origin === PROXY_ORIGIN) {
      if (u.pathname.indexOf(PREFIX) === 0) return raw;
      var mapped = parseAbs(u.pathname + u.search + u.hash, originalBase());
      if (!mapped) return raw;
      u = mapped;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return raw;
    return encodeTarget(u);
  }

  function wsToProxied(input) {
    var raw = String(input);
    var u = parseAbs(raw, originalBase());
    if (!u) return raw;
    if (u.protocol === 'http:') u.protocol = 'ws:';
    else if (u.protocol === 'https:') u.protocol = 'wss:';
    if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return raw;
    if (u.host === self.location.host && u.pathname.indexOf(PREFIX) === 0) return raw;
    var wsProto = self.location.protocol === 'https:' ? 'wss://' : 'ws://';
    return wsProto + self.location.host + encodeTarget(u);
  }

  if (self.fetch) {
    var nativeFetch = self.fetch;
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
          return { url: toProxied(input.url), opts: finalOpts };
        });
      }
      var url = (typeof input === 'string' || input instanceof URL) ? toProxied(String(input)) : input;
      var o = normalizeFetchInit(null, init);
      if (isStreamBody(o.body)) {
        return new Response(o.body).arrayBuffer().then(function (buffer) {
          o.body = buffer;
          return { url: url, opts: o };
        });
      }
      return Promise.resolve({ url: url, opts: o });
    };
    self.fetch = function (input, init) {
      try {
        return resolveFetchArgs(input, init).then(function (args) {
          return nativeFetch.call(self, args.url, args.opts);
        }, function () {
          return nativeFetch.call(self, input, init);
        });
      } catch (e) {
        return nativeFetch.apply(self, arguments);
      }
    };
  }

  if (self.XMLHttpRequest) {
    var nativeXhrOpen = self.XMLHttpRequest.prototype.open;
    self.XMLHttpRequest.prototype.open = function (method, url) {
      var args = Array.prototype.slice.call(arguments);
      try {
        if (typeof args[1] === 'string') args[1] = toProxied(args[1]);
      } catch (e) {}
      return nativeXhrOpen.apply(this, args);
    };
  }

  if (self.importScripts) {
    var nativeImportScripts = self.importScripts.bind(self);
    self.importScripts = function () {
      var args = Array.prototype.slice.call(arguments).map(function (a) {
        try { return toProxied(String(a)); } catch (e) { return a; }
      });
      return nativeImportScripts.apply(self, args);
    };
  }

  function wrapConstructor(name, transform) {
    var Native = self[name];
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
    self[name] = Wrapped;
  }

  function workerURL(input) {
    var p = toProxied(String(input));
    if (p.indexOf(PREFIX) !== 0) return p;
    var hashAt = p.indexOf('#');
    var hash = '';
    if (hashAt !== -1) {
      hash = p.slice(hashAt);
      p = p.slice(0, hashAt);
    }
    return p + (p.indexOf('?') === -1 ? '?' : '&') + '__crow=w' + hash;
  }

  wrapConstructor('WebSocket', wsToProxied);
  wrapConstructor('Worker', workerURL);
  wrapConstructor('SharedWorker', workerURL);
})();
