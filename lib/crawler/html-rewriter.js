'use strict';

const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');
const { normalizeUrl } = require('./url-normalizer');

const MAX_REWRITE_BYTES = 4194304;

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

function reverseManifest(manifest) {
  const result = new Map();
  for (const [url, relative] of Object.entries(manifest || {})) {
    if (!result.has(relative)) result.set(relative, url);
  }
  return result;
}

function targetFor(raw, base, manifest, filesDirectory, currentFile) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const trimmed = raw.trim();
  let candidate = trimmed;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && base) {
    try {
      candidate = new URL(trimmed, base).href;
    } catch (error) {
      candidate = trimmed;
    }
  }
  const normalized = normalizeUrl(candidate);
  if (!normalized || !manifest[normalized]) return null;
  const target = path.relative(path.dirname(currentFile), path.join(filesDirectory, manifest[normalized])).split(path.sep).join('/');
  return target.startsWith('.') ? target : './' + target;
}

function rewriteCssText(css, base, manifest, currentFile, filesDirectory) {
  let text = String(css || '');
  text = text.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (match, quote, rawUrl) => {
    const target = targetFor(rawUrl, base, manifest, filesDirectory, currentFile);
    return target ? 'url(' + quote + target + quote + ')' : match;
  });
  text = text.replace(/@import\s+(?:url\(\s*)?(['"])([^'"]+)\1(?:\s*\))?/gi, (match, quote, rawUrl) => {
    const target = targetFor(rawUrl, base, manifest, filesDirectory, currentFile);
    if (!target) return match;
    return match.replace(rawUrl, target);
  });
  return text;
}

function rewriteHtml(text, base, manifest, currentFile, filesDirectory) {
  const $ = cheerio.load(text, { decodeEntities: false });
  let changed = false;
  const original = text;

  function replaceAttribute(element, attribute) {
    const value = $(element).attr(attribute);
    if (!value) return;
    const next = targetFor(value, base, manifest, filesDirectory, currentFile);
    if (next && next !== value) {
      $(element).attr(attribute, next);
      changed = true;
    }
  }

  $('a, area').each((index, element) => replaceAttribute(element, 'href'));
  $('img, script, iframe, embed, source, track, video, audio, object').each((index, element) => {
    replaceAttribute(element, 'src');
    replaceAttribute(element, 'data');
  });
  $('link').each((index, element) => replaceAttribute(element, 'href'));
  $('form').each((index, element) => replaceAttribute(element, 'action'));
  $('img, source').each((index, element) => {
    const value = $(element).attr('srcset');
    if (!value) return;
    const next = value.split(',').map((part) => {
      const tokens = part.trim().split(/\s+/);
      if (!tokens.length || !tokens[0]) return part.trim();
      const target = targetFor(tokens[0], base, manifest, filesDirectory, currentFile);
      if (target) {
        tokens[0] = target;
        changed = true;
      }
      return tokens.join(' ');
    }).filter(Boolean).join(', ');
    if (next !== value) $(element).attr('srcset', next);
  });
  $('[style]').each((index, element) => {
    const value = $(element).attr('style');
    if (!value) return;
    const next = rewriteCssText(value, base, manifest, currentFile, filesDirectory);
    if (next !== value) {
      $(element).attr('style', next);
      changed = true;
    }
  });
  $('style').each((index, element) => {
    const value = $(element).html();
    if (!value) return;
    const next = rewriteCssText(value, base, manifest, currentFile, filesDirectory);
    if (next !== value) {
      $(element).text(next);
      changed = true;
    }
  });

  const result = $.html();
  return { text: result, changed: changed || result !== original };
}

function rewriteFiles(filesDirectory, manifest) {
  const entries = reverseManifest(manifest || {});
  let rewritten = 0;
  let skipped = 0;
  if (!Object.keys(manifest || {}).length) return { rewritten, skipped };
  for (const file of listFiles(filesDirectory)) {
    if (!/\.(html?|css)$/i.test(file)) continue;
    let size = 0;
    try {
      size = fs.statSync(file).size;
    } catch (error) {
      skipped++;
      continue;
    }
    if (size > MAX_REWRITE_BYTES) {
      skipped++;
      continue;
    }
    const relative = path.relative(filesDirectory, file).split(path.sep).join('/');
    const base = entries.get(relative) || null;
    let text = fs.readFileSync(file, 'utf8');
    const original = text;
    if (/\.(html?|htm)$/i.test(file)) {
      const result = rewriteHtml(text, base, manifest, file, filesDirectory);
      text = result.text;
      if (!result.changed) {
        skipped++;
        continue;
      }
    } else {
      const next = rewriteCssText(text, base, manifest, file, filesDirectory);
      if (next === text) {
        skipped++;
        continue;
      }
      text = next;
    }
    if (text === original) {
      skipped++;
      continue;
    }
    fs.writeFileSync(file, text, 'utf8');
    rewritten++;
  }
  return { rewritten, skipped };
}

module.exports = { MAX_REWRITE_BYTES, rewriteFiles, rewriteCssText, rewriteHtml };
