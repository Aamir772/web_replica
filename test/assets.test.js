'use strict';

process.env.NODE_ENV = 'test';
process.env.ALLOW_TEST_HOSTS = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const { discoverCss, discoverHtml } = require('../lib/crawler/asset-discovery');
const { classify, localPathFor } = require('../lib/crawler/path-mapper');
const { safeSegments } = require('../lib/crawler/url-normalizer');

test('HTML discovery finds links, assets, srcset and background images', () => {
  const html = `<html>
    <head>
      <link rel="stylesheet" href="/style.css">
      <style>body { background: url('/bg.png') } @import '/extra.css';</style>
    </head>
    <body>
      <a href="/page2?b=2&a=1#top">Next</a>
      <script src="/app.js"></script>
      <img src="/logo.png" srcset="/logo-2x.png 2x, /logo-3x.png 3x">
      <video src="/clip.mp4"></video>
      <div style="background-image: url('/inline.png')"></div>
    </body>
  </html>`;
  const result = discoverHtml(html, 'https://example.com/');
  assert.ok(result.links.includes('https://example.com/page2?a=1&b=2'));
  const urls = result.assets.map((asset) => asset.url);
  for (const expected of ['/style.css', '/app.js', '/logo.png', '/logo-2x.png', '/logo-3x.png', '/clip.mp4', '/bg.png', '/extra.css', '/inline.png']) {
    assert.ok(urls.includes('https://example.com' + expected), expected);
  }
  assert.equal(result.assets.find((asset) => asset.url.endsWith('/logo.png')).type, 'image');
  assert.equal(result.assets.find((asset) => asset.url.endsWith('/clip.mp4')).type, 'video');
});

test('CSS discovery finds url and @import references', () => {
  const css = '/* url("/ignored.png") */ body { background: url(/bg.webp); } @import url("/theme.css");';
  const assets = discoverCss(css, 'https://example.com/css/main.css');
  const urls = assets.map((asset) => asset.url);
  assert.deepEqual(urls.sort(), ['https://example.com/bg.webp', 'https://example.com/theme.css']);
});

test('resource classification and local paths are safe', () => {
  assert.equal(classify('text/css', 'https://example.com/a', undefined), 'css');
  assert.equal(classify('image/svg+xml', 'https://example.com/a', undefined), 'svg');
  assert.equal(classify('application/octet-stream', 'https://example.com/a.woff2', undefined), 'font');
  const url = 'https://example.com/assets/../../etc/passwd';
  const relative = localPathFor(url, 'other', undefined, safeSegments(new URL(url)));
  assert.ok(!relative.includes('..'));
  assert.ok(relative.startsWith('assets/'));
  assert.match(relative, /^[a-zA-Z0-9._/-]+$/);
});
