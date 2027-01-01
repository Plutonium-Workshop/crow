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

const MULTI_BY_FIRST = Object.create(null);
for (const p of [
  '>>>=', '===', '!==', '>>>', '**=', '<<=', '>>=', '...', '=>', '==', '!=', '<=', '>=',
  '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>',
]) {
  (MULTI_BY_FIRST[p[0]] || (MULTI_BY_FIRST[p[0]] = [])).push(p);
}

const CONTROL_KEYWORDS = new Set(['if', 'while', 'for', 'switch', 'catch', 'with']);

function isIdStartCode(c) {
  return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || c === 95 || c === 36 || c > 127;
}

function isIdPartCode(c) {
  return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95 || c === 36 || c > 127;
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
    const cc = code.charCodeAt(i);
    if (cc === 32 || cc === 10 || cc === 9 || cc === 13 || cc === 12 || cc === 11) {
      i += 1;
      continue;
    }
    if (cc === 47) { // '/'
      const next = code.charCodeAt(i + 1);
      if (next === 47) { // '//'
        const nl = code.indexOf('\n', i + 2);
        i = nl === -1 ? n : nl + 1;
        continue;
      }
      if (next === 42) { // '/*'
        const end = code.indexOf('*/', i + 2);
        i = end === -1 ? n : end + 2;
        continue;
      }
      break;
    }
    if (cc === 35 && i === 0 && code.charCodeAt(1) === 33) { // '#!' hashbang
      const nl = code.indexOf('\n');
      i = nl === -1 ? n : nl + 1;
      continue;
    }
    if (cc > 127 && /\s/.test(code[i])) {
      i += 1;
      continue;
    }
    break;
  }
  if (i >= n) return null;

  const start = i;
  const c = code[i];
  const cc = code.charCodeAt(i);

  if (isIdStartCode(cc) || (cc === 35 && isIdStartCode(code.charCodeAt(i + 1)))) {
    i += 1;
    while (i < n && isIdPartCode(code.charCodeAt(i))) i += 1;
    const raw = code.slice(start, i);
    return { type: 'id', value: raw, raw, start, end: i };
  }

  if (cc === 34 || cc === 39) { // '"' or "'"
    const end = readStringEnd(code, start);
    const closed = code.charCodeAt(end - 1) === cc && end - 1 > start;
    const raw = code.slice(start, end);
    const inner = closed ? raw.slice(1, -1) : raw.slice(1);
    return { type: 'string', value: decodeJsString(inner), raw, start, end };
  }

  if (cc === 96) { // '`'
    const end = readTemplate(code, start);
    return { type: 'template', value: null, raw: code.slice(start, end), start, end };
  }

  if ((cc >= 48 && cc <= 57) || (cc === 46 && code.charCodeAt(i + 1) >= 48 && code.charCodeAt(i + 1) <= 57)) {
    i += 1;
    while (i < n) {
      const ch = code.charCodeAt(i);
      if (isIdPartCode(ch) || ch === 46 || ((ch === 43 || ch === 45) && (code.charCodeAt(i - 1) === 101 || code.charCodeAt(i - 1) === 69))) i += 1;
      else break;
    }
    const raw = code.slice(start, i);
    return { type: 'num', value: raw, raw, start, end: i };
  }

  if (cc === 47 && regexAllowed(prev)) {
    let j = i + 1;
    let inClass = false;
    let closed = false;
    while (j < n) {
      const ch = code.charCodeAt(j);
      if (ch === 92) { // '\\'
        j += 2;
        continue;
      }
      if (ch === 10 || ch === 13 || ch === 0x2028 || ch === 0x2029) break;
      if (ch === 91) inClass = true; // '['
      else if (ch === 93) inClass = false; // ']'
      else if (ch === 47 && !inClass) { // '/'
        closed = true;
        j += 1;
        break;
      }
      j += 1;
    }
    if (closed) {
      while (j < n && isIdPartCode(code.charCodeAt(j))) j += 1;
      const raw = code.slice(start, j);
      return { type: 'regex', value: raw, raw, start, end: j };
    }
  }

  const multi = MULTI_BY_FIRST[c];
  if (multi) {
    for (let k = 0; k < multi.length; k++) {
      const p = multi[k];
      if (code.startsWith(p, i)) return { type: 'punct', value: p, raw: p, start, end: i + p.length };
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

const GLOBAL_OBJECT_NAMES = ['window', 'document', 'self', 'top', 'parent', 'globalThis'];
const GLOBAL_OBJECTS = new Set(GLOBAL_OBJECT_NAMES);
const GLOBAL_NAMES_BY_LENGTH = Object.create(null);
for (const name of GLOBAL_OBJECT_NAMES) {
  (GLOBAL_NAMES_BY_LENGTH[name.length] || (GLOBAL_NAMES_BY_LENGTH[name.length] = [])).push(name);
}

// Linear pre-scan: true when the script could contain a `location` the rewriter changes (a bare
// identifier or `.location` on a global object). It walks the code like the tokenizer, skips
// strings, comments, regex literals, and template text, and returns true for anything unclear,
// so files with only `obj.location`, object keys, or text mentions skip the tokenizer safely.
function hasLocationCandidate(code) {
  const n = code.length;
  let i = 0;

  function skipTrivia(pos) {
    while (pos < n) {
      const cc = code.charCodeAt(pos);
      if (cc === 32 || cc === 10 || cc === 9 || cc === 13 || cc === 12 || cc === 11) {
        pos += 1;
        continue;
      }
      if (cc === 47) {
        const next = code.charCodeAt(pos + 1);
        if (next === 47) {
          const nl = code.indexOf('\n', pos + 2);
          pos = nl === -1 ? n : nl + 1;
          continue;
        }
        if (next === 42) {
          const end = code.indexOf('*/', pos + 2);
          pos = end === -1 ? n : end + 2;
          continue;
        }
      }
      if (cc > 127 && /\s/.test(code[pos])) {
        pos += 1;
        continue;
      }
      break;
    }
    return pos;
  }

  function scanTemplate() {
    // i points at the opening backtick. Static text is never rewritten; only `${...}` is code.
    i += 1;
    while (i < n) {
      const cc = code.charCodeAt(i);
      if (cc === 92) {
        i += 2;
        continue;
      }
      if (cc === 96) {
        i += 1;
        return false;
      }
      if (cc === 36 && code.charCodeAt(i + 1) === 123) {
        i += 2;
        if (scanCode(true)) return true;
        continue;
      }
      i += 1;
    }
    return false;
  }

  function scanCode(stopAtBrace) {
    let braceDepth = 0;
    let regexOk = true;
    let lastKind = 'start';
    let lastPunct = '';
    let lastMemberDot = false;
    let lastDotOwnerGlobal = false;
    let lastGlobalBare = false;
    while (i < n) {
      let cc = code.charCodeAt(i);
      while (cc === 32 || cc === 10 || cc === 9 || cc === 13 || cc === 12 || cc === 11) {
        i += 1;
        if (i >= n) return false;
        cc = code.charCodeAt(i);
      }
      if (cc === 47) {
        const nx = code.charCodeAt(i + 1);
        if (nx === 47 || nx === 42) {
          i = skipTrivia(i);
          if (i >= n) return false;
          cc = code.charCodeAt(i);
        }
      } else if (cc > 127 && /\s/.test(code[i])) {
        i = skipTrivia(i);
        if (i >= n) return false;
        cc = code.charCodeAt(i);
      }

      // Identifiers (and private #names).
      if (isIdStartCode(cc) || (cc === 35 && isIdStartCode(code.charCodeAt(i + 1)))) {
        const start = i;
        i += 1;
        while (i < n && isIdPartCode(code.charCodeAt(i))) i += 1;
        const len = i - start;
        if (len === 8 && code.startsWith('location', start)) {
          if (lastMemberDot) {
            if (lastDotOwnerGlobal) return true;
          } else {
            // Non-member `location` is only left alone as an object key or label, for
            // example `{ location: 1 }`; everything else is a candidate.
            const nextCh = code.charCodeAt(skipTrivia(i));
            const openContext = lastKind === 'start' || (lastKind === 'punct' && (lastPunct === '{' || lastPunct === ',' || lastPunct === ';' || lastPunct === '}'));
            if (!(nextCh === 58 && openContext)) return true;
          }
          lastKind = 'id';
          lastPunct = '';
          lastMemberDot = false;
          lastDotOwnerGlobal = false;
          lastGlobalBare = false;
          regexOk = false;
          continue;
        }
        let isGlobal = false;
        const globalNames = GLOBAL_NAMES_BY_LENGTH[len];
        if (globalNames) {
          for (let g = 0; g < globalNames.length; g++) {
            if (code.startsWith(globalNames[g], start)) {
              isGlobal = true;
              break;
            }
          }
        }
        lastGlobalBare = isGlobal && !lastMemberDot;
        lastKind = 'id';
        lastPunct = '';
        lastMemberDot = false;
        lastDotOwnerGlobal = false;
        regexOk = len <= 10 && REGEX_PREFIX_KEYWORDS.has(code.slice(start, i));
        continue;
      }

      // Strings.
      if (cc === 34 || cc === 39) {
        i = readStringEnd(code, i);
        lastKind = 'other';
        lastPunct = '';
        lastMemberDot = false;
        lastDotOwnerGlobal = false;
        lastGlobalBare = false;
        regexOk = false;
        continue;
      }

      // Template literals.
      if (cc === 96) {
        if (scanTemplate()) return true;
        lastKind = 'other';
        lastPunct = '';
        lastMemberDot = false;
        lastDotOwnerGlobal = false;
        lastGlobalBare = false;
        regexOk = false;
        continue;
      }

      // Numbers.
      if ((cc >= 48 && cc <= 57) || (cc === 46 && code.charCodeAt(i + 1) >= 48 && code.charCodeAt(i + 1) <= 57)) {
        i += 1;
        while (i < n) {
          const ch = code.charCodeAt(i);
          if (isIdPartCode(ch) || ch === 46 || ((ch === 43 || ch === 45) && (code.charCodeAt(i - 1) === 101 || code.charCodeAt(i - 1) === 69))) i += 1;
          else break;
        }
        lastKind = 'other';
        lastPunct = '';
        lastMemberDot = false;
        lastDotOwnerGlobal = false;
        lastGlobalBare = false;
        regexOk = false;
        continue;
      }

      // Regex literals (comments were already skipped as trivia).
      if (cc === 47 && regexOk) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < n) {
          const ch = code.charCodeAt(j);
          if (ch === 92) {
            j += 2;
            continue;
          }
          if (ch === 10 || ch === 13 || ch === 0x2028 || ch === 0x2029) break;
          if (ch === 91) inClass = true;
          else if (ch === 93) inClass = false;
          else if (ch === 47 && !inClass) {
            closed = true;
            j += 1;
            break;
          }
          j += 1;
        }
        if (closed) {
          while (j < n && isIdPartCode(code.charCodeAt(j))) j += 1;
          i = j;
          lastKind = 'other';
          lastPunct = '';
          lastMemberDot = false;
          lastDotOwnerGlobal = false;
          lastGlobalBare = false;
          regexOk = false;
          continue;
        }
        // An unclosed '/' is division punctuation, matching the tokenizer.
      }

      // Punctuation. Spread `...` is not a member dot.
      let val = code[i];
      let len = 1;
      if (cc === 46 && code.charCodeAt(i + 1) === 46 && code.charCodeAt(i + 2) === 46) {
        val = '...';
        len = 3;
      } else if (cc === 63 && code.charCodeAt(i + 1) === 46) {
        val = '?.';
        len = 2;
      } else if ((cc === 43 && code.charCodeAt(i + 1) === 43) || (cc === 45 && code.charCodeAt(i + 1) === 45)) {
        val = code.slice(i, i + 2);
        len = 2;
      }
      i += len;
      if (val === '{') {
        braceDepth += 1;
      } else if (val === '}') {
        if (stopAtBrace && braceDepth === 0) return false;
        if (braceDepth > 0) braceDepth -= 1;
      }
      const memberDot = val === '.' || val === '?.';
      const ownerGlobal = memberDot ? lastGlobalBare : false;
      lastKind = 'punct';
      lastPunct = val;
      lastMemberDot = memberDot;
      lastDotOwnerGlobal = ownerGlobal;
      lastGlobalBare = false;
      regexOk = !(val === ')' || val === ']' || val === '++' || val === '--');
    }
    return false;
  }

  if (code.charCodeAt(0) === 35 && code.charCodeAt(1) === 33) {
    const nl = code.indexOf('\n');
    i = nl === -1 ? n : nl + 1;
  }
  return scanCode(false);
}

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

