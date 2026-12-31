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

const GLOBAL_OBJECTS = new Set(['window', 'document', 'self', 'top', 'parent', 'globalThis']);

function tokenize(code) {
  const tokens = [];
  let pos = 0;
  let prev = null;
  while (pos < code.length) {
    const tok = lexAt(code, pos, prev);
    if (!tok) break;
    tokens.push(tok);
    prev = tok;
    pos = tok.end;
  }
  return tokens;
}

// True when the script declares its own `location` binding (variable, parameter, import...).
// In that case Crow leaves every `location` reference in that script untouched.
function hasLocationBinding(tokens) {
  const n = tokens.length;
  const controlKeywords = new Set(['if', 'while', 'for', 'switch', 'catch', 'with']);
  for (let i = 0; i < n; i++) {
    const t = tokens[i];
    if (t.type !== 'id') continue;
    const v = t.value;
    if (v === 'var' || v === 'let' || v === 'const') {
      let depth = 0;
      for (let j = i + 1; j < n; j++) {
        const u = tokens[j];
        if (u.type === 'punct') {
          if (u.value === '(' || u.value === '[' || u.value === '{') {
            depth += 1;
            continue;
          }
          if (u.value === ')' || u.value === ']' || u.value === '}') {
            if (depth === 0) break;
            depth -= 1;
            continue;
          }
          if (depth === 0 && (u.value === '=' || u.value === ';')) break;
        } else if (u.type === 'id') {
          if (depth === 0 && (u.value === 'in' || u.value === 'of')) break;
          if (u.value === 'location') return true;
        }
      }
    } else if (v === 'function' || v === 'class') {
      const nameTok = tokens[i + 1];
      if (nameTok && nameTok.type === 'id' && nameTok.value === 'location') return true;
      if (v === 'function') {
        let j = i + 1;
        while (j < n && !(tokens[j].type === 'punct' && tokens[j].value === '(')) {
          if (tokens[j].type === 'punct' && (tokens[j].value === ';' || tokens[j].value === '{')) break;
          j += 1;
        }
        let depth = 0;
        for (; j < n; j++) {
          const u = tokens[j];
          if (u.type === 'punct' && u.value === '(') depth += 1;
          else if (u.type === 'punct' && u.value === ')') {
            depth -= 1;
            if (depth === 0) break;
          } else if (u.type === 'id' && u.value === 'location') return true;
        }
      }
    } else if (v === 'catch') {
      const open = tokens[i + 1];
      if (open && open.type === 'punct' && open.value === '(') {
        for (let j = i + 2; j < n; j++) {
          const u = tokens[j];
          if (u.type === 'punct' && u.value === ')') break;
          if (u.type === 'id' && u.value === 'location') return true;
        }
      }
    } else if (v === 'import') {
      const next = tokens[i + 1];
      if (!next) continue;
      if (next.type === 'string') continue;
      if (next.type === 'punct' && (next.value === '(' || next.value === '.')) continue;
      for (let j = i + 1; j < n; j++) {
        const u = tokens[j];
        if (u.type === 'punct' && u.value === ';') break;
        if (u.type === 'string') break;
        if (u.type === 'id' && u.value === 'from') break;
        if (u.type === 'id' && u.value === 'location') return true;
      }
    } else if (v === 'export') {
      const next = tokens[i + 1];
      if (!next || next.type !== 'punct' || next.value !== '{') continue;
      for (let j = i + 2; j < n; j++) {
        const u = tokens[j];
        if (u.type === 'punct' && u.value === '}') break;
        if (u.type === 'id' && u.value === 'location') return true;
      }
    }
  }
  for (let i = 0; i < n; i++) {
    const t = tokens[i];
    if (t.type === 'id' && t.value === 'location') {
      const next = tokens[i + 1];
      if (next && next.type === 'punct' && next.value === '=>') return true;
    } else if (t.type === 'punct' && t.value === '(') {
      let depth = 0;
      let hasLoc = false;
      let j = i;
      for (; j < n; j++) {
        const u = tokens[j];
        if (u.type === 'punct' && u.value === '(') depth += 1;
        else if (u.type === 'punct' && u.value === ')') {
          depth -= 1;
          if (depth === 0) break;
        } else if (u.type === 'id' && u.value === 'location') {
          hasLoc = true;
        }
      }
      if (!hasLoc) continue;
      const after = tokens[j + 1];
      if (after && after.type === 'punct' && after.value === '=>') return true;
      // Method or function definition such as `navigate(location) { ... }`.
      const before = tokens[i - 1];
      if (after && after.type === 'punct' && after.value === '{' && before && before.type === 'id' && !controlKeywords.has(before.value)) return true;
    }
  }
  return false;
}

