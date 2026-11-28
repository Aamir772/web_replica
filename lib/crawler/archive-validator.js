'use strict';

const fs = require('fs');
const path = require('path');
const yauzl = require('yauzl');

function safeRelativePath(value) {
  return String(value || '').replace(/\\/g, '/').replace(/^\/+/, '');
}

function validateEntryPoint(sourceDirectory) {
  const root = path.resolve(sourceDirectory);
  const indexPath = path.join(root, 'index.html');
  if (!fs.existsSync(indexPath) || !fs.statSync(indexPath).isFile()) {
    return { ok: false, reason: 'Missing files/index.html entry point.' };
  }
  const html = fs.readFileSync(indexPath, 'utf8');
  let target = '';
  const refresh = html.match(/http-equiv=["']?refresh["']?[^>]*content=["'][^"']*url=([^"'>\s]+)/i);
  if (refresh) target = safeRelativePath(refresh[1]);
  if (!target) {
    const href = html.match(/href=["']([^"']+)["']/i);
    if (href) target = safeRelativePath(href[1]);
  }
  if (!target) return { ok: false, reason: 'The entry point does not reference a captured homepage.' };
  const resolved = path.resolve(root, target.split('?')[0].split('#')[0]);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return { ok: false, reason: 'The entry point references an unsafe path.' };
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return { ok: false, reason: 'The entry point references a missing file: ' + target };
  return { ok: true, target };
}

function validateZip(zipPath) {
  if (!zipPath || !fs.existsSync(zipPath)) {
    return { ok: false, reason: 'Archive file does not exist.', entries: 0, bytes: 0, entryPoint: { ok: false, reason: 'Archive file does not exist.' } };
  }
  return new Promise((resolve) => {
    yauzl.open(zipPath, { lazyEntries: true }, (error, zipfile) => {
      if (error || !zipfile) {
        resolve({ ok: false, reason: error ? error.message : 'Could not open ZIP.', entries: 0, bytes: fs.statSync(zipPath).size, entryPoint: { ok: false, reason: 'Could not open ZIP.' } });
        return;
      }
      let entries = 0;
      let totalBytes = 0;
      let failed = false;
      const names = new Set();
      zipfile.on('entry', (entry) => {
        entries++;
        totalBytes += entry.uncompressedSize || 0;
        names.add(String(entry.fileName).replace(/\\/g, '/'));
        if (/\.\.(?:[\\/]|$)/.test(entry.fileName) || path.isAbsolute(entry.fileName)) {
          failed = true;
          zipfile.close();
          return;
        }
        zipfile.readEntry();
      });
      zipfile.on('end', () => {
        const hasEntryPoint = names.has('files/index.html');
        resolve({
          ok: !failed && entries > 0,
          reason: failed ? 'Unsafe ZIP entry path detected.' : (entries > 0 ? 'ZIP is valid.' : 'ZIP contains no entries.'),
          entries,
          bytes: totalBytes,
          entryPoint: hasEntryPoint ? { ok: true, target: 'files/index.html' } : { ok: false, reason: 'ZIP is missing files/index.html.' }
        });
      });
      zipfile.on('error', (zipError) => {
        resolve({ ok: false, reason: zipError.message, entries, bytes: totalBytes, entryPoint: { ok: false, reason: zipError.message } });
      });
      zipfile.readEntry();
    });
  });
}

module.exports = { validateEntryPoint, validateZip };
