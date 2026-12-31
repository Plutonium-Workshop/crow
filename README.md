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

Crow is a modern web proxy with a built-in search and browser page. Search the web or open any link; pick Bing, Google, or DuckDuckGo for searches.

It uses a server-side rewriter and an injected browser runtime. There is no service worker, no external tunnel, and no build step. Crow runs on plain Node.js with zero dependencies. Pages load through this machine's network, so sites see your normal exit IP; Crow has no tunnel, remote route, or exit-IP switch.

## Features

- **Search and full tab** — type search words or a link. The page has Back, Forward, Reload, and Full tab controls. Full tab opens the proxied page top-level, which works best for sign-in and captcha pages.
- **Path-mirroring URLs** — `/p/<scheme>/<host>/<path>` keeps relative links, redirects, and `srcset` working natively.
- **HTML rewriter** — tokenizes pages and rewrites URL attributes, inline event handlers, `srcset`, inline styles, `<style>` blocks, `<base>`, meta refresh, `srcdoc`, and import maps. CSP meta tags and SRI `integrity` attributes are removed because rewritten pages cannot match origin policies or hashes.
- **CSS rewriter** — rewrites `url()`, `@import`, and `image-set()` in linked and inline styles.
- **JavaScript support** — rewrites static imports, re-exports, dynamic `import()` specifiers, and handles bare specifiers through rewritten import maps. It also routes `location` reads and writes in scripts, inline handlers, and template expressions through Crow, so `location.href = "https://other.site"` stays in the proxy. Scripts that declare their own `location` binding are left untouched.
- **Client runtime** — hooks `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `Worker`, `SharedWorker`, `importScripts`, `navigator.sendBeacon`, `history.pushState`/`replaceState`, the Navigation API, `window.open`, the `URL` constructor, `document.baseURI`, `document.location`, `document.URL`/`documentURI`/`referrer`, URL attribute setters and getters, and DOM mutations. Workers get their own runtime.
- **Real-looking site addresses** — page scripts see the original site URL through `location`, `document.location`, document URL getters, link properties, and `Response.url`.
- **Per-site isolation** — `localStorage` and `sessionStorage` are namespaced per site, and cookies are scoped per site in the browser plus kept in a server-side jar for HTTP and WebSocket requests.
- **Streaming** — binary responses (images, media, fonts, range requests) and server-sent events stream directly without buffering.
- **WebSockets** — raw tunnel for `ws://` and `wss://` with cookies from the session jar, including cookies set by page scripts.
- **Redirects** — redirects are passed back to the browser with rewritten `Location` headers, so the address bar stays accurate for relative links.
- **Charset aware** — pages in other encodings are decoded and served as UTF-8.
- **Engine checks** — the page can test the proxy, the exit IP, and whether reCAPTCHA and hCaptcha scripts load.

## Quick start

Requires Node.js 20 or newer.

```bash
npm start
# or: node server.js
```

Then open Crow: <http://127.0.0.1:3001/demo.html>

Enter a link, search words, or pick a quick launch link. Use **Full tab** for sites that block frames or need sign-in.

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
    js.js                 JavaScript location and module specifier rewriter
    importmap.js          Import map rewriter
public/
  crow.client.js          In-page runtime hooks
  crow.worker.js          Worker runtime hooks
demo.html                 Crow search and browser page
assets/js/                Page JavaScript (demo.js, demo-links.js, demo-url.js)
index.html                Landing page
```

## How it works

1. A proxied URL mirrors the target path: `/p/https/example.com/path?query`.
2. The server fetches the upstream resource with browser headers, session cookies, and rewritten `Origin`/`Referer` headers.
3. HTML, CSS, and JavaScript are rewritten so every URL points back through Crow. HTML pages get the runtime injected as their first script.
4. The runtime makes requests created by page scripts go through the same proxy path and shows the original site address to page scripts.
5. Root-relative requests that miss the `/p/` prefix are resolved with the `Referer` header. Navigations redirect to the canonical proxy URL; subresources are proxied directly.
6. Cookies set by page scripts are mirrored to the server session jar, so WebSocket handshakes receive them too.

## Known limitations

- **Dynamic location access** — `location` references in normal page scripts, inline handlers, and template expressions are rewritten. Scripts that declare their own `location` binding (for example a function parameter), object shorthand `{ location }`, `this.location`, and code built at run time (for example `window["location"]` or strings passed to `eval`) are left alone and can reach the browser's real location and leave the proxy.
- **Framebusters** (for example `top.location = ...`) are blocked in the frame by the sandbox attribute. Use "Full tab" for sites that refuse framing.
- **Cross-origin messages** see the proxy origin instead of the original origin. `postMessage` origin checks are not emulated.
- **Service workers** are disabled for pages loaded through Crow, because a site worker registered on the proxy origin would bypass rewriting.
- **Origin policies are not enforced.** CSP, COOP/COEP, CORP, HSTS, and similar headers are stripped so rewritten pages can work. Treat proxied pages as less isolated than normal browser tabs.
- **Cookies are host-scoped.** Crow's cookie jar treats every cookie as host-only, so a cookie set with a parent `Domain` applies only to the exact host that set it. The Cookie Store API (`cookieStore`) is not virtualized.
- **Sessions are in memory.** Restarting Crow clears server-side session state. Cookies mirrored in the browser still reach their sites.
- Crow has no authentication. It is a local development and testing tool.

## License

See [LICENSE](LICENSE) for details.
