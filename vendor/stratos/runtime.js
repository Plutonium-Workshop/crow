(() => {
  // src/common.ts
  var LEAVE_SCHEMES = /^(?:#|javascript:|data:|blob:|about:|mailto:|tel:|sms:|magnet:|file:|filesystem:|intent:|chrome:|view-source:|ws:|wss:)/i;
  function isProxiedHref(value, env) {
    if (typeof value !== "string") return false;
    const v = value.trim();
    if (v.startsWith(env.prefix) && /^https?%3A/i.test(v.slice(env.prefix.length))) return true;
    const abs = env.origin + env.prefix;
    if (v.startsWith(abs) && /^https?%3A/i.test(v.slice(abs.length))) return true;
    return false;
  }
  function toProxyUrl(raw, base, env) {
    if (typeof raw !== "string") return raw;
    const value = raw.trim();
    if (!value) return raw;
    if (LEAVE_SCHEMES.test(value)) return raw;
    if (isProxiedHref(value, env)) return raw;
    try {
      let url = new URL(value, base);
      if (url.protocol !== "http:" && url.protocol !== "https:") return raw;
      if (url.origin === env.origin) {
        const p = url.pathname;
        const isProxyPath = p.startsWith(env.prefix) && /^https?%3A/i.test(p.slice(env.prefix.length));
        if (!isProxyPath) {
          url = new URL(p + url.search + url.hash, base);
        }
      }
      const hash = url.hash;
      url.hash = "";
      return env.origin + env.prefix + encodeURIComponent(url.href) + hash;
    } catch {
      return raw;
    }
  }
  function fromProxyUrl(proxyHref, prefix) {
    if (!proxyHref) return "";
    try {
      const url = new URL(proxyHref);
      if (!url.pathname.startsWith(prefix)) return "";
      const encoded = url.pathname.slice(prefix.length);
      if (!/^https?%3A/i.test(encoded)) return "";
      return decodeURIComponent(encoded) + url.hash;
    } catch {
      return "";
    }
  }

  // src/css.ts
  var URL_FUNC = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s'"]*))\s*\)/gi;
  var IMPORT_STR = /@import\s+(?:"([^"]+)"|'([^']+)')/gi;
  function rewriteCss(css, base, env) {
    if (typeof css !== "string" || !css) return css;
    let out = css.replace(URL_FUNC, (match, dbl, single, bare) => {
      const raw = dbl !== void 0 ? dbl : single !== void 0 ? single : bare !== void 0 ? bare : "";
      if (!raw || raw.startsWith("#") || /^data:/i.test(raw)) return match;
      const rewritten = toProxyUrl(raw, base, env);
      if (rewritten === raw) return match;
      if (dbl !== void 0) return `url("${rewritten}")`;
      if (single !== void 0) return `url('${rewritten}')`;
      return `url(${rewritten})`;
    });
    out = out.replace(IMPORT_STR, (match, dbl, single) => {
      const raw = dbl !== void 0 ? dbl : single;
      const rewritten = toProxyUrl(raw, base, env);
      if (rewritten === raw) return match;
      return dbl !== void 0 ? `@import "${rewritten}"` : `@import '${rewritten}'`;
    });
    return out;
  }
  function rewriteSrcset(value, base, env) {
    if (typeof value !== "string" || !value) return value;
    const candidates = [];
    let current = "";
    let inData = false;
    for (let i = 0; i < value.length; i++) {
      const ch = value[i];
      if (value.slice(i, i + 5).toLowerCase() === "data:") inData = true;
      if (ch === ",") {
        if (inData) {
          if (/\s/.test(value[i + 1] || " ")) inData = false;
          current += ch;
          continue;
        }
        candidates.push(current);
        current = "";
        continue;
      }
      current += ch;
    }
    candidates.push(current);
    return candidates.map((part) => {
      const trimmed = part.trim();
      if (!trimmed) return "";
      const m = trimmed.match(/^(\S+)(\s+.*)?$/);
      if (!m) return trimmed;
      const rawUrl = m[1];
      if (/^data:/i.test(rawUrl)) return trimmed;
      const rewritten = toProxyUrl(rawUrl, base, env);
      return rewritten === rawUrl ? trimmed : rewritten + (m[2] || "");
    }).filter(Boolean).join(", ");
  }

  // src/runtime.ts
  (function() {
    const w = window;
    const cfg = w.__STRATOS__;
    if (!cfg || !cfg.prefix || w.__stratosRuntimeLoaded) return;
    w.__stratosRuntimeLoaded = true;
    const ENV = { origin: cfg.origin, prefix: cfg.prefix };
    let currentUrl = cfg.url;
    let currentBase = cfg.base || cfg.url;
    const nativeLocation = window.location;
    function hostnameOf(url) {
      try {
        return new URL(url).hostname.toLowerCase();
      } catch {
        return "";
      }
    }
    function syncFromNative() {
      const decoded = fromProxyUrl(nativeLocation.href, cfg.prefix);
      if (decoded) {
        currentUrl = decoded;
        currentBase = decoded;
      }
    }
    function proxyForTarget(absUrl) {
      const u = new URL(absUrl);
      const hash = u.hash;
      u.hash = "";
      return ENV.origin + ENV.prefix + encodeURIComponent(u.href) + hash;
    }
    function navigateTo(raw, replace = false) {
      let abs;
      try {
        abs = new URL(String(raw), currentUrl).href;
      } catch {
        return;
      }
      const already = fromProxyUrl(abs, cfg.prefix);
      if (already) abs = already;
      currentUrl = abs;
      currentBase = abs;
      const proxied = proxyForTarget(abs);
      try {
        if (replace) nativeLocation.replace(proxied);
        else nativeLocation.assign(proxied);
      } catch {
      }
    }
    const fakeLocation = {};
    Object.defineProperties(fakeLocation, {
      href: { get: () => currentUrl, set: (v) => navigateTo(v, false), enumerable: true },
      origin: { get: () => {
        try {
          return new URL(currentUrl).origin;
        } catch {
          return cfg.origin;
        }
      }, enumerable: true },
      protocol: { get: () => {
        try {
          return new URL(currentUrl).protocol;
        } catch {
          return "https:";
        }
      }, enumerable: true },
      host: { get: () => {
        try {
          return new URL(currentUrl).host;
        } catch {
          return "";
        }
      }, enumerable: true },
      hostname: { get: () => {
        try {
          return new URL(currentUrl).hostname;
        } catch {
          return "";
        }
      }, enumerable: true },
      port: { get: () => {
        try {
          return new URL(currentUrl).port;
        } catch {
          return "";
        }
      }, enumerable: true },
      pathname: {
        get: () => {
          try {
            return new URL(currentUrl).pathname;
          } catch {
            return "/";
          }
        },
        set: (v) => {
          try {
            const u = new URL(currentUrl);
            u.pathname = String(v);
            navigateTo(u.href, false);
          } catch {
          }
        },
        enumerable: true
      },
      search: {
        get: () => {
          try {
            return new URL(currentUrl).search;
          } catch {
            return "";
          }
        },
        set: (v) => {
          try {
            const u = new URL(currentUrl);
            u.search = String(v);
            navigateTo(u.href, false);
          } catch {
          }
        },
        enumerable: true
      },
      hash: {
        get: () => {
          try {
            return new URL(currentUrl).hash;
          } catch {
            return "";
          }
        },
        set: (v) => {
          try {
            let value = String(v);
            if (value && value[0] !== "#") value = "#" + value;
            const u = new URL(currentUrl);
            u.hash = value;
            currentUrl = u.href;
            currentBase = u.href;
            nativeLocation.hash = value;
          } catch {
          }
        },
        enumerable: true
      },
      ancestorOrigins: { get: () => [], enumerable: true }
    });
    fakeLocation.assign = (v) => navigateTo(v, false);
    fakeLocation.replace = (v) => navigateTo(v, true);
    fakeLocation.reload = () => {
      try {
        nativeLocation.reload();
      } catch {
      }
    };
    fakeLocation.toString = () => currentUrl;
    fakeLocation.valueOf = () => currentUrl;
    w.__stratos$location = fakeLocation;
    w.__stratos$runtime = { proxy: (u) => toProxyUrl(u, currentBase, ENV), unproxy: (u) => fromProxyUrl(u, cfg.prefix) };
    function toRealHref(value) {
      if (typeof value !== "string" || !value) return value;
      try {
        const abs = new URL(value, nativeLocation.href).href;
        return fromProxyUrl(abs, cfg.prefix) || value;
      } catch {
        return value;
      }
    }
    function patchDocProp(prop, getter) {
      try {
        let owner = document;
        while (owner) {
          const desc = Object.getOwnPropertyDescriptor(owner, prop);
          if (desc) {
            if (!desc.get || !desc.configurable) return;
            Object.defineProperty(owner, prop, {
              configurable: true,
              enumerable: desc.enumerable,
              get() {
                return getter(desc.get.call(this));
              },
              set: desc.set
            });
            return;
          }
          owner = Object.getPrototypeOf(owner);
        }
      } catch {
      }
    }
    patchDocProp("URL", toRealHref);
    patchDocProp("documentURI", toRealHref);
    patchDocProp("referrer", (v) => {
      if (typeof v !== "string" || !v) return v;
      try {
        return fromProxyUrl(v, cfg.prefix) || v;
      } catch {
        return v;
      }
    });
    patchDocProp("baseURI", () => currentBase);
    try {
      const desc = Object.getOwnPropertyDescriptor(Document.prototype, "domain");
      if (desc && desc.get && desc.configurable) {
        Object.defineProperty(Document.prototype, "domain", {
          configurable: true,
          enumerable: desc.enumerable,
          get() {
            return hostnameOf(currentUrl) || desc.get.call(document);
          },
          set() {
          }
        });
      }
    } catch {
    }
    try {
      const desc = Object.getOwnPropertyDescriptor(Document.prototype, "location");
      if (desc && desc.configurable) {
        Object.defineProperty(Document.prototype, "location", {
          configurable: true,
          enumerable: desc.enumerable,
          get() {
            return fakeLocation;
          },
          set(v) {
            navigateTo(v, false);
          }
        });
      }
    } catch {
    }
    if (window === window.top && cfg.route) {
      const BM = w.BareMux;
      if (BM && BM.BareMuxConnection) {
        try {
          const workerUrl = ENV.origin + ENV.prefix + "baremux/worker.js";
          const transportUrl = ENV.origin + ENV.prefix + "libcurl/index.mjs";
          const options = { wisp: cfg.route.wisp };
          if (cfg.route.proxy) options.proxy = cfg.route.proxy;
          const connection = new BM.BareMuxConnection(workerUrl);
          w.__stratosBoot = connection;
          connection.setTransport(transportUrl, [options]).then(() => {
            try {
              const channel = new BroadcastChannel("bare-mux");
              channel.postMessage({ type: "refreshPort" });
              channel.close();
            } catch {
            }
          }).catch((err) => console.warn("Stratos: transport failed", err));
        } catch (err) {
          console.warn("Stratos: boot failed", err);
        }
      }
    }
    let cookieMirror = cfg.cookies || "";
    try {
      const desc = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
      if (desc && desc.get && desc.set && desc.configurable) {
        Object.defineProperty(Document.prototype, "cookie", {
          configurable: true,
          enumerable: desc.enumerable,
          get() {
            return cookieMirror;
          },
          set(v) {
            const value = String(v);
            const name = value.split("=")[0].trim();
            const parts = cookieMirror ? cookieMirror.split("; ").filter((p) => p && p.split("=")[0].trim() !== name) : [];
            const expired = /max-age\s*=\s*(?:0|-\d+)/i.test(value) || /expires\s*=\s*thu, 01 jan 1970/i.test(value);
            if (!expired && name) parts.push(value.split(";")[0].trim());
            cookieMirror = parts.join("; ");
            try {
              const swc = navigator.serviceWorker && navigator.serviceWorker.controller;
              if (swc) swc.postMessage({ stratos$type: "set-cookie", cookie: value, url: currentUrl });
            } catch {
            }
          }
        });
      }
    } catch {
    }
    try {
      const channel = new BroadcastChannel("stratos-cookies");
      channel.onmessage = (event) => {
        const data = event.data;
        if (data && data.type === "cookies" && data.host === hostnameOf(currentUrl)) {
          cookieMirror = data.header || "";
        }
      };
    } catch {
    }
    const nativeFetch = window.fetch.bind(window);
    w.__stratos$fetch = nativeFetch;
    window.fetch = function(input, init) {
      try {
        if (typeof input === "string" || input instanceof URL) {
          input = toProxyUrl(String(input), currentBase, ENV);
        } else if (input instanceof Request) {
          const proxied = toProxyUrl(input.url, currentBase, ENV);
          if (proxied !== input.url && !input.bodyUsed) {
            try {
              input = new Request(proxied, input);
            } catch {
            }
          }
        }
      } catch {
      }
      return nativeFetch(input, init);
    };
    try {
      const desc = Object.getOwnPropertyDescriptor(Response.prototype, "url");
      if (desc && desc.get && desc.configurable) {
        Object.defineProperty(Response.prototype, "url", {
          configurable: true,
          enumerable: desc.enumerable,
          get() {
            const raw = desc.get.call(this);
            return fromProxyUrl(raw, cfg.prefix) || raw;
          }
        });
      }
    } catch {
    }
    const xhrProto = XMLHttpRequest.prototype;
    const nativeXhrOpen = xhrProto.open;
    xhrProto.open = function(method, url, ...rest) {
      let next = url;
      try {
        next = toProxyUrl(String(url), currentBase, ENV);
      } catch {
      }
      return nativeXhrOpen.call(this, method, next, ...rest);
    };
    try {
      if (navigator.sendBeacon) {
        const nativeBeacon = navigator.sendBeacon.bind(navigator);
        navigator.sendBeacon = function(url, data) {
          try {
            url = toProxyUrl(String(url), currentBase, ENV);
          } catch {
          }
          return nativeBeacon(url, data);
        };
      }
    } catch {
    }
    const NativeEventSource = w.EventSource;
    if (NativeEventSource) {
      const StratosEventSource = function(url, config) {
        return new NativeEventSource(toProxyUrl(String(url), currentBase, ENV), config);
      };
      StratosEventSource.prototype = NativeEventSource.prototype;
      StratosEventSource.CONNECTING = 0;
      StratosEventSource.OPEN = 1;
      StratosEventSource.CLOSED = 2;
      w.EventSource = StratosEventSource;
    }
    const NativeWorker = w.Worker;
    if (NativeWorker) {
      const StratosWorker = function(url, options) {
        const next = typeof url === "string" || url instanceof URL ? toProxyUrl(String(url), currentBase, ENV) : url;
        return new NativeWorker(next, options);
      };
      StratosWorker.prototype = NativeWorker.prototype;
      w.Worker = StratosWorker;
    }
    const NativeSharedWorker = w.SharedWorker;
    if (NativeSharedWorker) {
      const StratosSharedWorker = function(url, options) {
        const next = typeof url === "string" || url instanceof URL ? toProxyUrl(String(url), currentBase, ENV) : url;
        return typeof options === "string" ? new NativeSharedWorker(next, options) : new NativeSharedWorker(next, options);
      };
      StratosSharedWorker.prototype = NativeSharedWorker.prototype;
      w.SharedWorker = StratosSharedWorker;
    }
    const nativeHistory = history;
    const nativePush = history.pushState.bind(history);
    const nativeReplace = history.replaceState.bind(history);
    function rewriteStateUrl(url) {
      if (url === void 0 || url === null || url === "") return url;
      try {
        const raw = String(url);
        const nativeAbs = new URL(raw, nativeLocation.href).href;
        const alreadyReal = fromProxyUrl(nativeAbs, cfg.prefix);
        if (alreadyReal) {
          currentUrl = alreadyReal;
          currentBase = alreadyReal;
          return raw;
        }
        const abs = new URL(raw, currentUrl).href;
        currentUrl = abs;
        currentBase = abs;
        return proxyForTarget(abs);
      } catch {
        return url;
      }
    }
    history.pushState = function(state, title, url) {
      const next = rewriteStateUrl(url);
      if (next === url) return nativePush(state, title, url);
      return nativePush(state, title, next);
    };
    history.replaceState = function(state, title, url) {
      const next = rewriteStateUrl(url);
      if (next === url) return nativeReplace(state, title, url);
      return nativeReplace(state, title, next);
    };
    window.addEventListener("popstate", syncFromNative);
    window.addEventListener("hashchange", syncFromNative);
    function repairNativeUrl() {
      try {
        const href = nativeLocation.href;
        if (!href || href.indexOf("about:") === 0) return;
        const decoded = fromProxyUrl(href, cfg.prefix);
        if (decoded && !isProxiedHref(decoded, ENV)) return;
        const target = proxyForTarget(currentUrl) + (nativeLocation.hash || "");
        nativeReplace(nativeHistory.state, "", target);
      } catch {
      }
    }
    try {
      setInterval(repairNativeUrl, 150);
    } catch {
    }
    try {
      if (w.navigation && typeof w.navigation.addEventListener === "function") {
        w.navigation.addEventListener("currententrychange", () => {
          setTimeout(repairNativeUrl, 0);
        });
      }
    } catch {
    }
    try {
      const navTarget = (url) => {
        if (url === void 0 || url === null) return url;
        const raw = String(url);
        if (raw === "" || raw[0] === "#") return raw;
        try {
          let abs = new URL(raw, currentUrl).href;
          const already = fromProxyUrl(abs, cfg.prefix);
          if (already) abs = already;
          currentUrl = abs;
          currentBase = abs;
          return proxyForTarget(abs);
        } catch {
          return raw;
        }
      };
      const NavProto = w.Navigation && w.Navigation.prototype;
      if (NavProto) {
        for (const method of ["navigate", "updateCurrentEntry"]) {
          try {
            const desc = Object.getOwnPropertyDescriptor(NavProto, method);
            if (!desc || typeof desc.value !== "function" || !desc.configurable) continue;
            const native = desc.value;
            Object.defineProperty(NavProto, method, {
              configurable: true,
              writable: true,
              enumerable: desc.enumerable,
              value: function(arg, extra) {
                try {
                  if (method === "navigate") return native.call(this, navTarget(arg), extra);
                  if (arg && typeof arg === "object" && "url" in arg && arg.url !== void 0 && arg.url !== null) {
                    const next = {};
                    for (const k of Object.keys(arg)) next[k] = arg[k];
                    next.url = navTarget(arg.url);
                    return native.call(this, next);
                  }
                } catch {
                }
                return native.call(this, arg, extra);
              }
            });
          } catch {
          }
        }
      }
      const EntryProto = w.NavigationHistoryEntry && w.NavigationHistoryEntry.prototype;
      if (EntryProto) {
        try {
          const desc = Object.getOwnPropertyDescriptor(EntryProto, "url");
          if (desc && desc.get && desc.configurable) {
            Object.defineProperty(EntryProto, "url", {
              configurable: true,
              enumerable: desc.enumerable,
              get() {
                const raw = desc.get.call(this);
                return typeof raw === "string" ? fromProxyUrl(raw, cfg.prefix) || raw : raw;
              }
            });
          }
        } catch {
        }
      }
    } catch {
    }
    const nativeOpen = window.open.bind(window);
    w.open = function(url, target, features) {
      try {
        if (url !== void 0 && url !== null && String(url) !== "" && !/^about:/i.test(String(url))) {
          url = toProxyUrl(String(url), currentBase, ENV);
        }
      } catch {
      }
      return nativeOpen(url, target, features);
    };
    const URL_ATTRS = /* @__PURE__ */ new Set([
      "src",
      "href",
      "action",
      "formaction",
      "poster",
      "data",
      "background",
      "cite",
      "longdesc",
      "manifest",
      "srcset",
      "imagesrcset",
      "ping"
    ]);
    const nativeSetAttribute = Element.prototype.setAttribute;
    const nativeGetAttribute = Element.prototype.getAttribute;
    function rewriteAttr(name, value) {
      const lower = name.toLowerCase();
      if (lower === "srcset" || lower === "imagesrcset") return rewriteSrcset(value, currentBase, ENV);
      if (lower === "ping") {
        return value.split(/\s+/).map((p) => p ? toProxyUrl(p, currentBase, ENV) : p).join(" ");
      }
      if (lower === "style") return rewriteCss(value, currentBase, ENV);
      if (URL_ATTRS.has(lower)) return toProxyUrl(value, currentBase, ENV);
      return value;
    }
    Element.prototype.setAttribute = function(name, value) {
      try {
        const lower = String(name).toLowerCase();
        if (URL_ATTRS.has(lower) || lower === "style") {
          value = rewriteAttr(lower, String(value));
        }
      } catch {
      }
      return nativeSetAttribute.call(this, name, value);
    };
    Element.prototype.getAttribute = function(name) {
      const value = nativeGetAttribute.call(this, name);
      if (typeof value === "string") {
        try {
          const lower = String(name).toLowerCase();
          if (URL_ATTRS.has(lower)) {
            const real = fromProxyUrl(value, cfg.prefix);
            if (real) return real;
          }
        } catch {
        }
      }
      return value;
    };
    function rewriteElement(el) {
      if (!el || typeof el.getAttribute !== "function") return;
      if (nativeGetAttribute.call(el, "data-stratos-boot") !== null) return;
      for (const name of URL_ATTRS) {
        const raw = nativeGetAttribute.call(el, name);
        if (raw === null || raw === void 0) continue;
        const next = rewriteAttr(name, raw);
        if (next !== raw) nativeSetAttribute.call(el, name, next);
      }
      const style = nativeGetAttribute.call(el, "style");
      if (style) {
        const next = rewriteCss(style, currentBase, ENV);
        if (next !== style) nativeSetAttribute.call(el, "style", next);
      }
    }
    function rewriteTree(root) {
      if (!root) return;
      if (root.nodeType === 1) rewriteElement(root);
      if (typeof root.querySelectorAll !== "function") return;
      for (const el of Array.from(root.querySelectorAll("*"))) rewriteElement(el);
    }
    try {
      const innerDesc = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
      if (innerDesc && innerDesc.set && innerDesc.configurable) {
        Object.defineProperty(Element.prototype, "innerHTML", {
          configurable: true,
          enumerable: innerDesc.enumerable,
          get: innerDesc.get,
          set(value) {
            innerDesc.set.call(this, value);
            try {
              rewriteTree(this);
            } catch {
            }
          }
        });
      }
      const nativeInsertAdjacentHTML = Element.prototype.insertAdjacentHTML;
      if (nativeInsertAdjacentHTML) {
        Element.prototype.insertAdjacentHTML = function(position, html) {
          const siblingMode = position === "afterend" || position === "beforebegin";
          const container = siblingMode ? this.parentElement : this;
          const before = new Set(container ? Array.from(container.children) : []);
          const result = nativeInsertAdjacentHTML.call(this, position, html);
          try {
            if (container) {
              for (const child of Array.from(container.children)) {
                if (!before.has(child)) rewriteTree(child);
              }
            }
          } catch {
          }
          return result;
        };
      }
    } catch {
    }
    const PROP_LIST = [
      [w.HTMLImageElement, ["src", "srcset"]],
      [w.HTMLScriptElement, ["src"]],
      [w.HTMLIFrameElement, ["src"]],
      [w.HTMLLinkElement, ["href"]],
      [w.HTMLAnchorElement, ["href"]],
      [w.HTMLAreaElement, ["href"]],
      [w.HTMLMediaElement, ["src"]],
      [w.HTMLSourceElement, ["src", "srcset"]],
      [w.HTMLTrackElement, ["src"]],
      [w.HTMLFormElement, ["action"]],
      [w.HTMLButtonElement, ["formAction"]],
      [w.HTMLInputElement, ["formAction", "src"]],
      [w.HTMLObjectElement, ["data"]],
      [w.HTMLVideoElement, ["poster"]],
      [w.HTMLEmbedElement, ["src"]]
    ];
    try {
      if (/(^|\.)bing\.com$/i.test(hostnameOf(currentUrl))) {
        const reveal = () => {
          const content = document.getElementById("b_content");
          if (content && content.style.visibility === "hidden" && document.querySelector("#b_results .b_algo")) {
            content.style.visibility = "visible";
          }
        };
        window.addEventListener("load", () => {
          setTimeout(reveal, 500);
          setTimeout(reveal, 2e3);
        });
        setTimeout(reveal, 4e3);
      }
    } catch {
    }
    for (const [proto, props] of PROP_LIST) {
      if (!proto || !proto.prototype) continue;
      for (const prop of props) {
        try {
          const desc = Object.getOwnPropertyDescriptor(proto.prototype, prop);
          if (!desc || !desc.set || !desc.get || !desc.configurable) continue;
          Object.defineProperty(proto.prototype, prop, {
            configurable: true,
            enumerable: desc.enumerable,
            get() {
              const value = desc.get.call(this);
              if (typeof value === "string") {
                const real = fromProxyUrl(value, cfg.prefix);
                if (real) return real;
              }
              return value;
            },
            set(value) {
              let next = value;
              try {
                next = rewriteAttr(prop === "formAction" ? "formaction" : prop, String(value));
              } catch {
              }
              return desc.set.call(this, next);
            }
          });
        } catch {
        }
      }
    }
  })();
})();
