STRATOS ENGINE
==============

This folder is the Stratos browser engine. Open /stratos/ in a browser.

Files:
- index.html, stratos.css, assets/logo.svg : search page and interface
- app.js       : home page logic (search, routes, checks)
- sw.js        : service worker that fetches and rewrites sites
- runtime.js   : in-page shim (cookies, fetch, location, history, DOM)
- baremux/     : message layer between the page and the service worker
- libcurl/     : transport library (WebAssembly, talks to Wisp)
- routes.json  : Wisp routes (default "/wisp/" and a public backup)

How it works:
1. The service worker owns the /stratos/ scope.
2. A proxied address looks like /stratos/https%3A%2F%2Fexample.com%2F.
3. The service worker fetches the real site through the Wisp route, then
   rewrites HTML, CSS, JavaScript and JSON with the Stratos rewriters.
4. runtime.js makes location, cookies, fetch, XHR, history and DOM links
   look like the real site inside the page.

Routes:
- Direct (this server): uses /wisp/ on this site. Needs a Wisp server at /wisp/.
- Backup (public Wisp): wss://wisp.mercurywork.shop/
If the direct route fails, the home page switches to the backup route.

Notes:
- Service workers need HTTPS. Use https://.
- No special headers (COOP/COEP) are needed.
- Sign-in pages, captchas and payment pages work best with "Full tab".
- Some heavy single-page apps that build URLs in Web Workers or eval()
  may not work fully. This is a limit of in-page rewriting.
- Browser limits: proxied pages share one browser origin (this site). They
  share storage on this origin. Do not open sites you do not trust with the
  storage of this site (for example, while you are signed in to other sites
  through Stratos). Sign in only to sites you trust.
- Default search engine: Bing. Google and DuckDuckGo are in the dropdown.
  Google and some other engines often block datacenter exit IPs with captchas.

Install (from the zip package):
1. Extract the zip:   unzip stratos-deploy.zip -d ~/stratos-install
2. Check first:       sudo bash ~/stratos-install/deploy.sh --dry-run
3. Install:           sudo bash ~/stratos-install/deploy.sh
The script finds the web root from the server config (read-only). If it
cannot, add --root /your/site/folder. It only adds the /stratos/ folder and
does not edit server config. Open https://<your-site>/stratos/ after install.
Do not share your SSH password.

Installed by deploy.sh. Only this /stratos/ folder was added.
