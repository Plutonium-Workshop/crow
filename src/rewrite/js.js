'use strict';

const { toProxyHref } = require('../urls');

// Rewrites static/dynamic ES module specifiers in JavaScript without touching the rest of the code.
// Only relative, root-relative and absolute http(s) specifiers are rewritten; bare specifiers stay
// untouched so <script type="importmap"> keeps working.

const MAX_JS_LENGTH = 24 * 1024 * 1024;

const REGEX_PREFIX_KEYWORDS = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw',
  'case', 'do', 'else', 'yield', 'await', 'default', 'extends',
]);

const MULTI_PUNCT = [
  '>>>=', '===', '!==', '>>>', '**=', '<<=', '>>=', '...', '=>', '==', '!=', '<=', '>=',
  '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>',
];

function idStart(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$' || ch > '\x7f';
}

function idPart(ch) {
  return idStart(ch) || (ch >= '0' && ch <= '9');
}

function regexAllowed(prev) {
  if (!prev) return true;
  if (prev.type === 'id') return REGEX_PREFIX_KEYWORDS.has(prev.value);
  if (prev.type === 'punct') return !(prev.value === ')' || prev.value === ']' || prev.value === '++' || prev.value === '--');
  return false;
}

function isSpecifierRewritable(value) {
  return /^(?:\.{1,2}\/|\/|https?:\/\/)/i.test(value);
}

function decodeJsString(raw) {
  if (raw.indexOf('\\') === -1) return raw;
  return raw.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r\n|[\s\S])/g, (match, body) => {
    switch (body[0]) {
      case 'n': return '\n';
      case 't': return '\t';
      case 'r': return '\r';
      case 'b': return '\b';
      case 'f': return '\f';
      case 'v': return '\v';
      case '0': return '\0';
      case 'x': return String.fromCharCode(parseInt(body.slice(1), 16));
      case 'u':
        if (body[1] === '{') {
          try {
            return String.fromCodePoint(parseInt(body.slice(2, -1), 16));
          } catch {
            return match;
          }
        }
        return String.fromCharCode(parseInt(body.slice(1), 16));
      case '\r':
      case '\n':
      case '\u2028':
      case '\u2029':
        return '';
      default:
        return body;
    }
  });
}

function readTemplate(code, start) {
  const n = code.length;
  let i = start + 1;
  while (i < n) {
    const c = code[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === '`') return i + 1;
    if (c === '$' && code[i + 1] === '{') {
      i = skipBalancedBraces(code, i + 2);
      continue;
    }
    i += 1;
  }
  return n;
}

