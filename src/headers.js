'use strict';

const {
  toProxyHref,
  originalFromProxyHref,
  rewriteRefreshValue,
  rewriteLinkHeader,
} = require('./urls');

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer',
  'transfer-encoding', 'upgrade', 'proxy-connection',
]);

// Headers that describe the original origin or original bytes. They break a rewritten proxy,
// so they are removed instead of forwarded.
const STRIP_RESPONSE = new Set([
  ...HOP_BY_HOP,
  'content-encoding', 'content-length', 'set-cookie', 'set-cookie2',
  'content-security-policy', 'content-security-policy-report-only',
  'x-frame-options', 'strict-transport-security', 'public-key-pins', 'public-key-pins-report-only',
  'expect-ct', 'cross-origin-opener-policy', 'cross-origin-embedder-policy',
  'cross-origin-resource-policy', 'origin-agent-cluster', 'permissions-policy', 'feature-policy',
  'x-xss-protection', 'x-permitted-cross-domain-policies', 'clear-site-data', 'alt-svc', 'nel',
  'referrer-policy',
  'report-to', 'reporting-endpoints',
  'access-control-allow-origin', 'access-control-allow-credentials', 'access-control-allow-headers',
  'access-control-allow-methods', 'access-control-expose-headers', 'access-control-max-age',
  'access-control-request-headers', 'access-control-request-method',
]);

const SKIP_REQUEST = new Set([
  ...HOP_BY_HOP,
  'host', 'cookie', 'origin', 'referer', 'accept-encoding', 'content-length', 'expect',
  'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'cdn-loop',
  'true-client-ip', 'cf-connecting-ip',
]);

function buildUpstreamHeaders(req, targetUrl, cookieHeader) {
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    const k = key.toLowerCase();
    if (SKIP_REQUEST.has(k) || k.startsWith('proxy-')) continue;
    headers[k] = Array.isArray(value) ? value.join(', ') : value;
  }
  if (cookieHeader) headers.cookie = cookieHeader;
  if (req.headers.origin) headers.origin = targetUrl.origin;
  const referer = req.headers.referer ? originalFromProxyHref(req.headers.referer) : null;
  if (referer) headers.referer = referer;
  return headers;
}

function rewriteUpstreamLocation(value, baseUrl) {
  if (!value) return value;
  return toProxyHref(value, baseUrl);
}

function buildBrowserHeaders(upstreamHeaders, targetUrl, options = {}) {
  const base = targetUrl.href;
  const out = {};
  for (const [key, rawValue] of upstreamHeaders.entries()) {
    const k = key.toLowerCase();
    if (k === 'set-cookie' || STRIP_RESPONSE.has(k)) continue;
    if (k === 'location' || k === 'content-location') {
      out[k] = rewriteUpstreamLocation(rawValue, base);
    } else if (k === 'refresh') {
      out[k] = rewriteRefreshValue(rawValue, base);
    } else if (k === 'link') {
      out[k] = rewriteLinkHeader(rawValue, base);
    } else if (k === 'content-type' && options.contentType) {
      out[k] = options.contentType;
    } else {
      out[k] = rawValue;
    }
  }
  if (options.contentType && !out['content-type']) out['content-type'] = options.contentType;
  // Root-relative fallback requests need the proxied page URL as Referer.
  out['referrer-policy'] = 'same-origin';
  return out;
}

module.exports = { HOP_BY_HOP, STRIP_RESPONSE, buildUpstreamHeaders, buildBrowserHeaders };
