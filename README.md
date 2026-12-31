<h1 align="center">CROW</h1>

<p align="center">
  <img src="assets/crow.png" width="120" alt="Crow Logo" />
</p>

<p align="center">
  A modern, lightweight web proxy.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/status-in_development-white?style=flat-square" />
  <img src="https://img.shields.io/badge/license-BSL--1.0-white?style=flat-square" />
</p>

## About

Crow is a modern web proxy focused on simplicity, performance, and a clean browsing experience.

It uses a server-side rewriter and an injected browser runtime. There is no service worker, no external tunnel, and no build step. Crow runs on plain Node.js with zero dependencies. The optional Stratos option in the tester is a separate project and is **not part of Crow** (see below).

## Features

- **Path-mirroring URLs** — `/p/<scheme>/<host>/<path>` keeps relative links, redirects, and `srcset` working natively.
- **HTML rewriter** — tokenizes pages and rewrites URL attributes, `srcset`, inline styles, `<style>` blocks, `<base>`, meta refresh, `srcdoc`, and import maps. CSP meta tags and SRI `integrity` attributes are removed because rewritten pages cannot match origin policies or hashes.
- **CSS rewriter** — rewrites `url()`, `@import`, and `image-set()` in linked and inline styles.
- **JavaScript support** — rewrites static imports, re-exports, and dynamic `import()` specifiers, and handles bare specifiers through rewritten import maps.
- **Client runtime** — hooks `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `Worker`, `SharedWorker`, `importScripts`, `navigator.sendBeacon`, `history.pushState`/`replaceState`, `window.open`, the `URL` constructor, `document.baseURI`, URL attribute setters, and DOM mutations. Workers get their own runtime.
- **Per-site isolation** — `localStorage` and `sessionStorage` are namespaced per site, and cookies are scoped per site in the browser plus kept in a server-side jar for HTTP and WebSocket requests.
- **Streaming** — binary responses (images, media, fonts, range requests) and server-sent events stream directly without buffering.
- **WebSockets** — raw tunnel for `ws://` and `wss://` with cookies from the session jar.
- **Redirects** — redirects are passed back to the browser with rewritten `Location` headers, so the address bar stays accurate for relative links.
- **Charset aware** — pages in other encodings are decoded and served as UTF-8.

## Quick start

Requires Node.js 20 or newer.

```bash
npm start
# or: node server.js
```

Then open the proxy tester: <http://127.0.0.1:3001/demo.html>

Enter any link or pick a demo site.

> **Stratos is separate from Crow.** The tester's **Proxy** picker also offers **Stratos**, a different proxy made by another author. It is **not part of Crow**, and its code, behavior and bugs are not Crow's. It is copied unchanged from the author's bundle into `vendor/stratos/` and served at `/stratos/`; it uses its own service worker and a Wisp tunnel, so it needs localhost or HTTPS.

You can also open a page directly:

```
http://127.0.0.1:3001/p/https/example.com/
```

Optional environment variables:

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3001` | Port for the Crow server |
| `HOST` | `127.0.0.1` | Bind address. Keep it on loopback; Crow is not meant to be exposed publicly. |
| `CROW_TIMEOUT_MS` | `30000` | Upstream response header timeout |

## Project layout

```
server.js                 HTTP server, routing, static files, WebSocket upgrades
src/
  config.js               Constants and environment settings
  urls.js                 Proxy URL parsing, rewriting, entry normalization
  cookies.js              Cookie jar, sessions, Set-Cookie mirroring
  headers.js              Request/response header filtering and rewriting
  charset.js              Charset detection and UTF-8 output
  proxy.js                Upstream fetch, stream/rewrite dispatch, error pages
  websocket.js            WebSocket tunnel
  rewrite/
    html.js               HTML tokenizer and rewriter
    css.js                CSS rewriter
    js.js                 JavaScript module specifier rewriter
    importmap.js          Import map rewriter
public/
  crow.client.js          In-page runtime hooks
  crow.worker.js          Worker runtime hooks
vendor/
  stratos/                Stratos bundle (separate project, NOT part of Crow; unmodified), served at /stratos/
demo.html                 Proxy tester page
assets/js/                Tester JavaScript (demo.js, demo-links.js, demo-url.js)
index.html                Landing page
```

## How it works

1. A proxied URL mirrors the target path: `/p/https/example.com/path?query`.
2. The server fetches the upstream resource with browser headers, session cookies, and rewritten `Origin`/`Referer` headers.
3. HTML, CSS, and JavaScript are rewritten so every URL points back through Crow. HTML pages get the runtime injected as their first script.
4. The runtime makes requests created by page scripts go through the same proxy path.
5. Root-relative requests that miss the `/p/` prefix are resolved with the `Referer` header. Navigations redirect to the canonical proxy URL; subresources are proxied directly.

## Known limitations

- **Script `location` assignments** such as `location.href = "https://other.site"` cannot be intercepted by the runtime. Root-relative assignments are caught by the server fallback, but absolute navigations leave the proxy.
- **Framebusters** (for example `top.location = ...`) are blocked in the tester iframe by the sandbox attribute. Use "Open in new tab" for sites that refuse framing.
- **Cross-origin messages** see the proxy origin instead of the original origin. `postMessage` origin checks are not emulated.
- **Service workers** are disabled for pages loaded through Crow's `/p/` proxy, because a site worker registered on the proxy origin would bypass rewriting. Stratos is separate and uses its own service worker; that worker only controls `/stratos/`.
- **Origin policies are not enforced.** CSP, COOP/COEP, CORP, HSTS, and similar headers are stripped so rewritten pages can work. Treat proxied pages as less isolated than normal browser tabs.
- **Cookies are host-scoped.** Crow's cookie jar treats every cookie as host-only, so a cookie set with a parent `Domain` applies only to the exact host that set it. Cookies set by page scripts with `document.cookie` reach the site on HTTP requests, but not on WebSocket handshakes, and the Cookie Store API (`cookieStore`) is not virtualized.
- **Sessions are in memory.** Restarting Crow clears server-side cookies.
- Crow has no authentication. It is a local development and testing tool.

## License

See [LICENSE](LICENSE) for details.

The Stratos bundle in `vendor/stratos/` is separate third-party code, not part of Crow. It keeps its own licenses and notices (its README lists the Mercury Workshop components it includes), and Crow's license does not apply to it.
