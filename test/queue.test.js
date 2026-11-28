'use strict';

process.env.NODE_ENV = 'test';
process.env.ALLOW_TEST_HOSTS = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { JobStore } = require('../lib/crawler/job-store');
const { CrawlQueue } = require('../lib/crawler/crawl-queue');
const { normalizeConfig } = require('../lib/config');

test('persistent queue deduplicates, tracks state and survives restart', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sas-queue-'));
  try {
    const store = new JobStore(root);
    const job = store.create(normalizeConfig({}), 'https://example.com/');
    const queue = new CrawlQueue(store, job.id);
    assert.equal(queue.push({ url: 'https://example.com/', type: 'page' }), true);
    assert.equal(queue.push({ url: 'https://example.com/', type: 'page' }), false);
    const item = queue.next();
    assert.equal(item.attempts, 1);
    assert.equal(queue.counts().active, 1);

    const restarted = new CrawlQueue(store, job.id);
    assert.equal(restarted.has(item.url), true);
    restarted.complete(item);
    assert.equal(store.isCompleted(job.id, item.url), true);
    assert.equal(restarted.counts().active, 0);

    restarted.push({ url: 'https://example.com/b.css', type: 'asset', assetType: 'css' });
    const failedItem = restarted.next();
    restarted.fail(failedItem, new Error('network error'), 1);
    assert.equal(restarted.counts().pending, 1);
    const retryItem = restarted.next();
    assert.equal(retryItem.attempts, 2);
    assert.equal(store.getCollection(job.id, 'failed').length, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('failed items can be requeued without downloading completed URLs again', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sas-queue-'));
  try {
    const store = new JobStore(root);
    const job = store.create(normalizeConfig({}), 'https://example.com/');
    const queue = new CrawlQueue(store, job.id);
    queue.push({ url: 'https://example.com/', type: 'page' });
    queue.complete(queue.next());
    queue.push({ url: 'https://example.com/broken.css', type: 'asset', assetType: 'css' });
    const item = queue.next();
    queue.fail(item, new Error('404'), 0);
    assert.equal(queue.counts().pending, 0);
    const retried = store.retryFailed(job.id);
    assert.equal(retried, 1);
    assert.equal(queue.counts().pending, 1);
    assert.equal(store.isCompleted(job.id, 'https://example.com/'), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
