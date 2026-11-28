'use strict';

const dns = require('dns').promises;
const http = require('http');
const https = require('https');
const net = require('net');

const MAX_URL_LENGTH = 2048;
const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.test', '.invalid'];

function localTestingEnabled() {
  return process.env.NODE_ENV === 'test' && process.env.ALLOW_TEST_HOSTS === '1';
}

function normalizeIp(address) {
  if (typeof address !== 'string') return null;
  const value = address.trim().split('%')[0].toLowerCase();
  const family = net.isIP(value);
  if (!family) return null;
  return { address: value, family };
}

function normalizeAddressRecord(record) {
  if (!record || typeof record !== 'object') return null;
  const parsed = normalizeIp(record.address);
  const family = Number(record.family);
  if (!parsed || parsed.family !== family) return null;
  return parsed;
}

function mappedIpv4(address) {
  if (!address.startsWith('::ffff:')) return null;
  const tail = address.slice('::ffff:'.length);
  if (net.isIPv4(tail)) return tail;
  const parts = tail.split(':');
  if (parts.length === 2 && parts.every((part) => /^[0-9a-f]{1,4}$/i.test(part))) {
    const high = parseInt(parts[0], 16);
    const low = parseInt(parts[1], 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join('.');
  }
  return '';
}

function addressIsUnsafe(address, family) {
  const parsed = normalizeIp(address);
  if (!parsed) return true;
  if (family !== undefined && Number(family) !== parsed.family) return true;
  const value = parsed.address;
  if (parsed.family === 4) {
    const parts = value.split('.').map(Number);
    if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
    const [a, b, c] = parts;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && (b === 0 || b === 168)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && c === 100) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    return false;
  }
  const mapped = mappedIpv4(value);
  if (mapped === '') return true;
  if (mapped) return addressIsUnsafe(mapped, 4);
  if (value === '::' || value === '::1' || value === '::ffff') return true;
  if (/^0+(:0+){6}:1$/.test(value)) return true;
  if (value.startsWith('fe80:') || value.startsWith('fc') || value.startsWith('fd') || value.startsWith('ff')) return true;
  if (value.startsWith('2001:db8:') || value.startsWith('2001:0:')) return true;
  if (value.startsWith('64:ff9b:')) return true;
  return false;
}

function hostnameIsBlocked(hostname) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (!host || host.length > 253) return true;
  if (host === 'localhost' || BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  if (!host.includes('.') && !localTestingEnabled()) return true;
  if (net.isIP(host)) return true;
  return false;
}

async function validateTarget(input, options = {}) {
  const allowLocal = Boolean(options.allowLocal) && localTestingEnabled();
  if (typeof input !== 'string' || !input.trim() || input.length > MAX_URL_LENGTH) {
    throw new Error('URL is missing or too long (maximum 2048 characters).');
  }
  const raw = input.trim();
  if (/[\u0000-\u001f\u007f]/.test(raw)) throw new Error('The URL contains invalid characters.');
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : 'https://' + raw);
  } catch (error) {
    throw new Error('Please enter a valid website URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only HTTP and HTTPS are allowed.');
  if (url.username || url.password) throw new Error('URLs containing credentials are not allowed.');
  const standardPort = (url.protocol === 'http:' && url.port === '80') || (url.protocol === 'https:' && url.port === '443') || !url.port;
  if (!standardPort && !allowLocal) throw new Error('Only standard HTTP and HTTPS ports are allowed.');
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (hostname !== url.hostname) url.hostname = hostname;
  if (!allowLocal && hostnameIsBlocked(hostname)) throw new Error('Local, internal or IP-address hosts are blocked.');
  if (allowLocal && net.isIP(hostname)) {
    const parsed = normalizeIp(hostname);
    if (!parsed) throw new Error('The host contains a malformed IP address.');
    return { url, addresses: [parsed] };
  }
  let results;
  try {
    results = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch (error) {
    throw new Error('The hostname "' + hostname + '" could not be resolved (' + (error.code || error.message) + ').');
  }
  if (!Array.isArray(results) || !results.length) throw new Error('The hostname "' + hostname + '" returned no addresses.');
  const addresses = results.map(normalizeAddressRecord);
  if (addresses.some((entry) => !entry)) throw new Error('The hostname "' + hostname + '" returned a malformed DNS address.');
  if (addresses.some((entry) => addressIsUnsafe(entry.address, entry.family)) && !allowLocal) {
    throw new Error('The domain resolves to a restricted or non-public address.');
  }
  return { url, addresses };
}

function agentFor(url, addresses, options = {}) {
  const allowLocal = Boolean(options.allowLocal) && localTestingEnabled();
  const records = Array.isArray(addresses) ? addresses.map(normalizeAddressRecord) : [];
  if (!records.length) throw new Error('No valid network address is available for this host.');
  if (records.some((entry) => !entry)) throw new Error('A malformed DNS address was supplied.');
  const safe = records.filter((entry) => allowLocal || !addressIsUnsafe(entry.address, entry.family));
  if (!safe.length) throw new Error('All resolved addresses are restricted or non-public.');
  const target = safe[0];
  const Agent = url.protocol === 'https:' ? https.Agent : http.Agent;
  return new Agent({
    keepAlive: false,
    lookup: (lookupHostname, lookupOptions, callback) => {
      const done = typeof lookupOptions === 'function' ? lookupOptions : callback;
      const all = Boolean(lookupOptions && lookupOptions.all);
      process.nextTick(() => {
        if (all) done(null, [{ address: target.address, family: target.family }]);
        else done(null, target.address, target.family);
      });
    }
  });
}

function localAllowed(options = {}) {
  return Boolean(options.allowLocal) && localTestingEnabled();
}

module.exports = {
  addressIsUnsafe,
  agentFor,
  hostnameIsBlocked,
  localAllowed,
  localTestingEnabled,
  normalizeAddressRecord,
  validateTarget
};
