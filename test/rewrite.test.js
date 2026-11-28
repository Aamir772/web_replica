'use strict';

process.env.NODE_ENV = 'test';
process.env.ALLOW_TEST_HOSTS = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rewriteFiles } = require('../lib/crawler/html-rewriter');

test('HTML and CSS references are rewritten to local paths', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sas-rewrite-'));
  const files = path.join(root, 'files');
  fs.mkdirSync(path.join(files, 'pages'), { recursive: true });
  fs.mkdirSync(path.join(files, 'images'), { recursive: true });
  fs.writeFileSync(path.join(files, 'pages', 'index.html'), '<html><body><img src="https://example.com/hero.png" srcset="https://example.com/hero.png 2x"><style>body{background:url(https://example.com/hero.png)}</style></body></html>');
  const manifest = { 'https://example.com/hero.png': 'images/hash-hero.png' };
  fs.writeFileSync(path.join(files, 'images', 'hash-hero.png'), 'x');
  const result = rewriteFiles(files, manifest);
  assert.ok(result.rewritten >= 1);
  const html = fs.readFileSync(path.join(files, 'pages', 'index.html'), 'utf8');
  assert.match(html, /images\/hash-hero\.png/);
  assert.doesNotMatch(html, /https:\/\/example\.com\/hero\.png/);
});
