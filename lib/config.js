'use strict';

const net = require('net');

const BOUNDS = Object.freeze({
  snapshotRetention: { min: 1, max: 50, fallback: 10 },
  maxDepth: { min: 0, max: 10, fallback: 2 },
  maxPages: { min: 1, max: 1000, fallback: 50 },
  maxAssets: { min: 0, max: 5000, fallback: 200 },
  maxTotalBytes: { min: 65536, max: 1073741824, fallback: 104857600 },
  maxFileBytes: { min: 4096, max: 104857600, fallback: 10485760 },
  concurrency: { min: 1, max: 10, fallback: 3 },
  rateLimitMs: { min: 0, max: 60000, fallback: 250 },
  pageTimeoutMs: { min: 1000, max: 120000, fallback: 15000 },
  browserTimeoutMs: { min: 1000, max: 120000, fallback: 10000 },
  stabilizationMs: { min: 0, max: 5000, fallback: 750 },
  jobTimeoutMs: { min: 5000, max: 3600000, fallback: 300000 },
  retries: { min: 0, max: 3, fallback: 1 },
  maxSitemaps: { min: 0, max: 10, fallback: 3 },
  maxSitemapPages: { min: 0, max: 1000, fallback: 200 },
  maxSitemapBytes: { min: 1048576, max: 104857600, fallback: 52428800 },
  maxSitemapDepth: { min: 1, max: 5, fallback: 2 }
});

const ROBOTS_MODES = ['respect', 'strict', 'ignore'];
const RENDERING_MODES = ['auto', 'static', 'browser'];
const URL_NORMALIZATION_MODES = ['standard', 'keep-query', 'strip-tracking'];
const RESOURCE_CATEGORIES = ['css', 'script', 'image', 'svg', 'font', 'audio', 'video', 'media', 'document', 'other'];

function parseQuota(value, fallback) {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  const match = /^(\d+(?:\.\d+)?)\s*([kmg])?b?$/i.exec(value.trim());
  if (!match) return fallback;
  const multiplier = { k: 1024, m: 1048576, g: 1073741824 }[(match[2] || 'm').toLowerCase()];
  return Math.round(Number(match[1]) * multiplier);
}

function defaultConfig() {
  return {
    maxDepth: BOUNDS.maxDepth.fallback,
    maxPages: BOUNDS.maxPages.fallback,
    maxAssets: BOUNDS.maxAssets.fallback,
    maxTotalBytes: parseQuota(process.env.DOWNLOAD_QUOTA, BOUNDS.maxTotalBytes.fallback),
    maxFileBytes: BOUNDS.maxFileBytes.fallback,
    allowedDomains: [],
    includeSubdomains: false,
    rateLimitMs: BOUNDS.rateLimitMs.fallback,
    concurrency: BOUNDS.concurrency.fallback,
    pageTimeoutMs: BOUNDS.pageTimeoutMs.fallback,
    browserTimeoutMs: BOUNDS.browserTimeoutMs.fallback,
    stabilizationMs: BOUNDS.stabilizationMs.fallback,
    jobTimeoutMs: Number(process.env.DOWNLOAD_TIMEOUT_MS) || BOUNDS.jobTimeoutMs.fallback,
    retries: BOUNDS.retries.fallback,
    maxSitemaps: BOUNDS.maxSitemaps.fallback,
    maxSitemapPages: BOUNDS.maxSitemapPages.fallback,
    maxSitemapBytes: BOUNDS.maxSitemapBytes.fallback,
    maxSitemapDepth: BOUNDS.maxSitemapDepth.fallback,
    robots: 'respect',
    browserRendering: false,
    interactiveStates: false,
    snapshotRetention: BOUNDS.snapshotRetention.fallback,
    adaptive: process.env.NODE_ENV !== 'test',
    renderingMode: 'auto',
    sitemapDiscovery: true,
    urlNormalization: 'standard',
    captureScreenshots: true,
    visualValidation: false,
    resourceCategories: RESOURCE_CATEGORIES.slice(),
    sourceMaps: false,
    cancelOnDisconnect: true
  };
}

function boundedNumber(value, bound, label) {
  if (value === undefined || value === null || value === '') return bound.fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(label + ' must be a number.');
  return Math.min(bound.max, Math.max(bound.min, Math.trunc(number)));
}

