'use strict';

process.env.NODE_ENV = 'test';
process.env.ALLOW_TEST_HOSTS = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { JobStore } = require('../lib/crawler/job-store');
const { CrawlManager } = require('../lib/crawler/crawl-manager');
const { normalizeConfig } = require('../lib/config');

test('progress is computed from actual completed and queued work', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sas-progress-'));
  try {
    const store = new JobStore(root);
    const manager = new CrawlManager(store);
    const job = store.create(normalizeConfig({}), 'https://example.com/');
    const updates = [];
    manager.addListener((event, payload) => {
      if (event === 'job:update' && payload.jobId === job.id) updates.push(payload);
    });
    manager.emitUpdate(job.id);
    assert.equal(updates[0].progress, 0);
    store.pushQueue(job.id, { url: 'https://example.com/a', type: 'page', status: 'pending', attempts: 0 });
    manager.emitUpdate(job.id);
    assert.equal(updates[1].progress, 0);
    store.incrementCounters(job.id, { pagesDone: 1 });
    manager.emitUpdate(job.id);
    assert.ok(updates[2].progress > 0 && updates[2].progress < 100);
    assert.equal(updates[2].counters.pagesDone, 1);
    store.update(job.id, { status: 'completed' });
    manager.emitUpdate(job.id);
    assert.equal(updates[3].progress, 100);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
