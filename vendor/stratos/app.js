(() => {
  // src/common.ts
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

  // src/app.ts
  var BASE = new URL("./", location.href).pathname;
  var ORIGIN = location.origin;
  var STORE_ROUTE = "stratos.route";
  var STORE_CUSTOM = "stratos.customRoute";
  var STORE_SCHEME = "stratos.scheme";
  var $ = (id) => document.getElementById(id);
  var els = {
    searchForm: $("search-form"),
    searchInput: $("search-input"),
    btnSearch: $("btn-search"),
    schemeSelect: $("scheme-select"),
    quickLinks: $("quick-links"),
    heroLinks: $("hero-links"),
    chipSw: $("chip-sw"),
    chipRoute: $("chip-route"),
    chipIp: $("chip-ip"),
    stage: $("stage"),
    frame: $("frame"),
    emptyState: $("empty-state"),
    btnBack: $("btn-back"),
    btnForward: $("btn-forward"),
    btnReload: $("btn-reload"),
    btnFullTab: $("btn-fulltab"),
    currentUrl: $("current-url"),
    routeSelect: $("route-select"),
    routeInfo: $("route-info"),
    btnNewIp: $("btn-new-ip"),
    btnCheckIp: $("btn-check-ip"),
    customWisp: $("custom-wisp"),
    customProxy: $("custom-proxy"),
    btnApplyCustom: $("btn-apply-custom"),
    testList: $("test-list"),
    testSummary: $("test-summary"),
    btnRunTests: $("btn-run-tests"),
    toast: $("toast")
  };
  var QUICK_LINKS = [
    { name: "Google", url: "https://www.google.com/" },
    { name: "Google sign-in", url: "https://accounts.google.com/", fullTab: true },
    { name: "Google AI", url: "https://gemini.google.com/", fullTab: true },
    { name: "YouTube", url: "https://www.youtube.com/" },
    { name: "Spotify", url: "https://open.spotify.com/" },
    { name: "Spotify login", url: "https://accounts.spotify.com/en/login", fullTab: true },
    { name: "Microsoft", url: "https://www.microsoft.com/" },
    { name: "Microsoft sign-in", url: "https://login.microsoftonline.com/", fullTab: true },
    { name: "Roblox", url: "https://www.roblox.com/" },
    { name: "Wikipedia", url: "https://en.wikipedia.org/" },
    { name: "hCaptcha test", url: "https://accounts.hcaptcha.com/demo" },
    { name: "reCAPTCHA test", url: "https://www.google.com/recaptcha/api2/demo" }
  ];
  var routes = [];
  var currentRoute = null;
  var connection = null;
  var currentTarget = "";
  var testsRunning = false;
  var testsRerun = false;
  var toastTimer = null;
  function setChip(el, state, text) {
    if (!el) return;
    el.className = "chip " + (state || "");
    const label = el.querySelector("span");
    if (label && text) label.textContent = text;
  }
  function showToast(message, kind = "") {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.className = "toast show " + kind;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.className = "toast " + kind;
    }, 4200);
  }
  function currentScheme() {
    try {
      return localStorage.getItem(STORE_SCHEME) || "bing";
    } catch {
      return "bing";
    }
  }
  function searchUrlFor(query) {
    const scheme = currentScheme();
    if (scheme === "ddg") return "https://duckduckgo.com/?q=" + encodeURIComponent(query);
    if (scheme === "bing") return "https://www.bing.com/search?q=" + encodeURIComponent(query);
    return "https://www.google.com/search?q=" + encodeURIComponent(query);
  }
  function buildProxyHref(target) {
    try {
      const u = new URL(target);
      const hash = u.hash;
      u.hash = "";
      return ORIGIN + BASE + encodeURIComponent(u.href) + hash;
    } catch {
      return ORIGIN + BASE + encodeURIComponent(target);
    }
  }
  function resolveWisp(input) {
    let value = String(input || "").trim();
    if (!value || value === "auto") value = "/wisp/";
    let url;
    if (value.startsWith("/")) {
      url = new URL(value, location.href);
      url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    } else {
      url = new URL(value);
      if (url.protocol === "http:") url.protocol = "ws:";
      if (url.protocol === "https:") url.protocol = "wss:";
    }
    if (url.protocol !== "ws:" && url.protocol !== "wss:") throw new Error("Wisp URL must use ws:// or wss://");
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    return url.href;
  }
  function getCustomRoute() {
    try {
      const raw = localStorage.getItem(STORE_CUSTOM);
      if (!raw) return null;
      const route = JSON.parse(raw);
      if (route && route.wisp) {
        return { id: "custom", name: route.name || "Custom route", wisp: route.wisp, proxy: route.proxy || "" };
      }
    } catch {
    }
    return null;
  }
  function saveActiveRoute(route, resolvedWisp, proxy) {
    try {
      localStorage.setItem(STORE_ROUTE, route.id);
    } catch {
    }
    return new Promise((resolve) => {
      try {
        const request = indexedDB.open("stratos", 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains("state")) db.createObjectStore("state");
          if (!db.objectStoreNames.contains("cookies")) db.createObjectStore("cookies");
        };
        request.onerror = () => resolve();
        request.onsuccess = () => {
          try {
            const db = request.result;
            const tx = db.transaction("state", "readwrite");
            tx.objectStore("state").put({ wisp: resolvedWisp, proxy }, "route");
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = tx.onabort = () => {
              db.close();
              resolve();
            };
          } catch {
            resolve();
          }
        };
      } catch {
        resolve();
      }
    });
  }
  async function loadRoutes() {
    let config = { routes: [] };
    try {
      const res = await fetch(BASE + "routes.json", { cache: "no-store" });
      if (res.ok) config = await res.json();
    } catch {
    }
    const list = Array.isArray(config.routes) ? config.routes.filter((r) => r && r.id && r.name && r.wisp !== void 0).map((r) => ({ id: String(r.id), name: String(r.name), wisp: String(r.wisp || "/wisp/"), proxy: r.proxy ? String(r.proxy) : "" })) : [];
    routes = list.length ? list : [{ id: "direct", name: "Direct (this server)", wisp: "/wisp/", proxy: "" }];
    const custom = getCustomRoute();
    if (custom && !routes.some((r) => r.id === "custom")) routes.push(custom);
    els.routeSelect.innerHTML = "";
    for (const route of routes) {
      const option = document.createElement("option");
      option.value = route.id;
      option.textContent = route.name;
      els.routeSelect.appendChild(option);
    }
    let saved = null;
    try {
      saved = localStorage.getItem(STORE_ROUTE);
    } catch {
    }
    const pick = routes.find((r) => r.id === saved) || routes[0];
    els.routeSelect.value = pick.id;
    return pick;
  }
  async function applyRoute(route, opts = {}) {
    if (!connection) throw new Error("Transport is not ready");
    const wispUrl = resolveWisp(route.wisp);
    const options = { wisp: wispUrl };
    if (route.proxy && route.proxy.trim()) options.proxy = route.proxy.trim();
    const transportUrl = ORIGIN + BASE + "libcurl/index.mjs";
    if (!opts.quiet) setChip(els.chipRoute, "warn", "Route: connecting\u2026");
    await connection.setTransport(transportUrl, [options]);
    currentRoute = route;
    await saveActiveRoute(route, wispUrl, options.proxy || "");
    els.routeInfo.textContent = "Wisp: " + wispUrl + (options.proxy ? " \xB7 Proxy: " + options.proxy : "");
    if (els.customWisp) els.customWisp.value = route.wisp === "/wisp/" || route.wisp === "auto" ? "" : route.wisp;
    if (els.customProxy) els.customProxy.value = route.proxy || "";
    setChip(els.chipRoute, "ok", "Route: " + route.name);
    els.chipRoute.title = "Wisp: " + wispUrl;
    if (opts.checkIp !== false) refreshIp();
  }
  function proxiedFetch(url, timeoutMs = 2e4) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    return fetch(buildProxyHref(url), { signal: controller.signal, cache: "no-store", credentials: "omit" }).finally(
      () => clearTimeout(timer)
    );
  }
  var directIpCache;
  async function directIp() {
    if (directIpCache !== void 0) return directIpCache;
    try {
      const res = await fetch("https://api.ipify.org?format=json", { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      directIpCache = data.ip || null;
    } catch {
      directIpCache = null;
    }
    return directIpCache;
  }
  async function refreshIp() {
    setChip(els.chipIp, "warn", "Exit IP: checking\u2026");
    try {
      const res = await proxiedFetch("https://api.ipify.org?format=json", 15e3);
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      if (!data || !data.ip) throw new Error("No IP in reply");
      setChip(els.chipIp, "ok", "Exit IP: " + data.ip);
      return data.ip;
    } catch {
      setChip(els.chipIp, "bad", "Exit IP: unavailable");
      return null;
    }
  }
  var checks = [
    {
      id: "sw",
      label: "Service worker controls this page",
      run: async () => {
        if (navigator.serviceWorker.controller) return { state: "ok", detail: "Active at scope " + BASE };
        return { state: "bad", detail: "Not controlling yet. Reload the page once." };
      }
    },
    {
      id: "transport",
      label: "Stratos transport loaded",
      run: async () => {
        if (!connection) return { state: "bad", detail: "Transport is not ready" };
        try {
          const name = await connection.getTransport();
          if (!name) return { state: "warn", detail: "No transport set yet" };
          return { state: "ok", detail: String(name).replace(location.origin, "") };
        } catch (err) {
          return { state: "bad", detail: err.message || String(err) };
        }
      }
    },
    {
      id: "fetch",
      label: "Engine fetch (example.com)",
      run: async () => {
        try {
          const res = await proxiedFetch("https://example.com/", 2e4);
          return res.status === 200 ? { state: "ok", detail: "HTTP 200" } : { state: "warn", detail: "HTTP " + res.status };
        } catch {
          return { state: "warn", detail: "Request failed or timed out" };
        }
      }
    },
    {
      id: "ip",
      label: "Exit IP through the proxy",
      run: async () => {
        const ip = await refreshIp();
        if (!ip) return { state: "bad", detail: "Could not read the exit IP" };
        let extra = "";
        const direct = await directIp();
        if (direct) extra = " (direct: " + direct + (direct === ip ? ", same" : ", different") + ")";
        return { state: "ok", detail: ip + extra };
      }
    },
    {
      id: "recaptcha",
      label: "reCAPTCHA script loads via the engine",
      run: async () => {
        try {
          const res = await proxiedFetch("https://www.google.com/recaptcha/api.js", 25e3);
          const text = await res.text();
          if (res.ok && /recaptcha/i.test(text)) return { state: "ok", detail: "HTTP " + res.status };
          return { state: "warn", detail: "HTTP " + res.status };
        } catch {
          return { state: "warn", detail: "Timed out or blocked" };
        }
      }
    },
    {
      id: "hcaptcha",
      label: "hCaptcha script loads via the engine",
      run: async () => {
        try {
          const res = await proxiedFetch("https://js.hcaptcha.com/1/api.js", 25e3);
          const text = await res.text();
          if (res.ok && /hcaptcha/i.test(text)) return { state: "ok", detail: "HTTP " + res.status };
          return { state: "warn", detail: "HTTP " + res.status + " (exit IP may be blocked)" };
        } catch {
          return { state: "warn", detail: "Timed out or blocked (exit IP may be flagged)" };
        }
      }
    }
  ];
  function renderTestRows() {
    els.testList.innerHTML = "";
    for (const check of checks) {
      const li = document.createElement("li");
      li.className = "test";
      li.id = "test-" + check.id;
      li.innerHTML = '<i></i><div><div class="name"></div><div class="detail">Not run yet</div></div>';
      li.querySelector(".name").textContent = check.label;
      els.testList.appendChild(li);
    }
  }
  function updateTestRow(id, state, detail) {
    const li = document.getElementById("test-" + id);
    if (!li) return;
    li.className = "test " + state;
    const d = li.querySelector(".detail");
    if (d) d.textContent = detail || "";
  }
  async function runChecks() {
    if (testsRunning) {
      testsRerun = true;
      return;
    }
    testsRunning = true;
    els.btnRunTests.disabled = true;
    let passed = 0;
    try {
      for (const check of checks) {
        updateTestRow(check.id, "", "Running\u2026");
        let result;
        try {
          result = await check.run();
        } catch (err) {
          result = { state: "bad", detail: err && err.message || String(err) };
        }
        if (result.state === "ok") passed++;
        updateTestRow(check.id, result.state, result.detail);
      }
      els.testSummary.textContent = passed + " of " + checks.length + " checks passed.";
    } finally {
      testsRunning = false;
      els.btnRunTests.disabled = false;
      if (testsRerun) {
        testsRerun = false;
        void runChecks();
      }
    }
  }
  function updateCurrentLabel() {
    if (!currentTarget) {
      els.currentUrl.textContent = "No page open yet";
      return;
    }
    try {
      const u = new URL(currentTarget);
      els.currentUrl.textContent = u.hostname + (u.pathname !== "/" ? u.pathname : "");
    } catch {
      els.currentUrl.textContent = currentTarget;
    }
  }
  function showStage() {
    if (els.emptyState) els.emptyState.hidden = true;
    els.stage.classList.add("active");
  }
  function resolveTarget(raw) {
    const value = String(raw || "").trim();
    if (!value) return null;
    if (/^https?:\/\//i.test(value)) {
      try {
        return new URL(value).href;
      } catch {
        return null;
      }
    }
    if (/^[\w-]+(\.[\w-]+)+(:\d+)?([/?#:].*)?$/.test(value)) return "https://" + value;
    if (/^localhost(:\d+)?([/?#].*)?$/i.test(value)) return "http://" + value;
    return searchUrlFor(value);
  }
  function go(raw) {
    const finalTarget = resolveTarget(raw);
    if (!finalTarget) return;
    currentTarget = finalTarget;
    els.searchInput.value = finalTarget;
    updateCurrentLabel();
    showStage();
    try {
      els.frame.src = buildProxyHref(finalTarget);
    } catch (err) {
      showToast("Could not open that address", "bad");
    }
  }
  function openFullTab(raw) {
    const finalTarget = raw ? resolveTarget(raw) : currentTarget || resolveTarget(els.searchInput.value);
    if (!finalTarget) return;
    const win = window.open(buildProxyHref(finalTarget), "_blank");
    if (!win) showToast("The browser blocked the new tab. Allow pop-ups for this site.", "bad");
  }
  function frameCall(method) {
    try {
      const win = els.frame.contentWindow;
      if (!win) return;
      if (method === "back") win.history.back();
      else if (method === "forward") win.history.forward();
      else win.location.reload();
    } catch {
    }
  }
  async function ensureServiceWorker() {
    if (!("serviceWorker" in navigator)) return false;
    try {
      const existing = await navigator.serviceWorker.getRegistration(BASE);
      const reg = existing || await navigator.serviceWorker.register(BASE + "sw.js", { scope: BASE });
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise((resolve) => {
          let timer;
          const done = () => {
            clearTimeout(timer);
            navigator.serviceWorker.removeEventListener("controllerchange", done);
            resolve();
          };
          timer = setTimeout(done, 3500);
          navigator.serviceWorker.addEventListener("controllerchange", done);
        });
      }
      if (navigator.serviceWorker.controller && reg.active) await new Promise((r) => setTimeout(r, 100));
      return Boolean(navigator.serviceWorker.controller);
    } catch (err) {
      console.error("Stratos: service worker registration failed", err);
      return false;
    }
  }
  function renderQuickLinks() {
    for (const container of [els.quickLinks, els.heroLinks]) {
      if (!container) continue;
      container.innerHTML = "";
      for (const link of QUICK_LINKS) {
        if (container === els.heroLinks && link.fullTab) continue;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = link.name;
        btn.addEventListener("click", () => {
          if (link.fullTab) {
            els.searchInput.value = link.url;
            currentTarget = link.url;
            updateCurrentLabel();
            showStage();
            try {
              els.frame.src = buildProxyHref(link.url);
            } catch {
            }
            openFullTab(link.url);
          } else {
            go(link.url);
          }
        });
        container.appendChild(btn);
      }
    }
  }
  function bindEvents() {
    els.searchForm.addEventListener("submit", (event) => {
      event.preventDefault();
      go(els.searchInput.value);
    });
    try {
      if (els.schemeSelect) els.schemeSelect.value = currentScheme();
    } catch {
    }
    if (els.schemeSelect) {
      els.schemeSelect.addEventListener("change", () => {
        try {
          localStorage.setItem(STORE_SCHEME, els.schemeSelect.value);
        } catch {
        }
      });
    }
    els.btnBack.addEventListener("click", () => frameCall("back"));
    els.btnForward.addEventListener("click", () => frameCall("forward"));
    els.btnReload.addEventListener("click", () => frameCall("reload"));
    els.btnFullTab.addEventListener("click", () => openFullTab());
    els.searchInput.addEventListener("focus", () => els.searchInput.select());
    els.frame.addEventListener("load", () => {
      try {
        const href = els.frame.contentWindow.location.href;
        const decoded = fromProxyUrl(href, BASE);
        if (decoded) {
          currentTarget = decoded;
          if (document.activeElement !== els.searchInput) els.searchInput.value = decoded;
          updateCurrentLabel();
        }
      } catch {
      }
    });
    els.routeSelect.addEventListener("change", async () => {
      const route = routes.find((r) => r.id === els.routeSelect.value);
      if (!route) return;
      try {
        await applyRoute(route);
        await refreshIp();
        runChecks();
      } catch (err) {
        setChip(els.chipRoute, "bad", "Route: failed");
        els.routeInfo.textContent = "Could not connect this route: " + (err.message || err);
      }
    });
    els.btnNewIp.addEventListener("click", async () => {
      if (!currentRoute) return;
      try {
        setChip(els.chipRoute, "warn", "Route: new connection\u2026");
        await applyRoute(currentRoute);
        await refreshIp();
        runChecks();
      } catch {
        setChip(els.chipRoute, "bad", "Route: failed");
      }
    });
    els.btnCheckIp.addEventListener("click", () => refreshIp());
    els.btnRunTests.addEventListener("click", () => runChecks());
    els.btnApplyCustom.addEventListener("click", async () => {
      const wisp = els.customWisp.value.trim() || "/wisp/";
      const proxy = els.customProxy.value.trim();
      let resolved = "";
      try {
        resolved = resolveWisp(wisp);
      } catch (err) {
        els.routeInfo.textContent = err.message || String(err);
        setChip(els.chipRoute, "bad", "Route: bad Wisp URL");
        return;
      }
      const route = { id: "custom", name: "Custom route", wisp, proxy };
      try {
        localStorage.setItem(STORE_CUSTOM, JSON.stringify(route));
      } catch {
      }
      const index = routes.findIndex((r) => r.id === "custom");
      if (index >= 0) {
        routes[index] = route;
        const option = Array.from(els.routeSelect.options).find((o) => o.value === "custom");
        if (option) option.textContent = route.name;
      } else {
        routes.push(route);
        const option = document.createElement("option");
        option.value = route.id;
        option.textContent = route.name;
        els.routeSelect.appendChild(option);
      }
      els.routeSelect.value = "custom";
      try {
        await applyRoute(route);
        await refreshIp();
        runChecks();
      } catch (err) {
        setChip(els.chipRoute, "bad", "Route: failed");
        els.routeInfo.textContent = "Could not connect: " + (err.message || err) + " (" + resolved + ")";
      }
    });
  }
  async function verifyProxy() {
    try {
      const res = await proxiedFetch("https://example.com/", 12e3);
      return res.status === 200;
    } catch {
      return false;
    }
  }
  async function boot() {
    renderQuickLinks();
    renderTestRows();
    bindEvents();
    updateCurrentLabel();
    const params = new URLSearchParams(location.search);
    const initialRoute = await loadRoutes();
    const BareMux = window.BareMux;
    if (!BareMux || !BareMux.BareMuxConnection) throw new Error("The transport library did not load");
    connection = new BareMux.BareMuxConnection(ORIGIN + BASE + "baremux/worker.js");
    try {
      await applyRoute(initialRoute, { checkIp: false });
    } catch (err) {
      setChip(els.chipRoute, "bad", "Route: failed");
      els.routeInfo.textContent = "Could not connect the route: " + (err.message || err);
    }
    const swReady = await ensureServiceWorker();
    setChip(els.chipSw, swReady ? "ok" : "bad", swReady ? "Engine active" : "Engine needs a reload");
    if (!swReady) {
      let reloaded = false;
      try {
        reloaded = sessionStorage.getItem("stratos.reloaded") === "1";
      } catch {
      }
      if (!reloaded) {
        try {
          sessionStorage.setItem("stratos.reloaded", "1");
        } catch {
        }
        setTimeout(() => location.reload(), 400);
        return;
      }
    }
    if (swReady) {
      const ok = await verifyProxy();
      if (!ok && currentRoute) {
        const backup = routes.find((r) => r.id !== currentRoute.id && /^wss:\/\//i.test(r.wisp));
        if (backup) {
          try {
            await applyRoute(backup, { quiet: true });
            const ok2 = await verifyProxy();
            if (ok2) {
              els.routeSelect.value = backup.id;
              els.routeInfo.textContent = "Default Wisp did not answer. Using backup: " + resolveWisp(backup.wisp);
              showToast("Switched to the backup Wisp server", "warn");
            }
          } catch {
          }
        }
      }
    }
    els.searchInput.disabled = false;
    if (els.btnSearch) els.btnSearch.disabled = false;
    const startUrl = params.get("url");
    if (startUrl) go(startUrl);
    runChecks();
  }
  boot().catch((err) => {
    console.error("Stratos: boot failed", err);
    if (els.routeInfo) els.routeInfo.textContent = "Stratos failed to start: " + (err && err.message || err);
    setChip(els.chipRoute, "bad", "Engine failed");
  });
})();
