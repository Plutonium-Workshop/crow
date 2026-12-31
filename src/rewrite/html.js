'use strict';

const { toProxyHref, rewriteRefreshValue, cookieNamespace } = require('../urls');
const { rewriteCss } = require('./css');
const { rewriteJsSpecifiers } = require('./js');
const { rewriteImportMap } = require('./importmap');

const URL_ATTRS = new Set([
  'src', 'href', 'action', 'formaction', 'poster', 'background', 'cite', 'longdesc',
  'manifest', 'xlink:href', 'lowsrc', 'dynsrc', 'codebase',
]);

const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']);

const JS_SCRIPT_TYPES = new Set([
  '', 'module', 'text/javascript', 'application/javascript', 'application/x-javascript',
  'text/ecmascript', 'application/ecmascript', 'text/jscript', 'text/livescript',
  'text/javascript1.0', 'text/javascript1.1', 'text/javascript1.2', 'text/javascript1.3',
  'text/javascript1.4', 'text/javascript1.5',
]);

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', colon: ':', sol: '/',
  equals: '=', quest: '?', num: '#', percnt: '%', commat: '@', lpar: '(', rpar: ')',
  ast: '*', plus: '+', comma: ',', semi: ';', period: '.', excl: '!', dollar: '$',
  lowbar: '_', hyphen: '-', tilde: '~', Tab: '\t', NewLine: '\n',
};

const CSP_META = new Set(['content-security-policy', 'content-security-policy-report-only']);

function decodeEntities(s) {
  if (typeof s !== 'string' || s.indexOf('&') === -1) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    const named = NAMED_ENTITIES[body] ?? NAMED_ENTITIES[body.toLowerCase()];
    return named !== undefined ? named : match;
  });
}

function encodeAttrValue(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Parse the attributes of a start tag. `start` points just after the tag name.
function parseAttributes(src, start) {
  const attrs = [];
  const n = src.length;
  let i = start;
  while (i < n) {
    while (i < n && /\s/.test(src[i])) i += 1;
    if (i >= n) return { attrs, end: n, selfClosing: false, incomplete: true };
    const c = src[i];
    if (c === '>') return { attrs, end: i + 1, selfClosing: false };
    if (c === '/') {
      if (src[i + 1] === '>') return { attrs, end: i + 2, selfClosing: true };
      i += 1;
      continue;
    }
    const attrStart = i;
    while (i < n && !/[\s=/>]/.test(src[i])) i += 1;
    const rawName = src.slice(attrStart, i);
    if (!rawName) {
      i += 1;
      continue;
    }
    const lname = rawName.toLowerCase();
    let j = i;
    while (j < n && /\s/.test(src[j])) j += 1;
    if (src[j] === '=') {
      j += 1;
      while (j < n && /\s/.test(src[j])) j += 1;
      let value = '';
      let quote = '';
      if (src[j] === '"' || src[j] === "'") {
        quote = src[j];
        const valueStart = j + 1;
        const endQuote = src.indexOf(quote, valueStart);
        if (endQuote === -1) {
          value = src.slice(valueStart);
          i = n;
        } else {
          value = src.slice(valueStart, endQuote);
          i = endQuote + 1;
        }
      } else {
        const valueStart = j;
        while (j < n && !/[\s>]/.test(src[j])) j += 1;
        value = src.slice(valueStart, j);
        i = j;
      }
      attrs.push({ rawName, lname, hasValue: true, value, quote, raw: src.slice(attrStart, i) });
    } else {
      attrs.push({ rawName, lname, hasValue: false, value: '', quote: '', raw: src.slice(attrStart, i) });
      i = j;
    }
  }
  return { attrs, end: n, selfClosing: false, incomplete: true };
}

function rewriteSrcset(value, baseUrl) {
  let out = '';
  let i = 0;
  const n = value.length;
  while (i < n) {
    while (i < n && /[\s,]/.test(value[i])) i += 1;
    if (i >= n) break;
    const urlStart = i;
    while (i < n && !/\s/.test(value[i])) i += 1;
    let url = value.slice(urlStart, i);
    let hadTrailingComma = false;
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
      hadTrailingComma = true;
    }
    let descriptor = '';
    if (!hadTrailingComma) {
      while (i < n && /\s/.test(value[i])) i += 1;
      const dStart = i;
      let depth = 0;
      while (i < n) {
        const c = value[i];
        if (c === '(') depth += 1;
        else if (c === ')') depth = Math.max(0, depth - 1);
        else if (c === ',' && depth === 0) break;
        i += 1;
      }
      descriptor = value.slice(dStart, i).trim();
      if (i < n && value[i] === ',') i += 1;
    }
    if (!url) continue;
    const rewritten = toProxyHref(url, baseUrl);
    out += rewritten + (descriptor ? ` ${descriptor}` : '') + ', ';
  }
  return out.replace(/, $/, '');
}

