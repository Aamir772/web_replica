'use strict';

const cheerio = require('cheerio');
const { normalizeUrl } = require('./url-normalizer');
const { classify } = require('./path-mapper');
const { extractLinks } = require('./url-discovery');

const SKIPPED_PROTOCOLS = /^(data|blob|javascript|mailto|tel|about):/i;

function parseSrcset(value) {
  return String(value || '')
    .split(',')
    .map((part) => part.trim().split(/\s+/)[0])
    .filter((candidate) => candidate && !SKIPPED_PROTOCOLS.test(candidate));
}

function discoverCss(css, baseUrl) {
  const assets = [];
  const seen = new Set();
  const text = String(css || '').replace(/\/\*[\s\S]*?\*\//g, '');
  const patterns = [
    /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi,
    /@import\s+(?:url\(\s*)?(['"])([^'"]+)\1/gi
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const url = normalizeUrl(match[2].trim(), baseUrl);
      if (!url || SKIPPED_PROTOCOLS.test(url) || seen.has(url)) continue;
      seen.add(url);
      assets.push({ url, type: classify(undefined, url, 'other') });
    }
  }
  return assets;
}

function discoverHtml(html, baseUrl) {
  const $ = cheerio.load(String(html || ''));
  const baseHref = $('base[href]').first().attr('href');
  const docBase = normalizeUrl(baseHref, baseUrl) || baseUrl;
  const links = [];
  const assets = [];
  const seenLinks = new Set();
  const seenAssets = new Set();

  for (const href of extractLinks($, docBase)) {
    const url = normalizeUrl(href, docBase);
    if (url && !SKIPPED_PROTOCOLS.test(url) && !seenLinks.has(url)) {
      seenLinks.add(url);
      links.push(url);
    }
  }

  function add(value, hint) {
    const url = normalizeUrl(value, docBase);
    if (!url || SKIPPED_PROTOCOLS.test(url) || seenAssets.has(url)) return;
    seenAssets.add(url);
    assets.push({ url, type: classify(undefined, url, hint) });
  }

  $('link[rel~="stylesheet"][href]').each((index, element) => add($(element).attr('href'), 'css'));
  $('script[src]').each((index, element) => add($(element).attr('src'), 'script'));
  $('img[src]').each((index, element) => add($(element).attr('src'), 'image'));
  $('img[srcset], source[srcset]').each((index, element) => {
    for (const candidate of parseSrcset($(element).attr('srcset'))) add(candidate, 'image');
  });
  $('audio[src], video[src], source[src], track[src], embed[src], iframe[src]').each((index, element) => {
    add($(element).attr('src'), 'media');
  });
  $('object[data]').each((index, element) => add($(element).attr('data'), 'media'));
  $('[style]').each((index, element) => {
    for (const asset of discoverCss($(element).attr('style'), docBase)) add(asset.url, asset.type);
  });
  $('style').each((index, element) => {
    for (const asset of discoverCss($(element).html(), docBase)) add(asset.url, asset.type);
  });

  return { links, assets };
}

module.exports = { discoverCss, discoverHtml, parseSrcset };