// Start offsets of identifiers that are class field or method names, so `location` there
// (`class A { location = 1 }`) is not mistaken for the global location object.
function findClassMemberNames(tokens) {
  const names = new Set();
  const n = tokens.length;
  const modifiers = new Set(['static', 'async', 'get', 'set', 'accessor']);
  const closers = { '(': ')', '[': ']', '{': '}' };
  for (let i = 0; i < n; i++) {
    const t = tokens[i];
    if (t.type !== 'id' || t.value !== 'class') continue;
    let j = i + 1;
    let paren = 0;
    let bodyFound = false;
    for (; j < n; j++) {
      const u = tokens[j];
      if (u.type !== 'punct') continue;
      if (u.value === '(' || u.value === '[') paren += 1;
      else if (u.value === ')' || u.value === ']') paren -= 1;
      else if (u.value === '{') {
        if (paren === 0) {
          bodyFound = true;
          break;
        }
        paren += 1;
      } else if (u.value === '}') {
        paren -= 1;
      }
    }
    if (!bodyFound) continue;
    let memberPos = true;
    const stack = [];
    for (j = j + 1; j < n; j++) {
      const u = tokens[j];
      if (stack.length === 0) {
        if (u.type === 'punct') {
          if (u.value === '}') break;
          if (u.value === ';' || u.value === '*') {
            memberPos = true;
            continue;
          }
          if (u.value === '=' || u.value === ',' || u.value === '.') {
            memberPos = false;
            continue;
          }
          if (u.value === '(' || u.value === '[' || u.value === '{') {
            stack.push(closers[u.value]);
            memberPos = false;
            continue;
          }
        }
        if (memberPos && u.type === 'id') {
          if (modifiers.has(u.value)) continue;
          names.add(u.start);
          memberPos = false;
          continue;
        }
        if (memberPos && (u.type === 'string' || u.type === 'num')) {
          memberPos = false;
          continue;
        }
        continue;
      }
      if (u.type === 'punct') {
        if (u.value === '(' || u.value === '[' || u.value === '{') stack.push(closers[u.value]);
        else if (u.value === stack[stack.length - 1]) {
          stack.pop();
          if (stack.length === 0) memberPos = u.value === '}';
        }
      }
    }
  }
  return names;
}

