'use strict';

function extractLinks($, baseUrl) {
  const urls = [];
  $('a[href], area[href]').each((index, element) => {
    const href = $(element).attr('href');
    if (!href) return;
    urls.push(href);
  });
  return urls;
}

module.exports = { extractLinks };
