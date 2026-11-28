'use strict';

const http = require('http');
const https = require('https');
const { validateTarget, agentFor } = require('../security/url-security');
const { normalizeUrl } = require('./url-normalizer');

function streamOnce(url, agent, options, onLoc) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const maxBytes = Math.max(1048576, Number(options.maxBytes) || 104857600);
    let totalBytes = 0;
    let buffer = '';
    let sitemapIndex = false;
    let settled = false;
    let truncated = false;
    const req = transport.request(url, {
      method: 'GET',
      agent,
      headers: { 'user-agent': 'SiteArchiveStudio/1.0 (authorized local archiver)', accept: 'application/xml,text/xml,*/*' },
      timeout: options.timeoutMs || 30000
    }, (res) => {
      const status = res.statusCode || 0;
      const REDIRECTS = new Set([301, 302, 303, 307, 308]);
      if (REDIRECTS.has(status)) {
        res.resume();
        if (!settled) {
          settled = true;
          resolve({ redirect: res.headers.location || '', bytes: 0, sitemapIndex: false, truncated: false });
        }
        return;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        if (!settled) {
          settled = true;
          reject(new Error('HTTP ' + status));
        }
        return;
      }
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        if (settled) return;
        totalBytes += Buffer.byteLength(chunk);
        sitemapIndex = sitemapIndex || /<sitemapindex[\s>]/i.test(chunk);
        buffer += chunk;
        const regex = /<loc>\s*([^<]+?)\s*<\/loc>/gi;
        let match;
        let lastIndex = 0;
        while ((match = regex.exec(buffer)) !== null) {
          onLoc(match[1].trim());
          lastIndex = regex.lastIndex;
        }
        if (lastIndex > 0) buffer = buffer.slice(lastIndex);
        if (buffer.length > 65536) buffer = buffer.slice(-4096);
        if (totalBytes > maxBytes) {
          truncated = true;
          settled = true;
          res.destroy();
          resolve({ bytes: totalBytes, sitemapIndex, truncated });
        }
      });
      res.on('end', () => {
        if (settled) return;
        settled = true;
        resolve({ bytes: totalBytes, sitemapIndex, truncated: false });
      });
      res.on('error', (error) => {
        if (settled) return;
        settled = true;
        reject(error);
      });
    });
    req.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    req.on('timeout', () => req.destroy(new Error('Sitemap request timed out.')));
    req.end();
  });
}

async function streamSitemap(url, options = {}) {
  const allowLocal = Boolean(options.allowLocal);
  let current = url;
  let redirects = 0;
  while (redirects <= (options.redirects === undefined ? 5 : options.redirects)) {
    const validation = await validateTarget(current, { allowLocal });
    if (options.validateRedirect && !options.validateRedirect(validation.url.href)) {
      throw new Error('Sitemap redirect destination is outside the allowed scope.');
    }
    const agent = agentFor(validation.url, validation.addresses, { allowLocal });
    const result = await streamOnce(validation.url, agent, options, options.onLoc || (() => {}));
    if (result.redirect) {
      if (!result.redirect) throw new Error('Sitemap redirect has no destination.');
      if (redirects === (options.redirects === undefined ? 5 : options.redirects)) throw new Error('Too many redirects while fetching sitemap ' + url + '.');
      current = new URL(result.redirect, validation.url).href;
      redirects++;
      continue;
    }
    return Object.assign({ finalUrl: validation.url.href, redirects }, result);
  }
  throw new Error('Too many redirects while fetching sitemap ' + url + '.');
}

async function collectSitemapUrls(startUrls, options = {}) {
  const maxSitemaps = Math.max(0, Number(options.maxSitemaps) || 3);
  const maxUrls = Math.max(0, Number(options.maxSitemapPages) || 200);
  const maxDepth = Math.max(1, Number(options.maxSitemapDepth) || 2);
  const maxBytes = Math.max(1048576, Number(options.maxSitemapBytes) || 104857600);
  const visitedSitemaps = new Set();
  const processedSitemaps = [];
  const urls = [];
  const urlSet = new Set();
  const failures = [];

  async function processSitemap(sitemapUrl, depth) {
    const normalizedSitemap = normalizeUrl(sitemapUrl);
    if (!normalizedSitemap || visitedSitemaps.has(normalizedSitemap)) return;
    if (processedSitemaps.length >= maxSitemaps) return;
    if (depth > maxDepth) return;
    visitedSitemaps.add(normalizedSitemap);
    processedSitemaps.push(normalizedSitemap);
    const locs = [];
    let sitemapIndex = false;
    let bytes = 0;
    let truncated = false;
    try {
      const result = await streamSitemap(normalizedSitemap, Object.assign({}, options, {
        maxBytes,
        onLoc: (loc) => locs.push(loc)
      }));
      sitemapIndex = result.sitemapIndex;
      bytes = result.bytes;
      truncated = result.truncated;
    } catch (error) {
      failures.push({ url: normalizedSitemap, error: error.message });
      return;
    }
    if (truncated) failures.push({ url: normalizedSitemap, error: 'Sitemap exceeded the configured byte limit of ' + maxBytes + ' bytes.' });
    if (sitemapIndex) {
      for (const loc of locs) {
        if (processedSitemaps.length >= maxSitemaps) break;
        const nested = normalizeUrl(loc, normalizedSitemap);
        if (nested) await processSitemap(nested, depth + 1);
      }
      return;
    }
    for (const loc of locs) {
      if (urls.length >= maxUrls) break;
      const pageUrl = normalizeUrl(loc, normalizedSitemap);
      if (!pageUrl || urlSet.has(pageUrl)) continue;
      urlSet.add(pageUrl);
      urls.push(pageUrl);
    }
  }

  const candidates = Array.isArray(startUrls) ? startUrls : [startUrls];
  for (const candidate of candidates) {
    if (urls.length >= maxUrls || processedSitemaps.length >= maxSitemaps) break;
    await processSitemap(candidate, 0);
  }

  return { urls, sitemaps: processedSitemaps, failures };
}

module.exports = { collectSitemapUrls, streamSitemap };
