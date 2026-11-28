'use strict';

const fs = require('fs');
const path = require('path');
const { rewriteFiles } = require('./html-rewriter');
const { generateReport } = require('./crawl-report');
const { generateFidelityReport } = require('./fidelity-report');
const { validateEntryPoint } = require('./archive-validator');

const SITES_DIRECTORY = path.join(__dirname, '..', '..', 'public', 'sites');

async function buildFromDirectory(sourceDirectory, zipName, extras = {}) {
  const safeName = path.basename(String(zipName)).replace(/\.zip$/i, '');
  if (!/^[a-zA-Z0-9_-]+$/.test(safeName)) throw new Error('Invalid archive name.');
  fs.mkdirSync(SITES_DIRECTORY, { recursive: true });
  const zipPath = path.join(SITES_DIRECTORY, safeName + '.zip');
  const { ZipArchive } = await import('archiver');
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(zipPath);
    const archive = new ZipArchive({ zlib: { level: 6 } });
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve({ file: safeName + '.zip', bytes: archive.pointer(), path: zipPath });
    };
    output.on('close', () => finish(null));
    output.on('error', finish);
    archive.on('warning', (warning) => {
      if (warning && warning.code !== 'ENOENT') finish(warning);
    });
    archive.on('error', finish);
    archive.pipe(output);
    archive.directory(sourceDirectory, 'files');
    for (const extra of extras.files || []) archive.append(extra.content, { name: extra.name });
    archive.finalize();
  });
}

function writeReports(store, jobId, details = {}) {
  const rewrite = rewriteFiles(store.filesPath(jobId), store.getCollection(jobId, 'manifest'));
  const report = generateReport(store, jobId, Object.assign({ rewrite }, details));
  return { report, rewrite };
}

function entryPointTarget(filesDirectory, manifest, seedUrl) {
  const relative = manifest && typeof manifest === 'object' ? manifest[seedUrl] : null;
  if (relative) {
    const target = path.join(filesDirectory, relative);
    if (fs.existsSync(target) && fs.statSync(target).isFile()) return String(relative).replace(/\\/g, '/');
  }
  const pagesDirectory = path.join(filesDirectory, 'pages');
  if (fs.existsSync(pagesDirectory)) {
    const htmlFiles = fs.readdirSync(pagesDirectory).filter((name) => /\.html?$/i.test(name)).sort();
    if (htmlFiles.length) return 'pages/' + htmlFiles[0];
  }
  const rootHtml = fs.readdirSync(filesDirectory).filter((name) => /\.html?$/i.test(name)).sort();
  if (rootHtml.length) return rootHtml[0];
  return null;
}

function createEntryPoint(filesDirectory, target) {
  if (!target) throw new Error('No captured homepage is available for the archive entry point.');
  const root = path.resolve(filesDirectory);
  const resolved = path.resolve(root, target);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) throw new Error('Archive entry point path is unsafe.');
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) throw new Error('Archive entry point references a missing file: ' + target);
  const safeTarget = target.replace(/"/g, '&quot;');
  const html = '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta http-equiv="refresh" content="0; url=' + safeTarget + '">\n<title>Site Archive Studio Entry Point</title>\n</head>\n<body>\n<p>Opening the archived homepage. If it does not open automatically, use this link:</p>\n<p><a href="' + safeTarget + '">Open archived homepage</a></p>\n</body>\n</html>\n';
  fs.writeFileSync(path.join(filesDirectory, 'index.html'), html, 'utf8');
}

async function buildArchive(store, jobId, details = {}) {
  const job = store.read(jobId);
  if (!job) throw new Error('Job not found.');
  const filesDirectory = store.filesPath(jobId);
  const reports = writeReports(store, jobId, details);
  const report = reports.report;
  const entryTarget = entryPointTarget(filesDirectory, store.getCollection(jobId, 'manifest'), job.seedUrl);
  createEntryPoint(filesDirectory, entryTarget);
  const entryValidation = validateEntryPoint(filesDirectory);
  if (!entryValidation.ok) throw new Error('Archive entry point is invalid: ' + entryValidation.reason);
  const readme = [
    'SITE ARCHIVE STUDIO',
    '',
    'Seed URL: ' + report.seedUrl,
    'Archived at: ' + report.finishedAt,
    'Status: ' + report.status,
    '',
    'Open files/index.html in a browser to view the captured homepage.',
    '',
    'IMPORTANT: This is a best-effort archive, not a complete offline clone.',
    ...report.limitations,
    '',
    'See crawl-report.json and failed-resources.json for details.'
  ].join('\n');
  const baseFiles = [
    { name: 'README.txt', content: readme },
    { name: 'crawl-report.json', content: JSON.stringify(report, null, 2) },
    { name: 'failed-resources.json', content: fs.readFileSync(store.filePath(jobId, 'failed-resources.json')) },
    { name: 'asset-inventory.json', content: fs.readFileSync(store.filePath(jobId, 'asset-inventory.json')) },
    { name: 'metadata.json', content: fs.readFileSync(store.filePath(jobId, 'metadata.json')) }
  ];
  const first = await buildFromDirectory(filesDirectory, job.id, { files: baseFiles });
  store.update(jobId, { archiveFile: first.file });
  const fidelity = await generateFidelityReport(store, jobId, { visualValidation: details.visualValidation });
  fs.writeFileSync(store.filePath(jobId, 'fidelity-report.json'), JSON.stringify(fidelity, null, 2));
  const finalResult = await buildFromDirectory(filesDirectory, job.id, {
    files: baseFiles.concat([{ name: 'fidelity-report.json', content: JSON.stringify(fidelity, null, 2) }])
  });
  store.update(jobId, { archiveFile: finalResult.file });
  return finalResult.file;
}

module.exports = { SITES_DIRECTORY, buildArchive, buildFromDirectory, writeReports };
