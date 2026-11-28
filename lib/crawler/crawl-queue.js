'use strict';

const crypto = require('crypto');

class CrawlQueue {
  constructor(store, jobId) {
    this.store = store;
    this.jobId = jobId;
    const completed = store.getCollection(jobId, 'completed');
    const queued = store.queue(jobId).map((item) => item.url);
    this.seen = new Set([...completed, ...queued]);
  }

  has(url) {
    return this.seen.has(url);
  }

  push(item) {
    if (!item || !item.url || this.seen.has(item.url)) return false;
    const entry = Object.assign({
      id: crypto.randomBytes(6).toString('hex'),
      type: 'asset',
      assetType: 'other',
      depth: 0,
      attempts: 0,
      status: 'pending',
      referrer: null
    }, item);
    this.store.pushQueue(this.jobId, entry);
    this.seen.add(item.url);
    return true;
  }

  next() {
    return this.store.dequeue(this.jobId);
  }

  complete(item) {
    this.store.removeQueue(this.jobId, item.url);
    this.store.addCompleted(this.jobId, item.url);
  }

  fail(item, error, retries) {
    this.store.removeQueue(this.jobId, item.url);
    this.store.addFailed(this.jobId, {
      url: item.url,
      type: item.type,
      assetType: item.assetType,
      depth: item.depth,
      attempts: item.attempts,
      referrer: item.referrer,
      error: error && error.message ? error.message : String(error),
      at: new Date().toISOString(),
      retried: false
    });
    if ((item.attempts || 0) <= retries) {
      this.store.pushQueue(this.jobId, Object.assign({}, item, { status: 'pending' }));
    }
  }

  requeue(item) {
    this.store.removeQueue(this.jobId, item.url);
    this.store.pushQueue(this.jobId, Object.assign({}, item, { status: 'pending' }));
  }

  discard(item) {
    this.store.removeQueue(this.jobId, item.url);
  }

  counts() {
    return this.store.queueCounts(this.jobId);
  }

  clearPending() {
    return this.store.clearPending(this.jobId);
  }

  requeueActive() {
    return this.store.requeueActive(this.jobId);
  }
}

module.exports = { CrawlQueue };