function findRawEnd(html, from, lname) {
  const re = new RegExp(`</${lname}(?=[\\s/>])`, 'ig');
  re.lastIndex = from;
  const m = re.exec(html);
  if (!m) return { start: html.length, closeEnd: html.length, closeRaw: '' };
  const gt = html.indexOf('>', m.index + 2 + lname.length);
  const closeEnd = gt === -1 ? html.length : gt + 1;
  return { start: m.index, closeEnd, closeRaw: html.slice(m.index, closeEnd) };
}

function runtimeTag(ctx) {
  const runtimePrefix = ctx.runtimePrefix || '/__crow/';
  let cfg;
  try {
    const origin = new URL(ctx.pageUrl).origin;
    cfg = JSON.stringify({
      target: ctx.pageUrl,
      origin,
      prefix: ctx.prefix || '/p/',
      runtimePrefix,
      cookie: cookieNamespace(origin),
    });
  } catch {
    cfg = '{}';
  }
  const json = cfg.replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return `<script data-crow="config">window.__CROW__=${json};</script><script data-crow="runtime" src="${runtimePrefix}client.js"></script>`;
}

function rewriteHtml(html, options = {}) {
  if (typeof html !== 'string' || !html) return html;
  const ctx = {
    pageUrl: options.pageUrl,
    baseUrl: options.baseUrl || options.pageUrl,
    prefix: options.prefix,
    runtimePrefix: options.runtimePrefix,
    depth: options.depth || 0,
  };

  const out = [];
  let injected = false;
  let insertIndex = 0;
  let i = 0;
  const n = html.length;

  const markAfterRootTag = () => {
    if (!injected) insertIndex = out.length;
  };

  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      out.push(html.slice(i));
      break;
    }
    if (lt > i) out.push(html.slice(i, lt));

    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      const stop = end === -1 ? n : end + 3;
      out.push(html.slice(lt, stop));
      i = stop;
      continue;
    }
    if (html.startsWith('<![CDATA[', lt)) {
      const end = html.indexOf(']]>', lt + 9);
      const stop = end === -1 ? n : end + 3;
      out.push(html.slice(lt, stop));
      i = stop;
      continue;
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const end = html.indexOf('>', lt + 2);
      const stop = end === -1 ? n : end + 1;
      const raw = html.slice(lt, stop);
      out.push(raw);
      if (/^<!doctype\b/i.test(raw)) markAfterRootTag();
      i = stop;
      continue;
    }
    if (html[lt + 1] === '/') {
      const end = html.indexOf('>', lt + 2);
      const stop = end === -1 ? n : end + 1;
      out.push(html.slice(lt, stop));
      i = stop;
      continue;
    }

    const nameMatch = /^<([a-zA-Z][^\s/>]*)/.exec(html.slice(lt, lt + 64));
    if (!nameMatch) {
      out.push('<');
      i = lt + 1;
      continue;
    }
    const tagName = nameMatch[1];
    const lname = tagName.toLowerCase();
    const parsed = parseAttributes(html, lt + 1 + tagName.length);
    if (parsed.incomplete && parsed.attrs.length === 0) {
      // Unterminated tag: copy the rest untouched.
      out.push(html.slice(lt));
      break;
    }
    i = parsed.end;

    const info = { scriptType: '', hasSrc: false };
    let metaHttpEquiv = '';
    let metaName = '';
    let metaCharset = false;

    for (const a of parsed.attrs) {
      if (!a.hasValue) {
        if (a.lname === 'integrity' && (lname === 'script' || lname === 'link')) a.drop = true;
        continue;
      }
      const an = a.lname;
      const decoded = decodeEntities(a.value);
      a.decoded = decoded;
      let newValue = null;

      if (lname === 'meta') {
        if (an === 'http-equiv') metaHttpEquiv = decoded.trim().toLowerCase();
        else if (an === 'name') metaName = decoded.trim().toLowerCase();
        else if (an === 'charset') metaCharset = true;
      }
      if (lname === 'script' && an === 'type') info.scriptType = decoded.trim().toLowerCase();
      if (lname === 'script' && an === 'src') info.hasSrc = true;

      if (an === 'integrity' && (lname === 'script' || lname === 'link')) {
        a.drop = true;
        continue;
      }

      if (an === 'target' && (lname === 'a' || lname === 'area' || lname === 'form' || lname === 'base')) {
        const t = decoded.trim().toLowerCase();
        if (t === '_top' || t === '_parent') newValue = '_self';
      } else if (URL_ATTRS.has(an) || (an === 'data' && lname === 'object')) {
        const trimmed = decoded.trim();
        if (an === 'href' && lname === 'base') {
          if (ctx.depth < 4) {
            try {
              const resolved = new URL(trimmed, ctx.baseUrl);
              if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
                ctx.baseUrl = resolved.href;
                newValue = toProxyHref(trimmed, options.baseUrl || options.pageUrl);
              }
            } catch {
              // Ignore a malformed base URL.
            }
          }
        } else {
          const rewritten = toProxyHref(trimmed, ctx.baseUrl);
          if (rewritten !== trimmed) newValue = rewritten;
        }
      } else if (an === 'srcset' || an === 'imagesrcset') {
        const rewritten = rewriteSrcset(decoded, ctx.baseUrl);
        if (rewritten !== decoded) newValue = rewritten;
      } else if (an === 'style') {
        const rewritten = rewriteCss(decoded, ctx.baseUrl);
        if (rewritten !== decoded) newValue = rewritten;
      } else if (an.length > 2 && an.startsWith('on')) {
        // Inline event handlers are JavaScript too: route location and import references.
        const rewritten = rewriteJsSpecifiers(decoded, ctx.baseUrl);
        if (rewritten !== decoded) newValue = rewritten;
      } else if (an === 'srcdoc' && lname === 'iframe') {
        if (ctx.depth < 3) {
          const inner = rewriteHtml(decoded, {
            pageUrl: ctx.baseUrl,
            baseUrl: ctx.baseUrl,
            prefix: ctx.prefix,
            runtimePrefix: ctx.runtimePrefix,
            depth: ctx.depth + 1,
          });
          if (inner !== decoded) newValue = inner;
        }
      }

      if (newValue != null && newValue !== decoded) a.newValue = newValue;
    }

    // Meta tag policies.
    if (lname === 'meta') {
      if (CSP_META.has(metaHttpEquiv)) {
        // Drop this tag completely.
        continue;
      }
      const contentAttr = parsed.attrs.find((a) => a.lname === 'content' && a.hasValue);
      if (metaHttpEquiv === 'refresh' && contentAttr) {
        const rewritten = rewriteRefreshValue(contentAttr.decoded, ctx.baseUrl);
        if (rewritten !== contentAttr.decoded) contentAttr.newValue = rewritten;
      } else if (metaHttpEquiv === 'content-type' && contentAttr) {
        contentAttr.newValue = 'text/html; charset=utf-8';
      } else if (metaCharset) {
        const cs = parsed.attrs.find((a) => a.lname === 'charset');
        if (cs) cs.newValue = 'utf-8';
      } else if (metaName === 'referrer' && contentAttr && contentAttr.decoded.trim().toLowerCase() !== 'same-origin') {
        // Root-relative fallback requests need a Referer pointing at the proxied page.
        contentAttr.newValue = 'same-origin';
      }
    }

    const attrParts = [];
    for (const a of parsed.attrs) {
      if (a.drop) continue;
      if (a.newValue != null) attrParts.push(`${a.rawName}="${encodeAttrValue(a.newValue)}"`);
      else attrParts.push(a.raw);
    }
    const openTag = `<${tagName}${attrParts.length ? ' ' + attrParts.join(' ') : ''}${parsed.selfClosing ? ' /' : ''}>`;
    out.push(openTag);

    if (lname === 'head' && !injected) {
      out.push(runtimeTag(ctx));
      injected = true;
    } else if (!injected && (lname === 'html' || lname === 'svg')) {
      markAfterRootTag();
    }

    if (parsed.selfClosing) continue;

    if (lname === 'plaintext') {
      out.push(html.slice(i));
      break;
    }

    if (lname === 'script') {
      const endInfo = findRawEnd(html, i, 'script');
      let content = html.slice(i, endInfo.start);
      const type = info.scriptType;
      if (content && !info.hasSrc) {
        if (type === 'importmap') {
          content = rewriteImportMap(content, ctx.baseUrl);
        } else if (JS_SCRIPT_TYPES.has(type)) {
          content = rewriteJsSpecifiers(content, ctx.baseUrl);
        }
      }
      out.push(content, endInfo.closeRaw);
      i = endInfo.closeEnd;
      continue;
    }

    if (lname === 'style') {
      const endInfo = findRawEnd(html, i, 'style');
      const content = html.slice(i, endInfo.start);
      out.push(rewriteCss(content, ctx.baseUrl), endInfo.closeRaw);
      i = endInfo.closeEnd;
      continue;
    }

    if (RAW_TEXT_TAGS.has(lname)) {
      const endInfo = findRawEnd(html, i, lname);
      out.push(html.slice(i, endInfo.start), endInfo.closeRaw);
      i = endInfo.closeEnd;
      continue;
    }
  }

  if (!injected) {
    const tag = runtimeTag(ctx);
    if (insertIndex > out.length) insertIndex = out.length;
    out.splice(insertIndex, 0, tag);
  }
  return out.join('');
}

module.exports = { rewriteHtml, decodeEntities, rewriteSrcset };
