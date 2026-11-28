'use strict';

const fs = require('fs');
const LIMITATIONS = Object.freeze([
  'This archive is a best-effort snapshot, not a complete offline clone of the website.',
  'Server-side APIs, databases, login sessions, payments and interactive features are not archived.',
  'Resources blocked by robots.txt, access controls, licensing, paywalls or network errors are missing.',
  'JavaScript that depends on live endpoints may not work without the original site.',
  'Browser rendering is optional and is skipped when Playwright or Chromium is unavailable.',
  'Only publicly accessible resources the user is authorized to archive were requested.'
]);

function generateReport(store, jobId, details = {}) {
  const job = store.read(jobId);
  if (!job) throw new Error('Job not found.');
  const inventory = store.getCollection(jobId, 'inventory');
  const failed = store.getCollection(jobId, 'failed');
  const manifest = store.getCollection(jobId, 'manifest');
  const robots = store.getCollection(jobId, 'robots');
  const finishedAt = new Date().toISOString();
  const elapsedMs = new Date(finishedAt).getTime() - new Date(job.startedAt).getTime();
  const report = {
    jobId: job.id,
    seedUrl: job.seedUrl,
    status: job.status,
    startedAt: job.startedAt,
    finishedAt,
    elapsedMs,
    config: job.config,
    robots,
    summary: {
      pagesDownloaded: job.counters.pagesDone,
      pagesFailed: job.counters.pagesFailed,
      assetsDownloaded: job.counters.assetsDone,
      assetsFailed: job.counters.assetsFailed,
      failedResources: failed.length,
      totalBytes: job.counters.bytesDownloaded,
      queuedAtFinish: store.queue(jobId).length,
      rewrittenFiles: (details.rewrite && details.rewrite.rewritten) || 0,
      skippedRewrites: (details.rewrite && details.rewrite.skipped) || 0,
      renderedPages: details.renderedPages || 0,
      archiveFile: job.archiveFile || null
    },
    missing: failed.map((entry) => ({ url: entry.url, reason: entry.error, type: entry.type })),
    limitations: LIMITATIONS.slice(),
    notes: details.notes || []
  };
  fs.writeFileSync(store.filePath(jobId, 'crawl-report.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(store.filePath(jobId, 'failed-resources.json'), JSON.stringify(failed, null, 2));
  fs.writeFileSync(store.filePath(jobId, 'asset-inventory.json'), JSON.stringify(inventory, null, 2));
  fs.writeFileSync(store.filePath(jobId, 'metadata.json'), JSON.stringify({
    tool: 'Site Archive Studio',
    version: '1.0.0',
    jobId: job.id,
    seedUrl: job.seedUrl,
    createdAt: job.createdAt,
    finishedAt,
    localPathMap: manifest,
    integrityNote: 'Paths are mapped deterministically from URLs; some filenames include a short URL hash to avoid collisions.'
  }, null, 2));
  return report;
}

module.exports = { LIMITATIONS, generateReport };
