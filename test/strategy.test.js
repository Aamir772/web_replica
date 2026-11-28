'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { classifySite } = require('../lib/strategy/site-classifier');
const { buildStrategy } = require('../lib/strategy/strategy-engine');
const { RouteCoverageManager } = require('../lib/strategy/route-coverage');
const { AdaptiveRetryManager } = require('../lib/strategy/adaptive-retry');
const { ResourceManager } = require('../lib/strategy/resource-manager');
const { evaluateCompletion } = require('../lib/strategy/completion-evaluator');

test('site classifier produces evidence-based classification', () => {
  const profile = { requiresJavaScript: true, scriptCount: 12, linkCount: 5, hasNoscript: true, sitemapAvailable: true, assetCounts: { script: 12, image: 4 } };
  const html = '<html><body><div id="root"></div><script src="/_next/static/chunks/main.js"></script></body></html>';
  const classification = classifySite(profile, html, {});
  assert.equal(classification.classification, 'single-page-application');
  assert.ok(classification.confidence >= 50);
  assert.ok(Array.isArray(classification.evidence));
  assert.ok(classification.recommendedStrategy.browserRendering);
});

test('strategy engine explains selected and unselected methods', () => {
  const classification = classifySite({ requiresJavaScript: false, scriptCount: 2, linkCount: 20, hasNoscript: false, sitemapAvailable: true, assetCounts: {} }, '<html><body><a href="/docs">Docs</a></body></html>', {});
  const strategy = buildStrategy(classification, {}, { maxPages: 10 }, { browserAvailable: true });
  assert.ok(strategy.selectedMethods.includes('http-capture'));
  assert.ok(Array.isArray(strategy.reasons));
  assert.equal(strategy.browserAvailable, true);
  assert.equal(typeof strategy.effectiveConfig.browserRendering, 'boolean');
});

test('route coverage manager tracks and prioritizes routes', () => {
  const manager = new RouteCoverageManager();
  assert.equal(manager.add('https://example.com/', 'navigation', 0), true);
  assert.equal(manager.add('https://example.com/', 'navigation', 0), false);
  manager.add('https://example.com/docs', 'sitemap', 1);
  manager.mark('https://example.com/', 'captured');
  const summary = manager.summary();
  assert.equal(summary.total, 2);
  assert.equal(summary.captured, 1);
  assert.equal(manager.pending()[0].url, 'https://example.com/docs');
});

test('adaptive retry manager enforces retry limits', () => {
  const manager = new AdaptiveRetryManager({ maxRetries: 1 });
  assert.equal(manager.canRetry('missing-assets'), true);
  manager.record('missing-assets', 'retried');
  assert.equal(manager.canRetry('missing-assets'), false);
  assert.equal(manager.isRecoverable('unknown-issue'), false);
});

test('resource manager stays within configured limits', () => {
  const manager = new ResourceManager({ maxConcurrency: 4, maxMemoryMB: 100000 });
  assert.equal(manager.adjustConcurrency(8, 5), 4);
  assert.equal(manager.adjustConcurrency(2, 200), 2);
  assert.equal(typeof manager.usage().rssMB, 'number');
  assert.equal(manager.withinMemoryLimit(), true);
});

test('completion evaluator distinguishes capture and validation states', () => {
  const job = { config: { browserRendering: true }, counters: { pagesDone: 2, assetsDone: 3, renderedPages: 2 } };
  const report = { summary: { overallScore: 85, categories: { visual: 90, content: 88, structural: 85, assets: 95, links: 100, offline: 90 } } };
  const result = evaluateCompletion(job, report);
  assert.equal(result.downloadSuccess, true);
  assert.equal(result.captureSuccess, true);
  assert.equal(result.validationSuccess, true);
  assert.equal(result.finalStatus, 'completed');
});
