'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { saveToDisk } = require('./download-client');
const { createScope } = require('./scope');
const { collectSitemapUrls } = require('./sitemap');

function snapshotsDirectory(store, jobId) {
  return path.join(path.dirname(store.resolve(jobId, 'job.json')), 'snapshots');
}

function listSnapshots(store, jobId) {
  const job = store.read(jobId);
  return Array.isArray(job && job.snapshots) ? job.snapshots.slice() : [];
}

function createSnapshot(store, jobId, options = {}) {
  const job = store.read(jobId);
  if (!job) throw new Error('Job not found.');
  const snapshotId = crypto.randomBytes(8).toString('hex');
  const directory = snapshotsDirectory(store, jobId);
  fs.mkdirSync(directory, { recursive: true });
  const snapshot = {
    id: snapshotId,
    label: options.label || 'snapshot',
    createdAt: new Date().toISOString(),
    source: job.seedUrl,
    config: job.config,
    counters: job.counters,
    routeCoverage: job.routeCoverage || null,
    interactiveStates: Array.isArray(job.interactiveStates) ? job.interactiveStates.length : 0,
    validationScore: job.validationScore || null,
    completionEvaluation: job.completionEvaluation || null,
    archiveFile: job.archiveFile || null,
    archiveSize: job.archiveFile ? safeSize(store, job.archiveFile) : 0,
    resourceInventory: store.getCollection(jobId, 'inventory'),
    completed: store.getCollection(jobId, 'completed'),
    failed: store.getCollection(jobId, 'failed'),
    manifest: store.getCollection(jobId, 'manifest')
  };
  fs.writeFileSync(path.join(directory, snapshotId + '.json'), JSON.stringify(snapshot, null, 2));
  const snapshots = listSnapshots(store, jobId);
  snapshots.push({ id: snapshotId, label: snapshot.label, createdAt: snapshot.createdAt, validationScore: snapshot.validationScore, archiveFile: snapshot.archiveFile });
  const retention = Math.max(1, Number(job.config && job.config.snapshotRetention) || 10);
  const retained = snapshots.slice(-retention);
  if (snapshots.length > retained.length) {
    for (const removed of snapshots.slice(0, snapshots.length - retained.length)) {
      try { fs.rmSync(path.join(directory, removed.id + '.json'), { force: true }); } catch (error) { /* Best-effort cleanup. */ }
    }
  }
  store.update(jobId, { snapshots: retained });
  return snapshot;
}

function safeSize(store, archiveFile) {
  try {
    const archivePath = path.join(require('./archive-builder').SITES_DIRECTORY, archiveFile);
    return fs.statSync(archivePath).size;
  } catch (error) {
    return 0;
  }
}

function loadSnapshot(store, jobId, snapshotId) {
  const file = path.join(snapshotsDirectory(store, jobId), snapshotId + '.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function compareSnapshots(store, jobId, fromId, toId) {
  const from = loadSnapshot(store, jobId, fromId);
  const to = loadSnapshot(store, jobId, toId);
  const fromPages = new Set(from.completed || []);
  const toPages = new Set(to.completed || []);
  const fromAssets = new Map((from.resourceInventory || []).map((entry) => [entry.originalUrl, entry]));
  const toAssets = new Map((to.resourceInventory || []).map((entry) => [entry.originalUrl, entry]));
  const changedAssets = [];
  for (const [url, entry] of toAssets) {
    const previous = fromAssets.get(url);
    if (!previous) continue;
    if ((previous.contentHash || previous.size) !== (entry.contentHash || entry.size)) changedAssets.push(url);
  }
  return {
    from: fromId,
    to: toId,
    fromCreatedAt: from.createdAt,
    toCreatedAt: to.createdAt,
    addedPages: [...toPages].filter((url) => !fromPages.has(url)),
    removedPages: [...fromPages].filter((url) => !toPages.has(url)),
    changedPages: [...toPages].filter((url) => fromPages.has(url) && (from.manifest || {})[url] !== (to.manifest || {})[url]),
    addedAssets: [...toAssets.keys()].filter((url) => !fromAssets.has(url)),
    removedAssets: [...fromAssets.keys()].filter((url) => !toAssets.has(url)),
    changedAssets,
    validationDelta: (to.validationScore || 0) - (from.validationScore || 0),
    routeCoverageDelta: {
      total: ((to.routeCoverage && to.routeCoverage.total) || 0) - ((from.routeCoverage && from.routeCoverage.total) || 0),
      captured: ((to.routeCoverage && to.routeCoverage.captured) || 0) - ((from.routeCoverage && from.routeCoverage.captured) || 0)
    }
  };
}

async function incrementalUpdate(store, manager, jobId, options = {}) {
  const job = store.read(jobId);
  if (!job) throw new Error('Job not found.');
  const activeWaitStarted = Date.now();
  while (manager.active.has(jobId) && Date.now() - activeWaitStarted < 5000) {
    const existing = manager.active.get(jobId);
    if (existing && existing.promise) await existing.promise.catch(() => {});
    if (manager.active.has(jobId)) await new Promise((resolve) => setTimeout(resolve, 25));
  }
  if (manager.active.has(jobId)) throw new Error('This job is already running.');
  const before = createSnapshot(store, jobId, { label: 'pre-update' });
  const scope = createScope(job.seedUrl, job.config, { allowLocal: true });
  const robotsInfo = store.getCollection(jobId, 'robots') || {};
  const sitemapCandidates = Array.isArray(robotsInfo.sitemaps) && robotsInfo.sitemaps.length ? robotsInfo.sitemaps : [new URL('/robots.txt', job.seedUrl).href];
  try {
    const collected = await collectSitemapUrls(sitemapCandidates, {
      allowLocal: true,
      timeoutMs: Math.min(job.config.pageTimeoutMs || 15000, 10000),
      maxSitemaps: job.config.maxSitemaps || 3,
      maxSitemapPages: job.config.maxSitemapPages || 200,
      maxSitemapBytes: job.config.maxSitemapBytes || 52428800,
      maxSitemapDepth: job.config.maxSitemapDepth || 2,
      validateRedirect: (candidate) => scope.isInScope(candidate)
    });
    for (const pageUrl of collected.urls) {
      if (!scope.isInScope(pageUrl)) continue;
      const completed = store.getCollection(jobId, 'completed');
      if (completed.includes(pageUrl)) continue;
      const queue = store.queue(jobId);
      if (queue.some((item) => item.url === pageUrl)) continue;
      store.pushQueue(jobId, { url: pageUrl, type: 'page', depth: 1, referrer: job.seedUrl, status: 'pending', attempts: 0 });
    }
  } catch (error) {
    // Sitemap refresh failures should not corrupt the existing archive.
  }
  store.update(jobId, { status: 'running', error: null, finishedAt: null });
  const resumed = await manager.resume(jobId, { force: true });
  const completion = await waitForCompletion(manager, jobId);
  const after = createSnapshot(store, jobId, { label: 'post-update' });
  const comparison = compareSnapshots(store, jobId, before.id, after.id);
  return { before: before.id, after: after.id, completion, comparison };
}

function waitForCompletion(manager, jobId, timeout = 300000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { unsubscribe(); reject(new Error('Timed out waiting for incremental update.')); }, timeout);
    const unsubscribe = manager.addListener((event, payload) => {
      if ((event === 'job:complete' || event === 'job:error') && payload.jobId === jobId) {
        clearTimeout(timer);
        unsubscribe();
        resolve(payload);
      }
    });
  });
}

module.exports = { compareSnapshots, createSnapshot, incrementalUpdate, listSnapshots, loadSnapshot };
