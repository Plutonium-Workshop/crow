/* Crow browser UI. */
(function () {
  'use strict';

  var Url = window.CrowDemoUrl;
  var LINKS = window.CROW_DEMO_LINKS || [];
  if (!Url) return;

  // The page is served by the Crow server; proxy URLs are built on its origin.
  var PROXY_ORIGIN = location.origin;
  var SERVED_BY_CROW = location.protocol === 'http:' || location.protocol === 'https:';
  var ENGINE_KEY = 'crow.engine';
  var ENGINES = ['bing', 'google', 'ddg'];

  var form = document.getElementById('url-form');
  var input = document.getElementById('url-input');
  var engineSelect = document.getElementById('engine-select');
  var chips = document.getElementById('demo-links');
  var statusEl = document.getElementById('status');
  var emptyEl = document.getElementById('viewer-empty');
  var viewer = document.getElementById('viewer');
  var frame = document.getElementById('proxy-frame');
  var currentEl = document.getElementById('viewer-current');
  var openNew = document.getElementById('open-new');
  var reloadBtn = document.getElementById('reload-frame');
  var backBtn = document.getElementById('go-back');
  var forwardBtn = document.getElementById('go-forward');
  var testList = document.getElementById('test-list');
  var runChecksBtn = document.getElementById('run-checks');
  var checkSummary = document.getElementById('check-summary');

  var currentProxyUrl = null;
  var currentTarget = null;
  var checksRunning = false;

  function setStatus(text, kind) {
    statusEl.textContent = text || '';
    statusEl.className = 'status' + (kind ? ' ' + kind : '');
  }

  function savedEngine() {
    try {
      var value = localStorage.getItem(ENGINE_KEY);
      return ENGINES.indexOf(value) !== -1 ? value : 'bing';
    } catch (e) {
      return 'bing';
    }
  }

  if (engineSelect) {
    engineSelect.value = savedEngine();
    engineSelect.addEventListener('change', function () {
      try { localStorage.setItem(ENGINE_KEY, engineSelect.value); } catch (e) {}
    });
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

  // Keep the page URL shareable: /demo.html?url=https://example.com
  function syncLocation(target) {
    try {
      var next = new URL(location.href);
      if (target) next.searchParams.set('url', target);
      else next.searchParams.delete('url');
      next.searchParams.delete('error');
      next.searchParams.delete('q');
      history.replaceState(null, '', next.href);
    } catch (e) {}
  }

  function load(raw) {
    if (!SERVED_BY_CROW) {
      setStatus('Open this page from the Crow server: run "npm start" and visit http://127.0.0.1:3001/demo.html', 'error');
      return false;
    }
    var engine = engineSelect ? engineSelect.value : 'bing';
    var resolved = Url.resolveInput(raw, engine);
    if (!resolved) {
      setStatus('Enter a valid http(s) link or search words, for example https://example.com', 'error');
      input.focus();
      return false;
    }
    var proxyUrl = Url.buildProxyUrl(PROXY_ORIGIN, resolved.url);
    if (!proxyUrl) {
      setStatus('Crow could not build a proxy URL for that link.', 'error');
      return false;
    }
    currentProxyUrl = proxyUrl;
    currentTarget = resolved.url;
    input.value = resolved.kind === 'search' ? String(raw).trim() : resolved.url;
    currentEl.textContent = resolved.url;
    currentEl.title = resolved.url;
    openNew.href = proxyUrl;
    emptyEl.hidden = true;
    viewer.hidden = false;
    syncLocation(resolved.url);
    setStatus(resolved.kind === 'search'
      ? 'Searching for "' + input.value + '" through Crow…'
      : 'Loading ' + resolved.url + ' through Crow…', 'loading');
    frame.src = proxyUrl;
    return true;
  }

  // A page inside the frame navigated: keep the address label, Full tab link and page URL in sync.
  function syncFromFrame(href) {
    var u;
    try { u = new URL(href); } catch (e) { return; }
    if (u.origin !== PROXY_ORIGIN) return;
    var site = Url.fromProxyUrl(u.href);
    if (!site) return;
    currentTarget = site;
    currentEl.textContent = site;
    currentEl.title = site;
    openNew.href = u.href;
    syncLocation(site);
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    load(input.value);
  });

  frame.addEventListener('load', function () {
    if (!currentProxyUrl) return;
    var href = '';
    try { href = frame.contentWindow.location.href; } catch (e) {}
    if (!href || href === 'about:blank') return;
    syncFromFrame(href);
    try {
      var doc = frame.contentDocument;
      if (doc && / · Crow$/.test(doc.title || '')) {
        setStatus('Crow could not load that page. The frame shows the error.', 'error');
        return;
      }
    } catch (e) {}
    setStatus('Loaded ' + (currentTarget || currentEl.textContent) + ' in the frame. If the page is blank, the site may block embedding: use "Full tab".', 'ok');
  });

  backBtn.addEventListener('click', function () {
    try { frame.contentWindow.history.back(); } catch (e) {}
  });

  forwardBtn.addEventListener('click', function () {
    try { frame.contentWindow.history.forward(); } catch (e) {}
  });

  reloadBtn.addEventListener('click', function () {
    if (!currentProxyUrl) return;
    setStatus('Reloading ' + (currentTarget || currentEl.textContent) + '…', 'loading');
    try {
      frame.contentWindow.location.reload();
    } catch (e) {
      frame.src = currentProxyUrl;
    }
  });

  // ------------------------------------------------------------------ checks

  function proxiedFetch(path, timeoutMs) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, timeoutMs || 15000);
    return fetch(PROXY_ORIGIN + path, { signal: controller.signal, cache: 'no-store', credentials: 'same-origin' })
      .then(function (res) {
        clearTimeout(timer);
        return res;
      }, function (err) {
        clearTimeout(timer);
        throw err;
      });
  }

  var CHECKS = [
    {
      id: 'fetch',
      label: 'Server proxy loads example.com',
      run: function () {
        return proxiedFetch('/p/https/example.com/').then(function (res) {
          if (!res.ok) return { state: 'warn', detail: 'HTTP ' + res.status };
          return res.text().then(function (text) {
            return /Example Domain/i.test(text)
              ? { state: 'ok', detail: 'HTTP ' + res.status }
              : { state: 'warn', detail: 'HTTP ' + res.status + ', unexpected page' };
          });
        }).catch(function () {
          return { state: 'bad', detail: 'Request failed' };
        });
      }
    },
    {
      id: 'ip',
      label: 'Exit IP seen by sites',
      run: function () {
        return proxiedFetch('/p/https/api.ipify.org/?format=json').then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.json();
        }).then(function (data) {
          if (!data || !data.ip) throw new Error('No IP in reply');
          return { state: 'ok', detail: data.ip + ' (this machine)' };
        }).catch(function () {
          return { state: 'warn', detail: 'Could not read the exit IP' };
        });
      }
    },
    {
      id: 'recaptcha',
      label: 'reCAPTCHA script loads',
      run: function () {
        return proxiedFetch('/p/https/www.google.com/recaptcha/api.js', 20000).then(function (res) {
          return res.text().then(function (text) {
            if (res.ok && /recaptcha/i.test(text)) return { state: 'ok', detail: 'HTTP ' + res.status };
            return { state: 'warn', detail: 'HTTP ' + res.status };
          });
        }).catch(function () {
          return { state: 'warn', detail: 'Timed out or blocked' };
        });
      }
    },
    {
      id: 'hcaptcha',
      label: 'hCaptcha script loads',
      run: function () {
        return proxiedFetch('/p/https/js.hcaptcha.com/1/api.js', 20000).then(function (res) {
          return res.text().then(function (text) {
            if (res.ok && /hcaptcha/i.test(text)) return { state: 'ok', detail: 'HTTP ' + res.status };
            return { state: 'warn', detail: 'HTTP ' + res.status };
          });
        }).catch(function () {
          return { state: 'warn', detail: 'Timed out or blocked' };
        });
      }
    }
  ];

  function renderChecks() {
    if (!testList) return;
    testList.innerHTML = '';
    CHECKS.forEach(function (check) {
      var li = document.createElement('li');
      li.className = 'test';
      li.id = 'test-' + check.id;
      var dot = document.createElement('i');
      var body = document.createElement('div');
      var name = document.createElement('div');
      name.className = 'name';
      name.textContent = check.label;
      var detail = document.createElement('div');
      detail.className = 'detail';
      detail.textContent = 'Not run yet';
      body.appendChild(name);
      body.appendChild(detail);
      li.appendChild(dot);
      li.appendChild(body);
      testList.appendChild(li);
    });
  }

  function updateCheck(id, state, detail) {
    var li = document.getElementById('test-' + id);
    if (!li) return;
    li.className = 'test' + (state ? ' ' + state : '');
    var d = li.querySelector('.detail');
    if (d) d.textContent = detail || '';
  }

  function runChecks() {
    if (checksRunning) return;
    checksRunning = true;
    if (runChecksBtn) runChecksBtn.disabled = true;
    var passed = 0;
    var index = 0;
    function next() {
      if (index >= CHECKS.length) {
        checksRunning = false;
        if (runChecksBtn) runChecksBtn.disabled = false;
        if (checkSummary) checkSummary.textContent = passed + ' of ' + CHECKS.length + ' checks passed.';
        return;
      }
      var check = CHECKS[index++];
      updateCheck(check.id, '', 'Running…');
      Promise.resolve().then(check.run).then(function (result) {
        if (result && result.state === 'ok') passed += 1;
        updateCheck(check.id, result && result.state, result && result.detail);
      }, function (err) {
        updateCheck(check.id, 'bad', (err && err.message) || String(err));
      }).then(next);
    }
    next();
  }

  if (runChecksBtn) runChecksBtn.addEventListener('click', runChecks);

  renderLinks();
  renderChecks();

  // Deep link support: /demo.html?url=https://example.com or ?q=search+words
  var params = new URLSearchParams(location.search);
  var initial = params.get('url') || params.get('q');
  if (initial) {
    input.value = initial;
    load(initial);
  } else if (params.get('error') === 'invalid') {
    setStatus('That link was not valid. Enter an http(s) URL or search words.', 'error');
  } else if (!SERVED_BY_CROW) {
    setStatus('Open this page from the Crow server: run "npm start" and visit http://127.0.0.1:3001/demo.html', 'error');
  }

  if (SERVED_BY_CROW) runChecks();

  window.CrowDemo = {
    load: load,
    resolveInput: function (raw) { return Url.resolveInput(raw, engineSelect ? engineSelect.value : 'bing'); },
    getProxyOrigin: function () { return PROXY_ORIGIN; },
    getCurrentUrl: function () { return currentProxyUrl; },
    getCurrentTarget: function () { return currentTarget; },
    runChecks: runChecks
  };
})();
