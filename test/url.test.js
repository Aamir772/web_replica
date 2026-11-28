'use strict';

process.env.NODE_ENV = 'test';
process.env.ALLOW_TEST_HOSTS = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeUrl, canonicalKey, safeSegments } = require('../lib/crawler/url-normalizer');
const { createScope } = require('../lib/crawler/scope');
const { normalizeConfig } = require('../lib/config');
const { parseRobots, createRobotsChecker } = require('../lib/crawler/robots');

test('URL normalization removes fragments, default ports and sorts query strings', () => {
  assert.equal(normalizeUrl('HTTPS://Example.COM:443/a/../b?z=1&a=2#frag'), 'https://example.com/b?a=2&z=1');
  assert.equal(normalizeUrl('javascript:alert(1)'), null);
  assert.equal(normalizeUrl(''), null);
});

test('canonical keys deduplicate equivalent URLs', () => {
  assert.equal(canonicalKey('https://example.com/?b=2&a=1'), canonicalKey('https://example.com/?a=1&b=2'));
  assert.notEqual(canonicalKey('https://example.com/a'), canonicalKey('https://example.com/b'));
});

test('path segments cannot escape the archive root', () => {
  const segments = safeSegments(new URL('https://example.com/../../etc/passwd'));
  assert.ok(segments.every((segment) => !segment.includes('..') && !segment.includes('/')));
});

test('scope validation respects allowed hosts and subdomain option', () => {
  const config = normalizeConfig({ allowedDomains: ['cdn.example.org'] });
  const scope = createScope('https://example.com/', config);
  assert.equal(scope.isInScope('https://example.com/page'), true);
  assert.equal(scope.isInScope('https://a.example.com/page'), false);
  assert.equal(scope.isInScope('https://cdn.example.org/a.css'), true);
  assert.equal(scope.isInScope('https://other.org/'), false);
  assert.equal(scope.isInScope('https://example.com:8080/'), false);
  assert.equal(scope.isInScope('https://user@example.com/'), false);
  const withSubdomains = createScope('https://example.com/', normalizeConfig({ includeSubdomains: true }));
  assert.equal(withSubdomains.isInScope('https://a.example.com/page'), true);
});

test('configuration is clamped to conservative hard limits', () => {
  const config = normalizeConfig({ maxDepth: 999, maxPages: -3, concurrency: 500, robots: 'respect' });
  assert.equal(config.maxDepth, 10);
  assert.equal(config.maxPages, 1);
  assert.equal(config.concurrency, 10);
  assert.throws(() => normalizeConfig({ robots: 'maybe' }), /robots/);
});

test('robots rules use longest match and crawl-delay', () => {
  const parsed = parseRobots('User-agent: *\nDisallow: /private/\nAllow: /private/public/\nCrawl-delay: 2\n');
  const checker = createRobotsChecker(parsed);
  assert.equal(checker.isAllowed('https://example.com/page'), true);
  assert.equal(checker.isAllowed('https://example.com/private/file'), false);
  assert.equal(checker.isAllowed('https://example.com/private/public/file'), true);
  assert.equal(checker.crawlDelay(), 2);
});
