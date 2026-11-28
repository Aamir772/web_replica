'use strict';

function buildStrategy(classification, profile, config, runtime = {}) {
  const recommended = classification.recommendedStrategy || {};
  const browserAvailable = runtime.browserAvailable !== false;
  const selected = [];
  const notSelected = [];
  const reasons = [];

  function select(name, enabled, reason) {
    if (enabled) {
      selected.push(name);
      reasons.push(name + ': ' + reason);
    } else {
      notSelected.push(name);
      reasons.push(name + ': not selected (' + reason + ')');
    }
  }

  select('http-capture', true, 'Baseline permitted HTTP capture is always enabled.');
  select('browser-rendering', Boolean(recommended.browserRendering) && browserAvailable, recommended.browserRendering ? (browserAvailable ? 'JavaScript or application signals require rendered DOM capture.' : 'Browser runtime is unavailable; HTTP fallback will be used.') : 'Static signals are sufficient for HTTP capture.');
  select('sitemap-discovery', Boolean(recommended.sitemapDiscovery), recommended.sitemapDiscovery ? 'Sitemap is available and can improve route coverage.' : 'No sitemap was detected.');
  select('dom-discovery', true, 'DOM links and assets are always discovered from captured HTML.');
  select('route-discovery', Boolean(recommended.routeDiscovery), recommended.routeDiscovery ? 'Multiple or application-style routes were detected.' : 'Route discovery is limited to ordinary navigation.');
  select('pagination-discovery', Boolean(recommended.paginationDiscovery), recommended.paginationDiscovery ? 'Pagination patterns were detected.' : 'No pagination patterns were detected.');
  select('asset-discovery', true, 'Assets are discovered from HTML, CSS and rendered DOM.');
  select('responsive-capture', Boolean(recommended.responsiveCapture) && (recommended.browserRendering || browserAvailable), 'Responsive screenshots improve visual validation.');
  select('validation-retries', Boolean(recommended.validationRetries), 'Validation-based retries are enabled within hard limits.');

  const effectiveConfig = Object.assign({}, config || {}, {
    browserRendering: Boolean(recommended.browserRendering) && browserAvailable,
    renderingMode: (Boolean(recommended.browserRendering) && browserAvailable) ? 'browser' : 'static',
    sitemapDiscovery: Boolean(recommended.sitemapDiscovery),
    adaptive: true
  });

  return {
    classification: classification.classification,
    confidence: classification.confidence,
    uncertainty: classification.uncertainty,
    technologies: classification.technologies,
    evidence: classification.evidence,
    selectedMethods: selected,
    notSelectedMethods: notSelected,
    reasons,
    effectiveConfig,
    browserAvailable,
    fallbackReason: browserAvailable ? null : 'Browser runtime is unavailable; browser-dependent methods were disabled.'
  };
}

module.exports = { buildStrategy };
