'use strict';

const crypto = require('crypto');

const DIRECTORIES = Object.freeze({
  page: 'pages',
  html: 'pages',
  css: 'css',
  script: 'scripts',
  image: 'images',
  svg: 'images',
  font: 'fonts',
  audio: 'media',
  video: 'media',
  media: 'media',
  other: 'assets'
});

const MIME_EXTENSIONS = Object.freeze({
  'text/html': '.html',
  'text/css': '.css',
  'application/javascript': '.js',
  'text/javascript': '.js',
  'image/svg+xml': '.svg',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
  'font/woff': '.woff',
  'font/woff2': '.woff2',
  'audio/mpeg': '.mp3',
  'video/mp4': '.mp4',
  'application/pdf': '.pdf'
});

const TYPE_EXTENSIONS = Object.freeze({
  page: '.html',
  html: '.html',
  css: '.css',
  script: '.js',
  image: '.bin',
  svg: '.svg',
  font: '.woff2',
  audio: '.bin',
  video: '.bin',
  media: '.bin',
  other: '.bin'
});

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'tif', 'tiff']);
const FONT_EXTENSIONS = new Set(['woff', 'woff2', 'ttf', 'otf', 'eot']);
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'flac', 'aac']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v']);

function extensionOf(url) {
  let pathname = '';
  try {
    pathname = new URL(url).pathname;
  } catch (error) {
    return '';
  }
  const match = /\.([a-z0-9]{1,5})$/i.exec(pathname);
  return match ? match[1].toLowerCase() : '';
}

function classify(contentType, url, hint) {
  const mime = String(contentType || '').toLowerCase().split(';')[0].trim();
  const ext = extensionOf(url);
  if (mime.includes('html') || ext === 'html' || ext === 'htm') return 'page';
  if (mime.includes('css') || ext === 'css') return 'css';
  if (/javascript|ecmascript/.test(mime) || ['js', 'mjs', 'cjs'].includes(ext)) return 'script';
  if (mime.includes('svg') || ext === 'svg') return 'svg';
  if (mime.startsWith('image/') || IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (mime.includes('font') || mime.includes('woff') || FONT_EXTENSIONS.has(ext)) return 'font';
  if (mime.startsWith('audio/') || AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (mime.startsWith('video/') || VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (hint && DIRECTORIES[hint]) return hint;
  return 'other';
}

function extensionFor(type, contentType, url) {
  const mime = String(contentType || '').toLowerCase().split(';')[0].trim();
  if (MIME_EXTENSIONS[mime]) return MIME_EXTENSIONS[mime];
  const ext = extensionOf(url);
  if (ext && /^[a-z0-9]{1,5}$/.test(ext)) return '.' + ext;
  return TYPE_EXTENSIONS[type] || '.bin';
}

function localPathFor(url, type, contentType, segments) {
  const parsed = new URL(url);
  const parts = Array.from(segments || []);
  let filename = parts.pop() || 'index';
  if (parsed.pathname.endsWith('/')) filename = 'index';
  const extension = extensionFor(type, contentType, url);
  if (!filename.toLowerCase().endsWith(extension.toLowerCase())) filename += extension;
  const hash = crypto.createHash('sha256').update(url).digest('hex').slice(0, 10);
  const relative = [DIRECTORIES[type] || 'assets', ...parts, hash + '-' + filename].join('/');
  return relative.length > 240 ? relative.slice(-240).replace(/^[^/]*\//, '') : relative;
}

module.exports = { classify, DIRECTORIES, extensionFor, localPathFor };
