'use strict';

// Decode text responses into a JS string so the rewriters work on characters, not bytes.
// Everything we rewrite is sent back as UTF-8.

function charsetFromContentType(contentType) {
  if (!contentType) return null;
  const m = /charset\s*=\s*["']?([^"';\s]+)/i.exec(contentType);
  return m ? m[1].trim() : null;
}

function sniffBom(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return 'utf-8';
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return 'utf-16le';
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return 'utf-16be';
  return null;
}

function sniffHtmlMeta(buf) {
  const head = Buffer.from(buf.subarray(0, Math.min(buf.length, 4096))).toString('latin1');
  let m = /<meta[^>]+charset\s*=\s*["']?\s*([a-zA-Z0-9._:-]+)/i.exec(head);
  if (m) return m[1];
  m = /<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([a-zA-Z0-9._:-]+)/i.exec(head);
  if (m) return m[1];
  return null;
}

function sniffCssCharset(buf) {
  const start = buf.subarray(0, 200).toString('latin1');
  const m = /^@charset\s+["']([^"']+)["']\s*;/i.exec(start);
  return m ? m[1] : null;
}

function decodeText(buf, contentType, kind) {
  const candidates = [];
  const fromHeader = charsetFromContentType(contentType);
  if (fromHeader) candidates.push(fromHeader);
  const bom = sniffBom(buf);
  if (bom) candidates.push(bom);
  if (kind === 'html') {
    const meta = sniffHtmlMeta(buf);
    if (meta) candidates.push(meta);
  }
  if (kind === 'css') {
    const cssCharset = sniffCssCharset(buf);
    if (cssCharset) candidates.push(cssCharset);
  }
  candidates.push('utf-8');

  for (const label of candidates) {
    try {
      const decoder = new TextDecoder(label);
      return { text: decoder.decode(buf).replace(/^\uFEFF/, ''), encoding: label.toLowerCase() };
    } catch {
      // Unsupported label: try the next candidate.
    }
  }
  return { text: buf.toString('utf8').replace(/^\uFEFF/, ''), encoding: 'utf-8' };
}

function withUtf8Charset(contentType, fallbackMime) {
  const base = (contentType || fallbackMime || 'text/plain').split(';')[0].trim() || fallbackMime || 'text/plain';
  return `${base}; charset=utf-8`;
}

module.exports = { decodeText, withUtf8Charset, charsetFromContentType };
