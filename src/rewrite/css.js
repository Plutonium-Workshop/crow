'use strict';

const { toProxyHref } = require('../urls');

function unescapeCss(value) {
  return String(value).replace(/\\([0-9a-fA-F]{1,6}\s?|.)/g, (match, body) => {
    if (/^[0-9a-fA-F]/.test(body)) {
      const code = parseInt(body.trim(), 16);
      if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
        try {
          return String.fromCodePoint(code);
        } catch {
          return match;
        }
      }
      return match;
    }
    return body;
  });
}

// Returns the index just after the closing quote.
function skipString(css, start) {
  const quote = css[start];
  let i = start + 1;
  while (i < css.length) {
    if (css[i] === '\\') {
      i += 2;
      continue;
    }
    if (css[i] === quote) return i + 1;
    i += 1;
  }
  return css.length;
}

// Read url(...) at `start` (which points at "url("). Returns { end, value, raw } or null.
function readUrlToken(css, start) {
  let i = start + 4;
  const n = css.length;
  while (i < n && /\s/.test(css[i])) i += 1;
  if (i >= n) return null;
  const quote = css[i] === '"' || css[i] === "'" ? css[i] : null;
  let rawValue;
  let end;
  if (quote) {
    const stringEnd = skipString(css, i);
    rawValue = css.slice(i + 1, stringEnd - 1);
    let j = stringEnd;
    while (j < n && /\s/.test(css[j])) j += 1;
    if (css[j] !== ')') return null;
    end = j + 1;
  } else {
    let j = i;
    while (j < n && css[j] !== ')') {
      if (css[j] === '\\') j += 1;
      j += 1;
    }
    if (j >= n) return null;
    rawValue = css.slice(i, j).trim();
    end = j + 1;
  }
  return { end, value: unescapeCss(rawValue).trim(), quote, raw: css.slice(start, end) };
}

function escapeCssString(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ');
}

function rewriteCss(css, baseUrl, ctx = {}) {
  if (typeof css !== 'string' || !css) return css;
  let out = '';
  let i = 0;
  const n = css.length;
  while (i < n) {
    const c = css[i];

    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      out += css.slice(i, stop);
      i = stop;
      continue;
    }

    if (c === '"' || c === "'") {
      const stop = skipString(css, i);
      out += css.slice(i, stop);
      i = stop;
      continue;
    }

    if (c === '@' && /^@import(?![a-zA-Z0-9_-])/i.test(css.slice(i, i + 8))) {
      out += css.slice(i, i + 7);
      i += 7;
      // Copy whitespace and comments until the import target.
      while (i < n) {
        if (/\s/.test(css[i])) {
          out += css[i];
          i += 1;
        } else if (css[i] === '/' && css[i + 1] === '*') {
          const end = css.indexOf('*/', i + 2);
          const stop = end === -1 ? n : end + 2;
          out += css.slice(i, stop);
          i = stop;
        } else {
          break;
        }
      }
      if (css[i] === '"' || css[i] === "'") {
        const stop = skipString(css, i);
        const quote = css[i];
        const value = unescapeCss(css.slice(i + 1, stop - 1));
        const rewritten = toProxyHref(value, baseUrl, ctx);
        out += rewritten === value ? css.slice(i, stop) : `${quote}${escapeCssString(rewritten)}${quote}`;
        i = stop;
      }
      continue;
    }

    if ((c === 'u' || c === 'U') && /^url\(/i.test(css.slice(i, i + 4))) {
      const token = readUrlToken(css, i);
      if (token) {
        const rewritten = toProxyHref(token.value, baseUrl, ctx);
        out += rewritten === token.value ? token.raw : `url("${escapeCssString(rewritten)}")`;
        i = token.end;
        continue;
      }
    }

    if ((c === 'i' || c === 'I' || c === '-') && /^(?:-webkit-)?image-set\(/i.test(css.slice(i, i + 24))) {
      const prefixMatch = /^(?:-webkit-)?image-set\(/i.exec(css.slice(i, i + 24));
      const openEnd = i + prefixMatch[0].length;
      const inner = readUntilMatchingParen(css, openEnd);
      if (inner) {
        out += prefixMatch[0] + rewriteImageSetArgs(inner.content, baseUrl, ctx) + ')';
        i = inner.end;
        continue;
      }
    }

    out += c;
    i += 1;
  }
  return out;
}

function readUntilMatchingParen(css, start) {
  let depth = 1;
  let i = start;
  while (i < css.length) {
    const c = css[i];
    if (c === '"' || c === "'") {
      i = skipString(css, i);
      continue;
    }
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end === -1 ? css.length : end + 2;
      continue;
    }
    if (c === '(') depth += 1;
    else if (c === ')') {
      depth -= 1;
      if (depth === 0) return { content: css.slice(start, i), end: i + 1 };
    }
    i += 1;
  }
  return null;
}

function rewriteImageSetArgs(content, baseUrl, ctx) {
  let out = '';
  let i = 0;
  let depth = 0;
  while (i < content.length) {
    const c = content[i];
    if (c === '"' || c === "'") {
      const stop = skipString(content, i);
      const value = unescapeCss(content.slice(i + 1, stop - 1));
      const rewritten = toProxyHref(value, baseUrl, ctx);
      out += depth === 0 && rewritten !== value ? `${c}${escapeCssString(rewritten)}${c}` : content.slice(i, stop);
      i = stop;
      continue;
    }
    if ((c === 'u' || c === 'U') && depth === 0 && /^url\(/i.test(content.slice(i, i + 4))) {
      const token = readUrlToken(content, i);
      if (token) {
        const rewritten = toProxyHref(token.value, baseUrl, ctx);
        out += rewritten === token.value ? token.raw : `url("${escapeCssString(rewritten)}")`;
        i = token.end;
        continue;
      }
    }
    if (c === '(') depth += 1;
    else if (c === ')') depth = Math.max(0, depth - 1);
    out += c;
    i += 1;
  }
  return out;
}

module.exports = { rewriteCss };
