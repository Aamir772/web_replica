'use strict';

const net = require('net');
const { localAllowed } = require('../security/url-security');

function normalizeDomain(value) {
  return String(value || '').toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
}

function createScope(seedUrl, config, options = {}) {
  const seedHost = new URL(seedUrl).hostname.toLowerCase();
  const allowed = new Set([seedHost]);
  for (const domain of config.allowedDomains || []) allowed.add(normalizeDomain(domain));

  function isInScope(input) {
    const href = typeof input === 'string' ? input : input && input.href;
    if (!href) return false;
    let url;
    try {
      url = new URL(href);
    } catch (error) {
      return false;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (url.username || url.password || (url.port && !localAllowed(options))) return false;
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (!localAllowed(options) && (net.isIP(host) || hostnameBlocked(host))) return false;
    for (const domain of allowed) {
      if (host === domain) return true;
      if (config.includeSubdomains && host.endsWith('.' + domain)) return true;
    }
    return false;
  }

  return { allowedDomains: Array.from(allowed), isInScope, seedHost };
}

function hostnameBlocked(host) {
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  return !host.includes('.');
}

module.exports = { createScope, normalizeDomain };