function boundedBoolean(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 1 || value === '1') return true;
  if (value === 'false' || value === 0 || value === '0') return false;
  throw new Error('Expected a true or false value.');
}

function enumValue(value, allowed, fallback, label) {
  if (value === undefined || value === null || value === '') return fallback;
  const normalized = String(value).toLowerCase();
  if (!allowed.includes(normalized)) throw new Error(label + ' must be one of: ' + allowed.join(', ') + '.');
  return normalized;
}

function normalizeDomains(input) {
  if (input === undefined || input === null || input === '') return [];
  const list = Array.isArray(input) ? input : String(input).split(',');
  if (list.length > 20) throw new Error('At most 20 additional domains are allowed.');
  const result = [];
  for (const entry of list) {
    if (typeof entry !== 'string') throw new Error('Domains must be text values.');
    const host = entry.trim().toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
    if (!host) continue;
    if (!/^[a-z0-9.-]+$/.test(host) || host.length > 253 || net.isIP(host)) {
      throw new Error('Invalid domain in allowlist: ' + entry);
    }
    if (!result.includes(host)) result.push(host);
  }
  return result;
}

function normalizeCategories(input, fallback) {
  if (input === undefined || input === null || input === '') return fallback.slice();
  const list = Array.isArray(input) ? input : String(input).split(',');
  const result = [];
  for (const entry of list) {
    if (typeof entry !== 'string') throw new Error('Resource categories must be text values.');
    const category = entry.trim().toLowerCase();
    if (!category) continue;
    if (!RESOURCE_CATEGORIES.includes(category)) throw new Error('Unknown resource category: ' + entry);
    if (!result.includes(category)) result.push(category);
  }
  return result.length ? result : fallback.slice();
}

function normalizeConfig(input) {
  const source = input && typeof input === 'object' ? input : {};
  const defaults = defaultConfig();
  const config = {};
  for (const [key, bound] of Object.entries(BOUNDS)) {
    config[key] = boundedNumber(source[key], bound, key);
  }
  config.maxTotalBytes = Math.max(config.maxTotalBytes, config.maxFileBytes);
  config.allowedDomains = normalizeDomains(source.allowedDomains);
  config.includeSubdomains = boundedBoolean(source.includeSubdomains, defaults.includeSubdomains);
  config.browserRendering = boundedBoolean(source.browserRendering, defaults.browserRendering);
  config.cancelOnDisconnect = boundedBoolean(source.cancelOnDisconnect, defaults.cancelOnDisconnect);
  config.adaptive = boundedBoolean(source.adaptive, defaults.adaptive);
  config.interactiveStates = boundedBoolean(source.interactiveStates, defaults.interactiveStates);
  config.sitemapDiscovery = boundedBoolean(source.sitemapDiscovery, defaults.sitemapDiscovery);
  config.captureScreenshots = boundedBoolean(source.captureScreenshots, defaults.captureScreenshots);
  config.visualValidation = boundedBoolean(source.visualValidation, defaults.visualValidation);
  config.sourceMaps = boundedBoolean(source.sourceMaps, defaults.sourceMaps);
  config.robots = enumValue(source.robots, ROBOTS_MODES, defaults.robots, 'robots');
  config.renderingMode = enumValue(source.renderingMode, RENDERING_MODES, defaults.renderingMode, 'renderingMode');
  config.urlNormalization = enumValue(source.urlNormalization, URL_NORMALIZATION_MODES, defaults.urlNormalization, 'urlNormalization');
  config.resourceCategories = normalizeCategories(source.resourceCategories, defaults.resourceCategories);
  config.snapshotRetention = boundedNumber(source.snapshotRetention, BOUNDS.snapshotRetention, 'snapshotRetention');
  if (config.renderingMode === 'browser') config.browserRendering = true;
  if (config.renderingMode === 'static') config.browserRendering = false;
  return Object.freeze(config);
}

module.exports = {
  bounds: BOUNDS,
  defaultConfig,
  normalizeConfig,
  parseQuota,
  renderingModes: RENDERING_MODES,
  resourceCategories: RESOURCE_CATEGORIES,
  robotsModes: ROBOTS_MODES,
  urlNormalizationModes: URL_NORMALIZATION_MODES
};
