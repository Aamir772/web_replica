'use strict';

process.env.NODE_ENV = 'test';
process.env.ALLOW_TEST_HOSTS = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const dns = require('dns').promises;
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { addressIsUnsafe, agentFor, validateTarget } = require('../lib/security/url-security');
const { saveToDisk } = require('../lib/crawler/download-client');
const { createScope } = require('../lib/crawler/scope');
const { normalizeConfig } = require('../lib/config');

async function withLookup(handler, fn) {
  const original = dns.lookup;
  dns.lookup = typeof handler === 'function' ? handler : async () => handler;
  try {
    return await fn();
  } finally {
    dns.lookup = original;
  }
}

test('private and reserved IP ranges are rejected', () => {
  for (const ip of ['10.0.0.1', '127.0.0.1', '192.168.1.1', '172.16.0.1', '169.254.1.1', '0.0.0.0', '224.0.0.1']) {
    assert.equal(addressIsUnsafe(ip, 4), true, ip);
  }
  assert.equal(addressIsUnsafe('93.184.216.34', 4), false);
  assert.equal(addressIsUnsafe('::1', 6), true);
  assert.equal(addressIsUnsafe('fc00::1', 6), true);
});

test('target validation blocks unsafe URLs', async () => {
  await assert.rejects(() => validateTarget('ftp://example.com/file'), /HTTP and HTTPS/);
  await assert.rejects(() => validateTarget('https://user:pass@example.com/'), /credentials/);
  await assert.rejects(() => validateTarget('https://example.com:8080/'), /ports/);
  await assert.rejects(() => validateTarget('http://localhost/'), /Local, internal/);
  await assert.rejects(() => validateTarget('http://10.0.0.5/'), /Local, internal/);
  await assert.rejects(() => validateTarget('https://example.com/\u0000'), /invalid characters/);
});

test('validated agent pins DNS to the approved address', () => {
  const url = new URL('https://example.com/');
  const agent = agentFor(url, [{ address: '93.184.216.34', family: 4 }]);
  const lookup = agent.options.lookup;
  return new Promise((resolve, reject) => {
    lookup('example.com', {}, (error, address, family) => {
      if (error) return reject(error);
      assert.equal(address, '93.184.216.34');
      assert.equal(family, 4);
      resolve();
    });
  });
});

test('redirects are revalidated and scope-checked before download', async () => {
  const server = http.createServer((request, response) => {
    if (request.url === '/redirect') {
      response.writeHead(302, { location: '/target' });
      response.end();
      return;
    }
    if (request.url === '/private-redirect') {
      response.writeHead(302, { location: 'http://192.168.1.10/' });
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('saved');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const scope = createScope(base + '/', normalizeConfig({}), { allowLocal: true });
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sas-security-'));
  try {
    const result = await saveToDisk(base + '/redirect', path.join(directory, 'ok.txt'), {
      allowLocal: true,
      validateRedirect: (candidate) => scope.isInScope(candidate)
    });
    assert.equal(result.bytes, 5);
    await assert.rejects(
      () => saveToDisk(base + '/private-redirect', path.join(directory, 'bad.txt'), {
        allowLocal: true,
        validateRedirect: (candidate) => scope.isInScope(candidate)
      }),
      /restricted|scope/
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  }
});

test('malformed IPv6 DNS records never reach the socket lookup (Quran.com regression)', async () => {
  assert.equal(addressIsUnsafe(undefined, 6), true);
  assert.equal(addressIsUnsafe(undefined), true);
  assert.throws(
    () => agentFor(new URL('https://quran.com/'), [{ address: undefined, family: 6 }]),
    /malformed DNS address/i
  );
  await withLookup([{ address: undefined, family: 6 }], async () => {
    await assert.rejects(
      () => validateTarget('https://quran.com/'),
      /malformed DNS address/i
    );
  });
});

test('resolver failures produce clear errors', async () => {
  await withLookup(async () => {
    const error = new Error('getaddrinfo ENOTFOUND');
    error.code = 'ENOTFOUND';
    throw error;
  }, async () => {
    await assert.rejects(
      () => validateTarget('https://quran.com/'),
      /quran\.com.*ENOTFOUND/i
    );
  });
});

test('IPv4 and IPv6 validation handles public, private and malformed addresses', () => {
  assert.equal(addressIsUnsafe('93.184.216.34', 4), false);
  assert.equal(addressIsUnsafe('172.67.68.105', 4), false);
  assert.equal(addressIsUnsafe('172.16.0.1', 4), true);
  assert.equal(addressIsUnsafe('2606:4700::1111', 6), false);
  assert.equal(addressIsUnsafe('::1', 6), true);
  assert.equal(addressIsUnsafe('fc00::1', 6), true);
  assert.equal(addressIsUnsafe('fe80::1', 6), true);
  assert.equal(addressIsUnsafe('ff02::1', 6), true);
  assert.equal(addressIsUnsafe('2001:db8::1', 6), true);
  assert.equal(addressIsUnsafe('::ffff:127.0.0.1', 6), true);
  assert.equal(addressIsUnsafe('::ffff:7f00:1', 6), true);
  assert.equal(addressIsUnsafe('not-an-ip', 6), true);
  assert.equal(addressIsUnsafe('93.184.216.34', 6), true);
});

test('pinned lookup supports all-address callbacks and rejects malformed records', async () => {
  const url = new URL('https://quran.com/');
  assert.throws(
    () => agentFor(url, [{ address: 'not-an-ip', family: 6 }]),
    /malformed DNS address/i
  );
  const agent = agentFor(url, [{ address: '2606:4700::1111', family: 6 }]);
  const addresses = await new Promise((resolve, reject) => {
    agent.options.lookup('quran.com', { all: true }, (error, records) => {
      if (error) return reject(error);
      resolve(records);
    });
  });
  assert.deepEqual(addresses, [{ address: '2606:4700::1111', family: 6 }]);
});

test('redirects to invalid destinations and unresolved hosts are rejected', async () => {
  const server = http.createServer((request, response) => {
    if (request.url === '/bad-protocol') {
      response.writeHead(302, { location: 'ftp://example.com/file' });
      response.end();
      return;
    }
    if (request.url === '/unresolved-redirect') {
      response.writeHead(302, { location: 'http://unresolved.example/' });
      response.end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('saved');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sas-redirect-'));
  try {
    await assert.rejects(
      () => saveToDisk(base + '/bad-protocol', path.join(directory, 'bad.txt'), { allowLocal: true }),
      /HTTP or HTTPS/i
    );
    await withLookup(async (hostname) => {
      if (hostname !== 'unresolved.example') return [{ address: '93.184.216.34', family: 4 }];
      const error = new Error('getaddrinfo ENOTFOUND');
      error.code = 'ENOTFOUND';
      throw error;
    }, async () => {
      await assert.rejects(
        () => saveToDisk(base + '/unresolved-redirect', path.join(directory, 'dns.txt'), { allowLocal: true }),
        /unresolved\.example.*ENOTFOUND/i
      );
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  }
});
