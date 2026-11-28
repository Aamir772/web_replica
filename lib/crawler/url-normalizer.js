'use strict';

const MAX_SEGMENTS = 12;

function normalizeUrl(input, base) {
  if (typeof input !== 'string' || !input.trim()) return null;
  const value = input.trim();
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  let url;
  try {
    url = base ? new URL(value, base) : new URL(value);
  } catch (error) {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  url.hash = '';
  url.hostname = url.hostname.toLowerCase();
  if ((url.protocol === 'http:' && url.port === '80') || (url.protocol === 'https:' && url.port === '443')) url.port = '';
  const pairs = Array.from(url.searchParams.entries());
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const params = new URLSearchParams();
  for (const [key, value] of pairs) params.append(key, value);
  url.search = params.toString();
  return url.href;
}

function canonicalKey(input, base) {
  return normalizeUrl(input, base);
}

function safeSegments(url) {
  const segments = [];
  for (const raw of url.pathname.split('/').filter(Boolean).slice(0, MAX_SEGMENTS)) {
    let segment = raw;
    try {
      segment = decodeURIComponent(raw);
    } catch (error) {
      segment = raw;
    }
    segment = segment.replace(/[\u0000-\u001f\u007f]+/g, '').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 80);
    segments.push(segment || 'part');
  }
  return segments;
}

module.exports = { canonicalKey, normalizeUrl, safeSegments };
