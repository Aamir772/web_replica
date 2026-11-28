'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const cheerio = require('cheerio');
const { normalizeUrl } = require('./url-normalizer');
const { collectSitemapUrls } = require('./sitemap');
const { validateTarget } = require('../security/url-security');
const { saveToDisk } = require('./download-client');
const { parseRobots } = require('./robots');
const { classifySite } = require('../strategy/site-classifier');
const { buildStrategy } = require('../strategy/strategy-engine');

const FRAMEWORK_MARKERS = [
  { name: 'Next.js', tests: (html, $) => /__NEXT_DATA__/.test(html) || $('script[src*="_next"]').length > 0 || $('meta[name="generator"][content*="Next.js"]').length > 0 },
  { name: 'React', tests: (html, $) => /react/i.test(html) && (/data-reactroot|__reactFiber|_reactListening/.test(html) || $('script[src*="react"]').length > 0) },
  { name: 'Vue', tests: (html, $) => /__VUE__|data-v-|vue\.js|vue\.min\.js/i.test(html) || $('script[src*="vue"]').length > 0 },
  { name: 'Angular', tests: (html, $) => /ng-version|angular\.js|zone\.js/i.test(html) || $('[ng-app], [data-ng-app]').length > 0 },
  { name: 'Svelte', tests: (html) => /svelte/i.test(html) },
  { name: 'Astro', tests: (html) => /astro/i.test(html) || /data-astro/.test(html) },
  { name: 'WordPress', tests: (html, $) => /wp-content|wp-includes/i.test(html) || $('meta[name="generator"][content*="WordPress"]').length > 0 },
  { name: 'Drupal', tests: (html) => /Drupal|sites\/default\/files/i.test(html) },
  { name: 'Joomla', tests: (html) => /Joomla|\/components\/com_/i.test(html) }
];

function tempFile(prefix) {
  return path.join(os.tmpdir(), prefix + '-' + Date.now() + '-' + Math.random().toString(16).slice(2));
}

async function fetchText(url, options = {}) {
  const destination = tempFile('sas-fetch');
  let result;
  try {
    result = await saveToDisk(url, destination, {
      maxBytes: options.maxBytes || 2097152,
      timeoutMs: options.timeoutMs || 15000,
      allowLocal: options.allowLocal,
      signal: options.signal,
      validateRedirect: options.validateRedirect
    });
  } catch (error) {
    fs.rmSync(destination, { force: true });
    throw error;
  }
  if (result.error) {
    fs.rmSync(destination, { force: true });
    throw new Error(result.error);
  }
  const text = fs.readFileSync(destination, 'utf8');
  fs.rmSync(destination, { force: true });
  return { status: result.status, headers: result.headers || {}, text, finalUrl: result.finalUrl, redirects: result.redirects || 0 };
}

function extractSitemapsFromRobots(text) {
  const urls = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = /^\s*sitemap\s*:\s*(.+?)\s*$/i.exec(line);
    if (match && match[1]) urls.push(match[1].trim());
  }
  return urls;
}

function countMatches(html, pattern) {
  const matches = html.match(pattern);
  return matches ? matches.length : 0;
}

function detectFramework(html, $) {
  for (const marker of FRAMEWORK_MARKERS) {
    try {
      if (marker.tests(html, $)) return marker.name;
    } catch (error) {
      // Ignore malformed HTML parser edge cases.
    }
  }
  return 'unknown';
}

