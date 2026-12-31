/* Crow proxy tester UI. */
(function () {
  'use strict';

  var Url = window.CrowDemoUrl;
  var LINKS = window.CROW_DEMO_LINKS || [];
  if (!Url) return;

  // The tester is served by the Crow server; proxy URLs are built on its origin.
  var PROXY_ORIGIN = location.origin;
  var SERVED_BY_CROW = location.protocol === 'http:' || location.protocol === 'https:';
  var STRATOS_BASE = '/stratos/';
  var STRATOS_TIMEOUT_MS = 30000;

  var form = document.getElementById('url-form');
  var input = document.getElementById('url-input');
  var chips = document.getElementById('demo-links');
  var statusEl = document.getElementById('status');
  var emptyEl = document.getElementById('viewer-empty');
  var viewer = document.getElementById('viewer');
  var frame = document.getElementById('proxy-frame');
  var currentEl = document.getElementById('viewer-current');
  var openNew = document.getElementById('open-new');
  var reloadBtn = document.getElementById('reload-frame');
  var proxyPick = document.getElementById('proxy-pick');
  var proxyNote = document.getElementById('proxy-note');
  var proxyButtons = proxyPick ? Array.prototype.slice.call(proxyPick.querySelectorAll('[data-proxy]')) : [];

  var currentProxyUrl = null;
  var currentProxy = 'crow';
  var loadSeq = 0;
  var stratosHelper = null;
  var stratosReady = null;

  function setStatus(text, kind) {
    statusEl.textContent = text || '';
    statusEl.className = 'status' + (kind ? ' ' + kind : '');
  }

  function renderLinks() {
    LINKS.forEach(function (item) {
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'chip';
      button.title = item.url;
      var name = document.createElement('span');
      name.textContent = item.name;
      var note = document.createElement('small');
      note.textContent = item.note || item.url;
      button.appendChild(name);
      button.appendChild(note);
      button.addEventListener('click', function () {
        input.value = item.url;
        load(item.url);
      });
      chips.appendChild(button);
    });
  }

  function renderProxy() {
    proxyButtons.forEach(function (button) {
      button.setAttribute('aria-pressed', button.getAttribute('data-proxy') === currentProxy ? 'true' : 'false');
    });
    if (proxyNote) proxyNote.hidden = currentProxy !== 'stratos';
  }

  // Keep the tester URL shareable: /demo.html?url=https://example.com&proxy=stratos
  function syncLocation(target) {
    try {
      var next = new URL(location.href);
      if (target) next.searchParams.set('url', target);
      if (currentProxy === 'stratos') next.searchParams.set('proxy', 'stratos');
      else next.searchParams.delete('proxy');
      history.replaceState(null, '', next.href);
    } catch (e) {}
  }

  // --- Stratos (friend's proxy, served unchanged from /stratos/) ---
  // Its service worker answers /stratos/<encoded URL>, but the engine only starts
  // from its own page: that page registers the worker and opens the Wisp transport.
  // Keep that page in a hidden helper frame, then send the viewer frame to the
  // proxied address.

  function getStratosHelper() {
    if (!stratosHelper) {
      stratosHelper = document.createElement('iframe');
      stratosHelper.id = 'stratos-helper';
      stratosHelper.className = 'engine-helper';
      stratosHelper.title = 'Stratos engine helper';
      stratosHelper.setAttribute('aria-hidden', 'true');
      stratosHelper.setAttribute('tabindex', '-1');
      document.body.appendChild(stratosHelper);
    }
    return stratosHelper;
  }

  function readStratosHelper() {
    if (!stratosHelper) return null;
    try {
      var doc = stratosHelper.contentDocument;
      if (!doc) return null;
      var searchInput = doc.getElementById('search-input');
      var chipSw = doc.getElementById('chip-sw');
      var chipRoute = doc.getElementById('chip-route');
      var routeInfo = doc.getElementById('route-info');
      var toast = doc.getElementById('toast');
      return {
        booted: !!(searchInput && !searchInput.disabled),
        swOk: !!(chipSw && /\bok\b/.test(chipSw.className)),
        swText: chipSw ? chipSw.textContent.trim() : '',
        routeOk: !!(chipRoute && /\bok\b/.test(chipRoute.className)),
        routeText: chipRoute ? chipRoute.textContent.trim() : '',
        info: routeInfo ? routeInfo.textContent.trim() : '',
        toast: toast ? toast.textContent.trim() : ''
      };
    } catch (e) {
      return null;
    }
  }

  function startStratos() {
    if (stratosReady) return stratosReady;
    var helper = getStratosHelper();
    stratosReady = new Promise(function (resolve) {
      var startedAt = Date.now();
      var finished = false;
      function finish(state) {
        if (finished) return;
        finished = true;
        if (!state || !state.swOk || !state.routeOk) stratosReady = null;
        resolve(state);
      }
      function poll() {
        if (finished) return;
        var state = readStratosHelper();
        if (state) {
          if (state.booted) return finish(state);
          if (/failed to start/i.test(state.info) || /failed/i.test(state.routeText)) return finish(state);
        }
        if (Date.now() - startedAt > STRATOS_TIMEOUT_MS) return finish(state);
        setTimeout(poll, 250);
      }
      helper.src = PROXY_ORIGIN + STRATOS_BASE;
      setTimeout(poll, 250);
    });
    return stratosReady;
  }

  function describeStratosFailure(state) {
    var parts = [];
    if (state) {
      if (state.info) parts.push(state.info);
      if (state.swText && !/active/i.test(state.swText)) parts.push(state.swText);
      if (state.routeText && !state.routeOk) parts.push(state.routeText);
      if (state.toast) parts.push(state.toast);
    }
    var detail = parts.length ? ' (' + parts.join('; ') + ')' : '';
    return 'Stratos did not start' + detail + '. It needs localhost or HTTPS for its service worker. Open /stratos/ to see its own status.';
  }

  function load(raw) {
    if (!SERVED_BY_CROW) {
      setStatus('Open this page from the Crow server: run "npm start" and visit http://127.0.0.1:3001/demo.html', 'error');
      return false;
    }
    var normalized = Url.normalizeInput(raw);
    if (!normalized) {
      setStatus('Enter a valid http(s) link, for example https://example.com', 'error');
      input.focus();
      return false;
    }
    var usingStratos = currentProxy === 'stratos';
    var proxyUrl = usingStratos
      ? Url.buildStratosUrl(PROXY_ORIGIN, normalized)
      : Url.buildProxyUrl(PROXY_ORIGIN, normalized);
    if (!proxyUrl) {
      setStatus((usingStratos ? 'Stratos' : 'Crow') + ' could not build a proxy URL for that link.', 'error');
      return false;
    }

    var seq = ++loadSeq;
    currentProxyUrl = proxyUrl;
    input.value = normalized;
    currentEl.textContent = normalized;
    currentEl.title = normalized;
    openNew.href = proxyUrl;
    emptyEl.hidden = true;
    viewer.hidden = false;
    syncLocation(normalized);

    if (!usingStratos) {
      setStatus('Loading ' + normalized + ' through Crow…', 'loading');
      frame.src = proxyUrl;
      return true;
    }

    if (stratosReady) {
      setStatus('Loading ' + normalized + ' through Stratos…', 'loading');
    } else {
      setStatus('Starting the Stratos engine (friend\'s proxy)…', 'loading');
    }
    startStratos().then(function (state) {
      if (seq !== loadSeq) return;
      if (!state || !state.swOk || !state.routeOk) {
        frame.src = 'about:blank';
        // Without a running engine, /stratos/<encoded> has no handler. Send new
        // tabs to Stratos's own page instead, so it can start there and load the link.
        openNew.href = PROXY_ORIGIN + STRATOS_BASE + '?url=' + encodeURIComponent(normalized);
        setStatus(describeStratosFailure(state), 'error');
        return;
      }
      setStatus('Loading ' + normalized + ' through Stratos…', 'loading');
      frame.src = proxyUrl;
    });
    return true;
  }

  function setProxy(id) {
    var next = id === 'stratos' ? 'stratos' : 'crow';
    var changed = next !== currentProxy;
    currentProxy = next;
    renderProxy();
    syncLocation(viewer.hidden ? null : currentEl.textContent || null);
    if (changed && !viewer.hidden && currentEl.textContent) {
      load(currentEl.textContent);
    }
  }

  proxyButtons.forEach(function (button) {
    button.addEventListener('click', function () {
      setProxy(button.getAttribute('data-proxy'));
    });
  });

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    load(input.value);
  });

  frame.addEventListener('load', function () {
    if (!currentProxyUrl) return;
    try {
      if (frame.contentWindow.location.href === 'about:blank') return;
    } catch (e) {}
    if (currentProxy === 'stratos') {
      setStatus('Loaded in the frame through Stratos. If the page is blank or shows an error, that comes from Stratos: open /stratos/ to see its own checks, or try "Open in new tab".', 'ok');
    } else {
      setStatus('Loaded in the frame. If the page is blank, the site may block embedding: use "Open in new tab".', 'ok');
    }
  });

  reloadBtn.addEventListener('click', function () {
    if (!currentProxyUrl) return;
    if (currentProxy === 'stratos' && !stratosReady) {
      // The engine is not running yet or its start failed: try to start it again.
      load(currentEl.textContent || input.value);
      return;
    }
    setStatus('Reloading ' + currentEl.textContent + '…', 'loading');
    try {
      frame.contentWindow.location.reload();
    } catch (e) {
      frame.src = currentProxyUrl;
    }
  });

  renderLinks();

  // Deep link support: /demo.html?url=https://example.com&proxy=stratos
  var params = new URLSearchParams(location.search);
  if (params.get('proxy') === 'stratos') currentProxy = 'stratos';
  renderProxy();

  var initial = params.get('url');
  if (initial) {
    input.value = initial;
    load(initial);
  } else if (params.get('error') === 'invalid') {
    setStatus('That link was not valid. Enter an http(s) URL, for example https://example.com', 'error');
  } else if (!SERVED_BY_CROW) {
    setStatus('Open this page from the Crow server: run "npm start" and visit http://127.0.0.1:3001/demo.html', 'error');
  }

  window.CrowDemo = {
    load: load,
    getProxyOrigin: function () { return PROXY_ORIGIN; },
    getCurrentUrl: function () { return currentProxyUrl; },
    getProxy: function () { return currentProxy; }
  };
})();
