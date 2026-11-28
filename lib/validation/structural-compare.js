'use strict';

const cheerio = require('cheerio');

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function extractFeatures(html) {
  const $ = cheerio.load(String(html || ''));
  const headings = $('h1,h2,h3,h4,h5,h6').map((index, element) => normalizeText($(element).text())).get().filter(Boolean);
  const paragraphs = $('p,li,blockquote').map((index, element) => normalizeText($(element).text())).get().filter(Boolean);
  const images = $('img').map((index, element) => ({ src: $(element).attr('src') || '', alt: normalizeText($(element).attr('alt')) })).get();
  const links = $('a[href]').map((index, element) => ({ href: $(element).attr('href') || '', text: normalizeText($(element).text()) })).get();
  const forms = $('form').length;
  const sections = $('main,section,article,nav,header,footer,aside').length;
  const text = normalizeText($('body').text());
  const tokens = new Set(text.split(' ').filter((token) => token.length > 2));
  return { headings, paragraphs, images, links, forms, sections, text, tokens };
}

function compareStructural(originalHtml, archivedHtml) {
  const original = extractFeatures(originalHtml);
  const archived = extractFeatures(archivedHtml);
  const headingMatches = original.headings.filter((heading) => archived.headings.includes(heading)).length;
  const paragraphMatches = original.paragraphs.filter((paragraph) => archived.paragraphs.includes(paragraph)).length;
  const imageCountScore = original.images.length ? Math.min(100, Math.round((archived.images.length / original.images.length) * 100)) : 100;
  const linkCountScore = original.links.length ? Math.min(100, Math.round((archived.links.length / original.links.length) * 100)) : 100;
  const headingScore = original.headings.length ? Math.round((headingMatches / original.headings.length) * 100) : 100;
  const paragraphScore = original.paragraphs.length ? Math.round((paragraphMatches / original.paragraphs.length) * 100) : 100;
  const formScore = original.forms === archived.forms ? 100 : Math.max(0, 100 - Math.abs(original.forms - archived.forms) * 25);
  const sectionScore = original.sections ? Math.min(100, Math.round((archived.sections / original.sections) * 100)) : 100;
  const score = Math.round((headingScore * 0.2) + (paragraphScore * 0.25) + (imageCountScore * 0.15) + (linkCountScore * 0.15) + (formScore * 0.1) + (sectionScore * 0.15));
  return {
    score,
    original: { headings: original.headings.length, paragraphs: original.paragraphs.length, images: original.images.length, links: original.links.length, forms: original.forms, sections: original.sections },
    archived: { headings: archived.headings.length, paragraphs: archived.paragraphs.length, images: archived.images.length, links: archived.links.length, forms: archived.forms, sections: archived.sections },
    matches: { headings: headingMatches, paragraphs: paragraphMatches },
    missingHeadings: original.headings.filter((heading) => !archived.headings.includes(heading)),
    missingParagraphs: original.paragraphs.filter((paragraph) => !archived.paragraphs.includes(paragraph)).slice(0, 20)
  };
}

function compareContent(originalHtml, archivedHtml) {
  const original = extractFeatures(originalHtml);
  const archived = extractFeatures(archivedHtml);
  const matchedTokens = [...original.tokens].filter((token) => archived.tokens.has(token)).length;
  const coverage = original.tokens.size ? Math.round((matchedTokens / original.tokens.size) * 100) : 100;
  return {
    score: coverage,
    originalTokens: original.tokens.size,
    archivedTokens: archived.tokens.size,
    matchedTokens,
    missingHeadings: original.headings.filter((heading) => !archived.headings.includes(heading)),
    contentLengthOriginal: original.text.length,
    contentLengthArchived: archived.text.length
  };
}

module.exports = { compareContent, compareStructural, extractFeatures, normalizeText };