function transform(code, baseUrl, opts) {
  const options = opts || {};
  const n = code.length;
  const modules = options.modules !== false;
  const locations = Boolean(options.locations);
  const classMembers = options.classMembers || null;
  let pos = 0;
  let prev = null;
  let prev2 = null;
  let prev3 = null;
  let prev4 = null;
  let pending = null;
  let out = '';
  let last = 0;

  function read() {
    const tok = pending || lexAt(code, pos, prev);
    pending = null;
    if (!tok) return null;
    pos = tok.end;
    prev4 = prev3;
    prev3 = prev2;
    prev2 = prev;
    prev = tok;
    return tok;
  }

  function peek() {
    if (!pending) pending = lexAt(code, pos, prev);
    return pending;
  }

  function replace(start, end, text) {
    if (start < last) return;
    out += code.slice(last, start) + text;
    last = end;
  }

  function rewriteStringToken(tok) {
    if (!tok || tok.type !== 'string') return;
    const value = tok.value;
    if (!isSpecifierRewritable(value)) return;
    const rewritten = toProxyHref(value, baseUrl);
    if (rewritten === value) return;
    const quote = tok.raw[0];
    const next = `${quote}${escapeForQuote(rewritten, quote)}${quote}`;
    replace(tok.start, tok.end, next);
  }

  // Route `location` reads and writes through the fake location object (window.__crow$location).
  function handleLocation(tok) {
    if (classMembers && classMembers.has(tok.start)) return;
    const before = prev2;
    const isMember = before && before.type === 'punct' && (before.value === '.' || before.value === '?.');
    let start = tok.start;
    let end = tok.end;
    if (isMember) {
      if (!(prev3 && prev3.type === 'id' && GLOBAL_OBJECTS.has(prev3.value))) return;
      if (prev4 && prev4.type === 'punct' && (prev4.value === '.' || prev4.value === '?.')) return;
      start = prev3.start;
    } else if (before && before.type === 'id' && /^(?:var|let|const|function|class|new|catch|import|export)$/.test(before.value)) {
      return;
    }
    const next = peek();
    const nextVal = next && next.type === 'punct' ? next.value : null;
    if (!isMember) {
      const afterOpen = before && before.type === 'punct' && (before.value === '{' || before.value === ',' || before.value === ';' || before.value === '}');
      // Object literal key (`{ location: ... }`) or method name (`location() {}`).
      if (nextVal === ':' && before && before.type === 'punct' && (before.value === '{' || before.value === ',')) return;
      // Possible object shorthand (`{ location }`): leave it alone instead of renaming the key.
      if ((nextVal === '}' || nextVal === ',') && before && before.type === 'punct' && (before.value === '{' || before.value === ',')) return;
      // Any `location(` is a method name or call; the global location is not callable.
      if (nextVal === '(') return;
      if (nextVal === ':' && (!before || afterOpen)) return;
      // Destructuring default target, for example `({ location = 'x' } = obj)`.
      if (nextVal === '=' && before && before.type === 'punct' && (before.value === '{' || before.value === '[' || before.value === ',')) return;
    }
    if (nextVal === '=') replace(start, end, '__crow$location.href');
    else replace(start, end, '__crow$location');
  }

  function rewriteInner(inner) {
    if (inner.indexOf('location') === -1) return inner;
    const tokens = tokenize(inner);
    if (hasLocationBinding(tokens)) return inner;
    return transform(inner, baseUrl, { modules: false, locations: true, classMembers: findClassMemberNames(tokens) });
  }

  // Rewrite `location` references inside template literal `${...}` expressions.
  function rewriteTemplateToken(tok) {
    const raw = tok.raw;
    if (raw.indexOf('${') === -1 || raw.indexOf('location') === -1) return;
    let result = raw.charAt(0);
    let changed = false;
    let i = 1;
    const len = raw.length;
    while (i < len) {
      const ch = raw[i];
      if (ch === '\\') {
        result += raw.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (ch === '`') {
        result += raw.slice(i);
        break;
      }
      if (ch === '$' && raw[i + 1] === '{') {
        const close = skipBalancedBraces(raw, i + 2);
        if (close > i + 2 && close <= len) {
          const inner = raw.slice(i + 2, close - 1);
          const rewritten = rewriteInner(inner);
          if (rewritten !== inner) changed = true;
          result += '${' + rewritten + '}';
          i = close;
          continue;
        }
      }
      result += ch;
      i += 1;
    }
    if (changed) replace(tok.start, tok.end, result);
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

    if (locations && tok.type === 'id' && tok.value === 'location') {
      handleLocation(tok);
      continue;
    }
    if (locations && tok.type === 'template') {
      rewriteTemplateToken(tok);
      continue;
    }
    if (!modules) continue;
    if (tok.type !== 'id' || (tok.value !== 'import' && tok.value !== 'export')) continue;
    if (before && before.type === 'punct' && (before.value === '.' || before.value === '?.')) continue;

    if (tok.value === 'import') {
      const t1 = read();
      if (!t1) break;
      if (t1.type === 'punct' && t1.value === '.') continue; // import.meta
      if (t1.type === 'punct' && t1.value === '(') {
        const t2 = read();
        if (t2 && t2.type === 'string') rewriteStringToken(t2);
        else if (locations && t2 && t2.type === 'id' && t2.value === 'location') handleLocation(t2);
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

function rewriteJsSpecifiers(code, baseUrl, options = {}) {
  if (typeof code !== 'string' || !code || code.length > MAX_JS_LENGTH) return code;
  const modules = code.indexOf('import') !== -1 || code.indexOf('export') !== -1;
  const wantLocations = options.rewriteLocation !== false && code.indexOf('location') !== -1;
  let locations = false;
  let classMembers = null;
  if (wantLocations) {
    const tokens = tokenize(code);
    if (!hasLocationBinding(tokens)) {
      locations = true;
      classMembers = findClassMemberNames(tokens);
    }
  }
  if (!modules && !locations) return code;
  try {
    return transform(code, baseUrl, { modules, locations, classMembers });
  } catch {
    return code;
  }
}

module.exports = { rewriteJsSpecifiers, isSpecifierRewritable };
