'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { BrowserRenderer } = require('../crawler/browser-renderer');
const { createScope } = require('../crawler/scope');
const { startPreviewServer } = require('../crawler/preview-server');
const { comparePngBuffers } = require('./visual-compare');
const { compareStructural, compareContent } = require('./structural-compare');
const { validateAssets, validateLinks } = require('./asset-validator');
const { validateOffline } = require('./offline-validator');
const { scoreValidation } = require('./scoring');

const VIEWPORTS = [
  { name: 'desktop', width: 1366, height: 768 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'mobile', width: 390, height: 844 }
];

function listHtmlFiles(directory) {
  const files = [];
  function walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) walk(target);
      else if (/\.html?$/i.test(entry.name)) files.push(target);
    }
  }
  if (fs.existsSync(directory)) walk(directory);
  return files;
}

function safeName(value) {
  return String(value || 'page').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 60);
}

async function validateJob(store, jobId, options = {}) {
  const job = store.read(jobId);
  if (!job) throw new Error('Job not found.');
  const filesDirectory = store.filesPath(jobId);
  const validationDirectory = path.join(path.dirname(store.resolve(jobId, 'job.json')), 'validation');
  fs.mkdirSync(validationDirectory, { recursive: true });
  const maxPages = Math.max(1, Math.min(10, Number(options.maxPages) || 3));
  const viewports = Array.isArray(options.viewports) && options.viewports.length ? options.viewports : VIEWPORTS;
  const allowLocal = Boolean(options.allowLocal);
  const manifest = store.getCollection(jobId, 'manifest') || {};
  const pageEntries = Object.entries(manifest).filter((entry) => /\.html?$/i.test(entry[1])).slice(0, maxPages);
  if (!pageEntries.length) {
    const fallback = listHtmlFiles(filesDirectory).slice(0, maxPages).map((file) => [null, path.relative(filesDirectory, file).split(path.sep).join('/')]);
    pageEntries.push(...fallback);
  }

  const renderer = new BrowserRenderer(job.config.browserTimeoutMs || 15000, { stabilizationMs: job.config.stabilizationMs || 1000, captureScreenshots: true });
  const scope = createScope(job.seedUrl, job.config, { allowLocal: true });
  const preview = await startPreviewServer(filesDirectory);
  const pageReports = [];
  const visualScores = [];
  const contentScores = [];
  const structuralScores = [];

  try {
    for (const [originalUrl, relativePath] of pageEntries) {
      const archivedPath = String(relativePath).replace(/^\/+/, '');
      const archivedFile = path.join(filesDirectory, archivedPath);
      const archivedHtml = fs.existsSync(archivedFile) ? fs.readFileSync(archivedFile, 'utf8') : '';
      const originalTarget = originalUrl || job.seedUrl;
      const archivedUrl = preview.url + '/' + archivedPath;
      const viewportResults = [];
      let originalHtml = '';
      let archivedRenderedHtml = archivedHtml;
      for (const viewport of viewports) {
        const originalResult = await renderer.render(originalTarget, { scope, allowLocal, viewport });
        if (originalResult.available && originalResult.html && !originalHtml) originalHtml = originalResult.html;
        const archivedResult = await renderer.render(archivedUrl, { scope: { isInScope: () => true }, allowLocal: true, viewport });
        if (archivedResult.available && archivedResult.html) archivedRenderedHtml = archivedResult.html;
        let visual = { score: 0, reason: 'Screenshot unavailable.', similarity: 0, diffPixels: 0, totalPixels: 0 };
        if (originalResult.screenshot && archivedResult.screenshot) {
          visual = comparePngBuffers(originalResult.screenshot, archivedResult.screenshot);
          const base = safeName(originalTarget + '-' + viewport.name);
          fs.writeFileSync(path.join(validationDirectory, base + '-' + viewport.name + '-original.png'), originalResult.screenshot);
          fs.writeFileSync(path.join(validationDirectory, base + '-' + viewport.name + '-archived.png'), archivedResult.screenshot);
          if (visual.diffBuffer) fs.writeFileSync(path.join(validationDirectory, base + '-' + viewport.name + '-diff.png'), visual.diffBuffer);
        }
        viewportResults.push({
          viewport: viewport.name,
          dimensions: viewport,
          visualSimilarity: visual.similarity,
          reason: visual.reason
        });
        visualScores.push(visual.similarity);
      }
      const structural = compareStructural(originalHtml || archivedHtml, archivedHtml);
      const content = compareContent(originalHtml || archivedHtml, archivedHtml);
      structuralScores.push(structural.score);
      contentScores.push(content.score);
      pageReports.push({
        originalUrl: originalTarget,
        archivedPath: archivedPath,
        captureStatus: fs.existsSync(archivedFile) ? 'captured' : 'missing',
        renderStatus: originalHtml ? 'rendered' : 'not-rendered',
        visualScore: Math.round(viewportResults.reduce((sum, item) => sum + item.visualSimilarity, 0) / Math.max(1, viewportResults.length)),
        contentScore: content.score,
        structuralScore: structural.score,
        viewportResults,
        structural,
        content,
        failureDetails: viewportResults.filter((item) => item.visualSimilarity < 100).map((item) => item.reason)
      });
    }

    const htmlFiles = listHtmlFiles(filesDirectory);
    const assets = validateAssets(filesDirectory, htmlFiles);
    const links = validateLinks(filesDirectory, htmlFiles);
    const offline = await validateOffline(filesDirectory, pageEntries[0] ? pageEntries[0][1] : 'pages/index.html');
    const visualAverage = visualScores.length ? Math.round(visualScores.reduce((a, b) => a + b, 0) / visualScores.length) : 0;
    const contentAverage = contentScores.length ? Math.round(contentScores.reduce((a, b) => a + b, 0) / contentScores.length) : 0;
    const structuralAverage = structuralScores.length ? Math.round(structuralScores.reduce((a, b) => a + b, 0) / structuralScores.length) : 0;
    const responsiveAverage = visualAverage;
    const categories = {
      visual: visualAverage,
      content: contentAverage,
      structural: structuralAverage,
      assets: assets.score,
      links: links.score,
      responsive: responsiveAverage,
      offline: offline.score
    };
    const scoring = scoreValidation(categories);
    const report = {
      jobId,
      generatedAt: new Date().toISOString(),
      summary: {
        pagesValidated: pageReports.length,
        overallScore: scoring.overall,
        categories: scoring.values,
        weights: scoring.weights
      },
      pageReports,
      assets,
      links,
      offline,
      recommendations: buildRecommendations(categories, assets, links, offline, pageReports),
      limitations: [
        'Validation compares accessible rendered content and may be affected by dynamic or personalized content.',
        'Visual similarity is not proof of exact reproduction.',
        'Offline validation checks local preview behavior, not original server-side functionality.'
      ]
    };
    const reportPath = path.join(path.dirname(store.resolve(jobId, 'job.json')), 'validation-report.json');
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    store.update(jobId, { validationScore: scoring.overall, validationReport: 'validation-report.json' });
    return report;
  } finally {
    await renderer.close();
    await preview.close();
  }
}

function buildRecommendations(categories, assets, links, offline, pageReports) {
  const recommendations = [];
  if (categories.visual < 80) recommendations.push('Visual differences are significant; inspect diff images and rendering stabilization settings.');
  if (categories.content < 80) recommendations.push('Content coverage is incomplete; increase page limits or crawl depth.');
  if (assets.missingAssets > 0) recommendations.push('Missing assets were detected; retry failed resources or expand asset categories.');
  if (links.brokenLinks > 0) recommendations.push('Broken local links were detected; review path mapping and captured routes.');
  if (offline.externalDependencies.length > 0) recommendations.push('External dependencies remain; offline compatibility is limited.');
  if (pageReports.some((page) => page.visualScore < 70)) recommendations.push('Some pages have low visual fidelity; inspect per-page validation details.');
  if (!recommendations.length) recommendations.push('No major validation issues were detected for the sampled pages.');
  return recommendations;
}

module.exports = { validateJob, VIEWPORTS };