// Scans tokens for two things: whether the script declares its own `location` binding
// (variable, parameter, import...) and whether it has any `location` reference worth
// rewriting. A script with its own binding is left completely untouched.
function analyzeLocationTokens(tokens) {
  const n = tokens.length;
  let candidate = false;
  // Match parentheses while scanning for declarations, so checking `(params) =>` and
  // `method(params) {` later stays linear.
  let parenMatch = null;
  let parenStack = null;
  for (let i = 0; i < n; i++) {
    const t = tokens[i];
    if (t.type === 'punct') {
      if (t.value === '(') {
        if (!parenStack) parenStack = [];
        parenStack.push(i);
      } else if (t.value === ')' && parenStack && parenStack.length > 0) {
        if (!parenMatch) parenMatch = new Int32Array(n);
        parenMatch[parenStack.pop()] = i + 1;
      }
      continue;
    }
    if (t.type === 'template') {
      if (t.raw.indexOf('${') !== -1 && t.raw.indexOf('location') !== -1) candidate = true;
      continue;
    }
    if (t.type !== 'id') continue;
    const v = t.value;
    if (v === 'location') {
      candidate = true;
      const nextTok = tokens[i + 1];
      if (nextTok && nextTok.type === 'punct' && nextTok.value === '=>') return { binding: true, candidate: true };
    }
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
          if (u.value === 'location') return { binding: true, candidate: true };
        }
      }
    } else if (v === 'function' || v === 'class') {
      const nameTok = tokens[i + 1];
      if (nameTok && nameTok.type === 'id' && nameTok.value === 'location') return { binding: true, candidate: true };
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
          } else if (u.type === 'id' && u.value === 'location') return { binding: true, candidate: true };
        }
      }
    } else if (v === 'catch') {
      const open = tokens[i + 1];
      if (open && open.type === 'punct' && open.value === '(') {
        for (let j = i + 2; j < n; j++) {
          const u = tokens[j];
          if (u.type === 'punct' && u.value === ')') break;
          if (u.type === 'id' && u.value === 'location') return { binding: true, candidate: true };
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
        if (u.type === 'id' && u.value === 'location') return { binding: true, candidate: true };
      }
    } else if (v === 'export') {
      const next = tokens[i + 1];
      if (!next || next.type !== 'punct' || next.value !== '{') continue;
      for (let j = i + 2; j < n; j++) {
        const u = tokens[j];
        if (u.type === 'punct' && u.value === '}') break;
        if (u.type === 'id' && u.value === 'location') return { binding: true, candidate: true };
      }
    }
  }
  for (let i = 0; i < n; i++) {
    const t = tokens[i];
    if (t.type === 'punct' && t.value === '(') {
      const m = parenMatch ? parenMatch[i] : 0;
      if (!m) continue;
      const after = tokens[m];
      if (!after) continue;
      let paramsCandidate = false;
      if (after.type === 'punct' && after.value === '=>') {
        paramsCandidate = true;
      } else if (after.type === 'punct' && after.value === '{') {
        // Method or function definition such as `navigate(location) { ... }`.
        const before = tokens[i - 1];
        if (before && before.type === 'id' && !CONTROL_KEYWORDS.has(before.value)) paramsCandidate = true;
      }
      if (!paramsCandidate) continue;
      for (let j = i + 1; j < m - 1; j++) {
        const u = tokens[j];
        if (u.type === 'id' && u.value === 'location') return { binding: true, candidate: true };
      }
    }
  }
  return { binding: false, candidate };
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
  const tokenList = options.tokens || null;
  let tokenIndex = 0;
  let pos = 0;
  let prev = null;
  let prev2 = null;
  let prev3 = null;
  let prev4 = null;
  let pending = null;
  let out = '';
  let last = 0;

  function read() {
    let tok;
    if (pending) {
      tok = pending;
      pending = null;
    } else if (tokenList) {
      tok = tokenIndex < tokenList.length ? tokenList[tokenIndex++] : null;
    } else {
      tok = lexAt(code, pos, prev);
    }
    if (!tok) return null;
    if (!tokenList) pos = tok.end;
    prev4 = prev3;
    prev3 = prev2;
    prev2 = prev;
    prev = tok;
    return tok;
  }

  function peek() {
    if (!pending) {
      if (tokenList) pending = tokenIndex < tokenList.length ? tokenList[tokenIndex++] : null;
      else pending = lexAt(code, pos, prev);
    }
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
    const analysis = analyzeLocationTokens(tokens);
    if (analysis.binding || !analysis.candidate) return inner;
    return transform(inner, baseUrl, { modules: false, locations: true, classMembers: findClassMemberNames(tokens), tokens });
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
  if (!wantLocations) {
    if (!modules) return code;
    try {
      return transform(code, baseUrl, { modules: true, locations: false });
    } catch {
      return code;
    }
  }
  // Scripts without `import`/`export` get a cheap linear scan first; most of those have no
  // rewritable `location` and skip the tokenizer. Module scripts are tokenized once and the
  // same tokens drive binding detection and the rewrite.
  if (!modules) {
    let candidate = false;
    try {
      candidate = hasLocationCandidate(code);
    } catch {
      candidate = true;
    }
    if (!candidate) return code;
  }
  try {
    const tokens = tokenize(code);
    const analysis = analyzeLocationTokens(tokens);
    const locations = analysis.candidate && !analysis.binding;
    if (!modules && !locations) return code;
    const classMembers = locations ? findClassMemberNames(tokens) : null;
    return transform(code, baseUrl, { modules, locations, classMembers, tokens });
  } catch {
    return code;
  }
}

module.exports = { rewriteJsSpecifiers, isSpecifierRewritable };