function skipBalancedBraces(code, start) {
  const n = code.length;
  let depth = 1;
  let i = start;
  while (i < n) {
    const c = code[i];
    if (c === '"' || c === "'") {
      i = readStringEnd(code, i);
      continue;
    }
    if (c === '`') {
      i = readTemplate(code, i);
      continue;
    }
    if (c === '/' && code[i + 1] === '/') {
      const nl = code.indexOf('\n', i + 2);
      i = nl === -1 ? n : nl + 1;
      continue;
    }
    if (c === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return n;
}

function readStringEnd(code, start) {
  const quote = code[start];
  const n = code.length;
  let i = start + 1;
  while (i < n) {
    const c = code[i];
    if (c === '\\') {
      i += 2;
      continue;
    }
    if (c === quote) return i + 1;
    if (c === '\n') return i; // unterminated string; recover at newline
    i += 1;
  }
  return n;
}

// Returns the next token starting at `pos`, or null at end of input.
// Tokens: { type: 'id'|'string'|'template'|'num'|'regex'|'punct', value, raw, start, end }
function lexAt(code, pos, prev) {
  const n = code.length;
  let i = pos;
  while (i < n) {
    const c = code[i];
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    if (c === '/' && code[i + 1] === '/') {
      const nl = code.indexOf('\n', i + 2);
      i = nl === -1 ? n : nl + 1;
      continue;
    }
    if (c === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    // Hashbang at the start of a file.
    if (i === 0 && c === '#' && code[1] === '!') {
      const nl = code.indexOf('\n');
      i = nl === -1 ? n : nl + 1;
      continue;
    }
    break;
  }
  if (i >= n) return null;

  const start = i;
  const c = code[i];

  if (idStart(c) || (c === '#' && idStart(code[i + 1] || ''))) {
    i += 1;
    while (i < n && idPart(code[i])) i += 1;
    const raw = code.slice(start, i);
    return { type: 'id', value: raw, raw, start, end: i };
  }

  if (c === '"' || c === "'") {
    const end = readStringEnd(code, start);
    const closed = code[end - 1] === c && end - 1 > start;
    const raw = code.slice(start, end);
    const inner = closed ? raw.slice(1, -1) : raw.slice(1);
    return { type: 'string', value: decodeJsString(inner), raw, start, end };
  }

  if (c === '`') {
    const end = readTemplate(code, start);
    return { type: 'template', value: null, raw: code.slice(start, end), start, end };
  }

  if ((c >= '0' && c <= '9') || (c === '.' && code[i + 1] >= '0' && code[i + 1] <= '9')) {
    i += 1;
    while (i < n) {
      const ch = code[i];
      if (idPart(ch) || ch === '.' || ((ch === '+' || ch === '-') && (code[i - 1] === 'e' || code[i - 1] === 'E'))) i += 1;
      else break;
    }
    const raw = code.slice(start, i);
    return { type: 'num', value: raw, raw, start, end: i };
  }

  if (c === '/' && regexAllowed(prev)) {
    let j = i + 1;
    let inClass = false;
    let closed = false;
    while (j < n) {
      const ch = code[j];
      if (ch === '\\') {
        j += 2;
        continue;
      }
      if (ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029') break;
      if (ch === '[') inClass = true;
      else if (ch === ']') inClass = false;
      else if (ch === '/' && !inClass) {
        closed = true;
        j += 1;
        break;
      }
      j += 1;
    }
    if (closed) {
      while (j < n && idPart(code[j])) j += 1;
      const raw = code.slice(start, j);
      return { type: 'regex', value: raw, raw, start, end: j };
    }
  }

  for (const p of MULTI_PUNCT) {
    if (code.startsWith(p, i)) {
      return { type: 'punct', value: p, raw: p, start, end: i + p.length };
    }
  }
  i += 1;
  return { type: 'punct', value: c, raw: c, start, end: i };
}

function escapeForQuote(value, quote) {
  let s = String(value);
  s = s.replace(/\\/g, '\\\\');
  s = s.replace(quote === '"' ? /"/g : /'/g, (m) => `\\${m}`);
  s = s.replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return s;
}

function transform(code, baseUrl) {
  const n = code.length;
  let pos = 0;
  let prev = null;
  let out = '';
  let last = 0;

  function read() {
    const tok = lexAt(code, pos, prev);
    if (!tok) return null;
    pos = tok.end;
    prev = tok;
    return tok;
  }

  function rewriteStringToken(tok) {
    if (!tok || tok.type !== 'string') return;
    const value = tok.value;
    if (!isSpecifierRewritable(value)) return;
    const rewritten = toProxyHref(value, baseUrl);
    if (rewritten === value) return;
    const quote = tok.raw[0];
    const next = `${quote}${escapeForQuote(rewritten, quote)}${quote}`;
    out += code.slice(last, tok.start) + next;
    last = tok.end;
  }

  // Scan forward from `firstToken` for `from "specifier"` at depth 0.
  function scanForFrom(firstToken, stopAfterClause) {
    let depth = 0;
    let clauseClosed = false;
    let t = firstToken;
    while (t) {
      if (t.type === 'punct') {
        if (t.value === '{' || t.value === '(' || t.value === '[') depth += 1;
        else if (t.value === '}' || t.value === ')' || t.value === ']') {
          depth -= 1;
          if (depth < 0) return;
          if (stopAfterClause && depth === 0) clauseClosed = true;
        } else if (depth === 0 && t.value === ';') return;
      }
      if (t.type === 'id' && t.value === 'from' && depth === 0) {
        const next = read();
        if (next && next.type === 'string') rewriteStringToken(next);
        return;
      }
      // In "export { a } ..." only "from" may follow the closing brace.
      if (stopAfterClause && clauseClosed && t.type === 'id') return;
      t = read();
    }
  }

  while (pos < n) {
    const before = prev;
    const tok = read();
    if (!tok) break;
    if (tok.type !== 'id' || (tok.value !== 'import' && tok.value !== 'export')) continue;
    if (before && before.type === 'punct' && (before.value === '.' || before.value === '?.')) continue;

    if (tok.value === 'import') {
      const t1 = read();
      if (!t1) break;
      if (t1.type === 'punct' && t1.value === '.') continue; // import.meta
      if (t1.type === 'punct' && t1.value === '(') {
        const t2 = read();
        if (t2 && t2.type === 'string') rewriteStringToken(t2);
        continue;
      }
      if (t1.type === 'string') {
        rewriteStringToken(t1);
        continue;
      }
      const startsClause = t1.type === 'id' || (t1.type === 'punct' && (t1.value === '{' || t1.value === '*'));
      if (!startsClause) continue;
      scanForFrom(t1, false);
      continue;
    }

    // export
    const t1 = read();
    if (!t1) break;
    if (!(t1.type === 'punct' && (t1.value === '{' || t1.value === '*'))) continue;
    scanForFrom(t1, true);
  }

  if (last === 0) return code;
  return out + code.slice(last);
}

function rewriteJsSpecifiers(code, baseUrl) {
  if (typeof code !== 'string' || !code || code.length > MAX_JS_LENGTH) return code;
  if (code.indexOf('import') === -1 && code.indexOf('export') === -1) return code;
  try {
    return transform(code, baseUrl);
  } catch {
    return code;
  }
}

module.exports = { rewriteJsSpecifiers, isSpecifierRewritable };
