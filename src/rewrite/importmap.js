'use strict';

const { toProxyHref } = require('../urls');

function isUrlLike(specifier) {
  return typeof specifier === 'string' && /^(?:\.{1,2}\/|\/|https?:\/\/)/i.test(specifier);
}

function mapTarget(value, baseUrl) {
  if (!isUrlLike(value)) return value;
  const rewritten = toProxyHref(value, baseUrl);
  return rewritten;
}

function rewriteImportMap(text, baseUrl) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return text;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return text;

  const rewriteEntries = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    for (const key of Object.keys(obj)) {
      if (typeof obj[key] === 'string') obj[key] = mapTarget(obj[key], baseUrl);
    }
  };

  if (data.imports) rewriteEntries(data.imports);
  if (data.scopes && typeof data.scopes === 'object') {
    const next = {};
    for (const [scopeKey, scopeMap] of Object.entries(data.scopes)) {
      rewriteEntries(scopeMap);
      const nextKey = isUrlLike(scopeKey) ? toProxyHref(scopeKey, baseUrl) : scopeKey;
      next[nextKey] = scopeMap;
    }
    data.scopes = next;
  }
  // Integrity hashes belong to the original module bytes, which are rewritten.
  if (data.integrity) delete data.integrity;
  return JSON.stringify(data);
}

module.exports = { rewriteImportMap, isUrlLike };
