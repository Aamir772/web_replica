'use strict';

const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');
const { validateZip } = require('./archive-validator');

function listFiles(directory) {
  if (!fs.existsSync(directory)) return [];
  const files = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(target));
    else files.push(target);
  }
  return files;
}

function relativeArchivePath(filesDirectory, file) {
  return path.relative(filesDirectory, file).split(path.sep).join('/');
}

function isLocalReference(value) {
  return typeof value === 'string' && value && !/^[a-z][a-z0-9+.-]*:/i.test(value) && !value.startsWith('#') && !value.startsWith('data:') && !value.startsWith('mailto:') && !value.startsWith('tel:');
}

function collectReferences(html) {
  const $ = cheerio.load(String(html || ''));
  const refs = [];
  $('a[href], img[src], script[src], link[href], source[src], video[src], audio[src], iframe[src]').each((index, element) => {
    const value = $(element).attr('href') || $(element).attr('src');
    if (value) refs.push(value);
  });
  $('[style]').each((index, element) => {
    const value = $(element).attr('style') || '';
    for (const match of value.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)) refs.push(match[2]);
  });
  $('style').each((index, element) => {
    const value = $(element).html() || '';
    for (const match of value.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)) refs.push(match[2]);
  });
  for (const match of String(html || '').matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)) refs.push(match[2]);
  for (const match of String(html || '').matchAll(/@import\s+(?:url\(\s*)?(['"])([^'"]+)\1/gi)) refs.push(match[2]);
  return refs;
}

function countUnrewritten(filesDirectory, manifestEntries) {
  let count = 0;
  const urls = Object.keys(manifestEntries || {});
  for (const file of listFiles(filesDirectory)) {
    if (!/\.(html?|css)$/i.test(file)) continue;
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch (error) { continue; }
    for (const url of urls) {
      if (text.includes(url)) count++;
    }
  }
  return count;
}

function countExternalDependencies(filesDirectory, seedHost) {
  const external = new Set();
  for (const file of listFiles(filesDirectory)) {
    if (!/\.(html?|css)$/i.test(file)) continue;
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch (error) { continue; }
    const refs = collectReferences(text);
    for (const ref of refs) {
      if (/^https?:\/\//i.test(ref)) {
        try {
          const host = new URL(ref).hostname;
          if (host && host !== seedHost) external.add(host);
        } catch (error) {
          // Ignore malformed references.
        }
      }
    }
  }
  return Array.from(external);
}

function countBrokenLinks(filesDirectory) {
  let broken = 0;
  for (const file of listFiles(filesDirectory)) {
    if (!/\.(html?|css)$/i.test(file)) continue;
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch (error) { continue; }
    const dir = path.dirname(file);
    for (const ref of collectReferences(text)) {
      if (!isLocalReference(ref)) continue;
      const target = path.resolve(dir, ref.split('?')[0].split('#')[0]);
      if (!target.startsWith(filesDirectory)) continue;
      if (!fs.existsSync(target)) broken++;
    }
  }
  return broken;
}

async function generateFidelityReport(store, jobId, details = {}) {
  const job = store.read(jobId);
  if (!job) throw new Error('Job not found.');
  const filesDirectory = store.filesPath(jobId);
  const failed = store.getCollection(jobId, 'failed');
  const manifest = store.getCollection(jobId, 'manifest');
  const inventory = store.getCollection(jobId, 'inventory');
  const completed = store.getCollection(jobId, 'completed');
  const zipPath = job.archiveFile ? path.join(__dirname, '..', '..', 'public', 'sites', job.archiveFile) : null;
  const zipValidation = await validateZip(zipPath);
  const seedHost = new URL(job.seedUrl).hostname;
  const pagesDiscovered = job.counters.pagesDiscovered || completed.length || 0;
  const pagesCaptured = job.counters.pagesDone || 0;
  const renderedPages = job.counters.renderedPages || 0;
  const staticPages = Math.max(0, pagesCaptured - renderedPages);
  const assetsDiscovered = job.counters.assetsDiscovered || inventory.length || 0;
  const assetsCaptured = job.counters.assetsDone || 0;
  const missingAssets = Math.max(0, assetsDiscovered - assetsCaptured);
  const brokenLinks = countBrokenLinks(filesDirectory);
  const unrewritten = countUnrewritten(filesDirectory, manifest);
  const externalDependencies = countExternalDependencies(filesDirectory, seedHost);
  const failedResources = failed.length;
  const pagesRatio = pagesDiscovered > 0 ? pagesCaptured / pagesDiscovered : (pagesCaptured > 0 ? 1 : 0);
  const assetsRatio = assetsDiscovered > 0 ? assetsCaptured / assetsDiscovered : (assetsCaptured > 0 ? 1 : 0);
  let score = 100;
  score -= Math.min(30, failedResources * 5);
  score -= Math.round((1 - pagesRatio) * 20);
  score -= Math.round((1 - assetsRatio) * 20);
  score -= Math.min(20, brokenLinks * 5);
  score -= Math.min(10, unrewritten * 2);
  if (!zipValidation.ok) score -= 20;
  if (job.counters.pagesFailed > 0) score -= Math.min(10, job.counters.pagesFailed * 2);
  score = Math.max(0, Math.min(100, score));
  const report = {
    jobId: job.id,
    seedUrl: job.seedUrl,
    generatedAt: new Date().toISOString(),
    summary: {
      pagesDiscovered,
      pagesCaptured,
      renderedPages,
      staticPages,
      assetsDiscovered,
      assetsCaptured,
      missingAssets,
      failedResources,
      brokenInternalLinks: brokenLinks,
      unrewrittenReferences: unrewritten,
      externalDependencies: externalDependencies.length,
      zipValidation
    },
    externalDependencies,
    fidelityScore: score,
    scoreExplanation: {
      base: 100,
      deductions: {
        failedResources: Math.min(30, failedResources * 5),
        incompletePages: Math.round((1 - pagesRatio) * 20),
        incompleteAssets: Math.round((1 - assetsRatio) * 20),
        brokenLinks: Math.min(20, brokenLinks * 5),
        unrewrittenReferences: Math.min(10, unrewritten * 2),
        zipValidation: zipValidation.ok ? 0 : 20,
        pageFailures: Math.min(10, job.counters.pagesFailed * 2)
      },
      note: 'The score is an estimate based on measurable capture and reconstruction criteria. It is not proof of exact replication.'
    },
    visualValidation: details.visualValidation || { available: false, reason: 'Visual comparison was not run.' },
    limitations: [
      'The archive is a best-effort snapshot of publicly accessible content.',
      'Server-side functionality, APIs, sessions and dynamic application state are not preserved.',
      'External dependencies may remain referenced and unavailable offline.',
      'Browser rendering captures the DOM after load but not full application state.'
    ]
  };
  const reportPath = store.filePath(jobId, 'fidelity-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  return report;
}

module.exports = { generateFidelityReport, countBrokenLinks, countExternalDependencies, countUnrewritten };