function detectSiteType(html, $, assetCounts, linkCount, framework) {
  const text = $.text().toLowerCase();
  if (/shopping cart|add to cart|product price|checkout/i.test(html)) return 'ecommerce-storefront';
  if (/documentation|docs|api reference|tutorial/i.test(text) && linkCount > 20) return 'documentation';
  if (framework === 'Next.js' || framework === 'React' || framework === 'Vue' || framework === 'Angular' || framework === 'Svelte') return 'javascript-application';
  if (countMatches(html, /<script\b/gi) > 8 || /id=["'](app|root|__next|__nuxt)["']/.test(html)) return 'single-page-application';
  if (assetCounts.video + assetCounts.audio > 5) return 'media-heavy';
  if (linkCount > 40) return 'multi-page-content';
  return 'static-content';
}

function renderingStrategyFor(profile) {
  if (profile.requiresJavaScript) return 'browser';
  if (profile.siteType === 'single-page-application' || profile.siteType === 'javascript-application') return 'browser';
  if (profile.assetCounts.script > 6 && profile.linkCount < 10) return 'browser';
  return 'static';
}

function recommendConfig(profile, userConfig = {}) {
  const recommended = {
    maxDepth: profile.siteType === 'documentation' ? 4 : profile.siteType === 'single-page-application' ? 2 : 3,
    maxPages: Math.min(200, Math.max(25, profile.sitemapUrls.length || 50)),
    maxAssets: profile.assetCounts.total > 100 ? 500 : 200,
    maxSitemaps: 3,
    maxSitemapPages: Math.min(200, Math.max(25, profile.sitemapUrls.length ? 100 : 50)),
    maxSitemapBytes: 52428800,
    maxSitemapDepth: 2,
    maxTotalBytes: 104857600,
    maxFileBytes: 10485760,
    concurrency: 3,
    pageTimeoutMs: profile.requiresJavaScript ? 20000 : 15000,
    browserTimeoutMs: profile.requiresJavaScript ? 15000 : 10000,
    stabilizationMs: profile.requiresJavaScript ? 1000 : 250,
    retries: profile.siteType === 'static-content' ? 1 : 2,
    robots: 'respect',
    browserRendering: profile.renderingStrategy === 'browser',
    adaptive: true,
    renderingMode: profile.renderingStrategy === 'browser' ? 'browser' : 'static',
    sitemapDiscovery: profile.sitemapAvailable,
    urlNormalization: profile.siteType === 'single-page-application' ? 'keep-query' : 'standard',
    captureScreenshots: profile.renderingStrategy === 'browser',
    visualValidation: false,
    resourceCategories: ['css', 'script', 'image', 'svg', 'font', 'audio', 'video', 'media', 'document', 'other'],
    sourceMaps: false
  };
  const merged = Object.assign({}, recommended);
  for (const [key, value] of Object.entries(userConfig || {})) {
    if (value !== undefined && value !== null && value !== '') merged[key] = value;
  }
  return merged;
}

async function analyzeWebsite(input, options = {}) {
  const allowLocal = Boolean(options.allowLocal);
  const validation = await validateTarget(input, { allowLocal });
  const seedUrl = validation.url.href;
  const hostname = validation.url.hostname;
  const fetched = await fetchText(seedUrl, { allowLocal, timeoutMs: options.timeoutMs || 15000 });
  const html = fetched.text || '';
  const $ = cheerio.load(html);
  const links = [];
  $('a[href]').each((index, element) => {
    const href = $(element).attr('href');
    if (href) links.push(href);
  });
  const assetCounts = {
    css: $('link[rel~="stylesheet"]').length,
    script: $('script[src]').length,
    image: $('img').length,
    svg: $('svg, img[src$=".svg"]').length,
    font: countMatches(html, /@font-face/gi),
    audio: $('audio').length,
    video: $('video').length,
    media: $('source, track, embed, object').length,
    total: 0
  };
  assetCounts.total = Object.values(assetCounts).reduce((sum, value) => sum + value, 0) - assetCounts.total;
  const framework = detectFramework(html, $);
  const hasNoscript = $('noscript').length > 0;
  const scriptCount = $('script').length;
  const requiresJavaScript = framework !== 'unknown' || scriptCount > 5 || /id=["'](app|root|__next|__nuxt)["']/.test(html) || hasNoscript;
  const robotsUrl = new URL('/robots.txt', seedUrl).href;
  let robotsText = '';
  let robotsAvailable = false;
  let robotsSitemaps = [];
  try {
    const robotsResult = await fetchText(robotsUrl, { allowLocal, timeoutMs: Math.min(options.timeoutMs || 15000, 10000) });
    robotsText = robotsResult.text;
    robotsAvailable = robotsResult.status >= 200 && robotsResult.status < 300;
    robotsSitemaps = extractSitemapsFromRobots(robotsText);
  } catch (error) {
    robotsAvailable = false;
  }
  const sitemapCandidates = robotsSitemaps.length ? robotsSitemaps : [new URL('/sitemap.xml', seedUrl).href];
  let sitemapAvailable = false;
  let collected = { urls: [], sitemaps: [], failures: [] };
  try {
    collected = await collectSitemapUrls(sitemapCandidates, {
      allowLocal,
      timeoutMs: Math.min(options.timeoutMs || 15000, 10000),
      maxSitemaps: options.maxSitemaps || 3,
      maxSitemapPages: options.maxSitemapPages || 200,
      maxSitemapBytes: options.maxSitemapBytes || 52428800,
      maxSitemapDepth: options.maxSitemapDepth || 2,
      validateRedirect: (candidate) => true
    });
    sitemapAvailable = collected.sitemaps.length > 0;
  } catch (error) {
    sitemapAvailable = false;
  }
  const uniqueSitemapUrls = Array.from(new Set(collected.urls));
  const siteType = detectSiteType(html, $, assetCounts, links.length, framework);
  const profile = {
    url: seedUrl,
    hostname,
    https: seedUrl.startsWith('https:'),
    redirectCount: fetched.redirects,
    finalUrl: fetched.finalUrl,
    siteType,
    framework,
    requiresJavaScript,
    renderingStrategy: renderingStrategyFor({ siteType, requiresJavaScript, assetCounts, linkCount: links.length }),
    robotsAvailable,
    sitemapAvailable,
    sitemapUrls: uniqueSitemapUrls,
    sitemapFailures: collected.failures || [],
    robotsSitemaps,
    assetCounts,
    linkCount: links.length,
    scriptCount,
    hasNoscript,
    title: $('title').first().text().trim() || null,
    description: $('meta[name="description"]').attr('content') || null,
    generator: $('meta[name="generator"]').attr('content') || null,
    confidence: Math.min(100, 40 + (framework !== 'unknown' ? 20 : 0) + (requiresJavaScript ? 15 : 0) + (sitemapAvailable ? 10 : 0) + (robotsAvailable ? 5 : 0) + (links.length > 10 ? 10 : 0))
  };
  const recommendedConfig = recommendConfig(profile, options.userConfig || {});
  const classification = classifySite(profile, html, fetched.headers || {});
  const strategy = buildStrategy(classification, profile, recommendedConfig, { browserAvailable: true });
  profile.classification = classification;
  profile.strategy = strategy;
  return { profile, recommendedConfig: strategy.effectiveConfig, classification, strategy };
}

module.exports = { analyzeWebsite, detectFramework, detectSiteType, recommendConfig, renderingStrategyFor };
