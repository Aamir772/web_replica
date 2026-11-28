'use strict';

const fs = require('fs');
const path = require('path');

function collectReferences(html) {
  const refs = [];
  const $ = require('cheerio').load(String(html || ''));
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
  return refs;
}

function validateAssets(filesDirectory, htmlFiles) {
  const files = htmlFiles || [];
  const refs = new Set();
  for (const file of files) {
    try { refs.add(...collectReferences(fs.readFileSync(file, 'utf8'))); } catch (error) { /* Ignore unreadable files. */ }
  }
  const cssFiles = [];
  function walk(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(target);
      else if (/\.css$/i.test(entry.name)) cssFiles.push(target);
    }
  }
  if (fs.existsSync(filesDirectory)) walk(filesDirectory);
  for (const cssFile of cssFiles) {
    try { refs.add(...collectReferences(fs.readFileSync(cssFile, 'utf8'))); } catch (error) { /* Ignore. */ }
  }
  let local = 0;
  let missing = 0;
  let external = 0;
  const missingRefs = [];
  const externalRefs = new Set();
  for (const ref of refs) {
    if (!ref || ref.startsWith('data:') || ref.startsWith('#')) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) {
      try {
        const url = new URL(ref);
        if (url.hostname && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') externalRefs.add(url.href);
      } catch (error) { /* Ignore malformed. */ }
      continue;
    }
    local++;
    const target = path.resolve(filesDirectory, ref.split('?')[0].split('#')[0].replace(/^\//, ''));
    // Try relative to files root as well.
    const candidates = [target, path.resolve(filesDirectory, ref.split('?')[0].split('#')[0].replace(/^\.\//, ''))];
    if (!candidates.some((candidate) => candidate.startsWith(filesDirectory) && fs.existsSync(candidate))) {
      missing++;
      if (missingRefs.length < 50) missingRefs.push(ref);
    }
  }
  const total = local + missing;
  const score = total ? Math.round(((local - missing) / total) * 100) : 100;
  return { score: Math.max(0, score), localReferences: local, missingAssets: missing, externalDependencies: externalRefs.size, missingRefs, externalRefs: [...externalRefs].slice(0, 50) };
}

function validateLinks(filesDirectory, htmlFiles) {
  const files = htmlFiles || [];
  let total = 0;
  let broken = 0;
  const brokenLinks = [];
  for (const file of files) {
    let html = '';
    try { html = fs.readFileSync(file, 'utf8'); } catch (error) { continue; }
    const $ = require('cheerio').load(html);
    const dir = path.dirname(file);
    $('a[href]').each((index, element) => {
      const href = $(element).attr('href');
      if (!href || !href.startsWith('.') && !href.startsWith('/') && /^[a-z][a-z0-9+.-]*:/i.test(href)) return;
      if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return;
      total++;
      const target = path.resolve(dir, href.split('?')[0].split('#')[0]);
      if (!target.startsWith(filesDirectory) || !fs.existsSync(target)) {
        broken++;
        if (brokenLinks.length < 50) brokenLinks.push({ file: path.relative(filesDirectory, file), href });
      }
    });
  }
  const score = total ? Math.round(((total - broken) / total) * 100) : 100;
  return { score, totalLinks: total, brokenLinks: broken, examples: brokenLinks };
}

module.exports = { validateAssets, validateLinks };
