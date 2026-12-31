/* Crow proxy tester UI. */
(function () {
  'use strict';

  var Url = window.CrowDemoUrl;
  var LINKS = window.CROW_DEMO_LINKS || [];
  if (!Url) return;

  // The tester is served by the Crow server; proxy URLs are built on its origin.
  var PROXY_ORIGIN = location.origin;
  var SERVED_BY_CROW = location.protocol === 'http:' || location.protocol === 'https:';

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

  var currentProxyUrl = null;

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
    var proxyUrl = Url.buildProxyUrl(PROXY_ORIGIN, normalized);
    if (!proxyUrl) {
      setStatus('Crow could not build a proxy URL for that link.', 'error');
      return false;
    }

    currentProxyUrl = proxyUrl;
    input.value = normalized;
    currentEl.textContent = normalized;
    currentEl.title = normalized;
    openNew.href = proxyUrl;
    emptyEl.hidden = true;
    viewer.hidden = false;
    setStatus('Loading ' + normalized + ' through Crow…', 'loading');
    frame.src = proxyUrl;

    // Keep the tester URL shareable: /demo.html?url=https://example.com
    try {
      var next = new URL(location.href);
      next.searchParams.set('url', normalized);
      history.replaceState(null, '', next.href);
    } catch (e) {}

    return true;
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    load(input.value);
  });

  frame.addEventListener('load', function () {
    if (!currentProxyUrl) return;
    setStatus('Loaded in the frame. If the page is blank, the site may block embedding: use "Open in new tab".', 'ok');
  });

  reloadBtn.addEventListener('click', function () {
    if (!currentProxyUrl) return;
    setStatus('Reloading ' + currentEl.textContent + '…', 'loading');
    try {
      frame.contentWindow.location.reload();
    } catch (e) {
      frame.src = currentProxyUrl;
    }
  });

  renderLinks();

  // Deep link support: /demo.html?url=https://example.com
  var params = new URLSearchParams(location.search);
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
    getCurrentUrl: function () { return currentProxyUrl; }
  };
})();
