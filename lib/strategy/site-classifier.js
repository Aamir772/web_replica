'use strict';

function evidence(signal, found, weight, detail) {
  return { signal, found: Boolean(found), weight: Number(weight) || 0, detail: detail || '' };
}

function classifySite(profile, html, headers) {
  const source = String(html || '');
  const lower = source.toLowerCase();
  const technologies = [];
  const evidenceList = [];
  let score = {
    spa: 0,
    webApplication: 0,
    documentation: 0,
    blog: 0,
    news: 0,
    ecommerce: 0,
    portfolio: 0,
    static: 0
  };

  function addTechnology(name, found, detail) {
    if (found && !technologies.includes(name)) technologies.push(name);
    return found;
  }

  const nextJs = /__NEXT_DATA__/.test(source) || /_next\/static/.test(source) || /Next\.js/i.test(source);
  const react = /data-reactroot|__reactFiber|react\.production|react-dom/i.test(source);
  const vue = /__VUE__|data-v-|vue\.js|vue\.min\.js/i.test(source);
  const angular = /ng-version|angular\.js|zone\.js/i.test(source);
  const svelte = /svelte/i.test(source);
  const astro = /astro/i.test(source) || /data-astro/.test(source);
  const wordpress = /wp-content|wp-includes/i.test(source);
  const drupal = /Drupal|sites\/default\/files/i.test(source);

  if (addTechnology('Next.js', nextJs, 'Next.js runtime or asset markers')) score.spa += 30, score.webApplication += 20;
  if (addTechnology('React', react, 'React runtime markers')) score.spa += 20, score.webApplication += 15;
  if (addTechnology('Vue', vue, 'Vue runtime markers')) score.spa += 20, score.webApplication += 15;
  if (addTechnology('Angular', angular, 'Angular runtime markers')) score.spa += 20, score.webApplication += 15;
  if (addTechnology('Svelte', svelte, 'Svelte markers')) score.spa += 15;
  if (addTechnology('Astro', astro, 'Astro markers')) score.static += 10;
  if (addTechnology('WordPress', wordpress, 'WordPress paths')) score.blog += 25, score.static += 5;
  if (addTechnology('Drupal', drupal, 'Drupal paths')) score.webApplication += 15;

  const requiresJavaScript = Boolean(profile && profile.requiresJavaScript);
  const scriptCount = Number(profile && profile.scriptCount) || 0;
  const linkCount = Number(profile && profile.linkCount) || 0;
  const assetCounts = (profile && profile.assetCounts) || {};
  const hasNoscript = Boolean(profile && profile.hasNoscript);
  const sitemapAvailable = Boolean(profile && profile.sitemapAvailable);
  const ecommerce = /add to cart|shopping cart|checkout|product price|buy now/i.test(source);
  const documentation = /documentation|docs|api reference|tutorial|getting started/i.test(lower) && linkCount > 15;
  const blog = /blog|article|posted on|comments/i.test(lower) && linkCount > 10;
  const news = /news|breaking|latest stories|headline/i.test(lower);
  const portfolio = /portfolio|gallery|projects/i.test(lower);
  const spaRoot = /id=["'](app|root|__next|__nuxt)["']/.test(source);
  const forms = (source.match(/<form\b/gi) || []).length;

  if (ecommerce) { score.ecommerce += 40; evidenceList.push(evidence('ecommerce', true, 40, 'Commerce-related terms found')); }
  if (documentation) { score.documentation += 35; evidenceList.push(evidence('documentation', true, 35, 'Documentation terms and navigation found')); }
  if (blog) { score.blog += 25; evidenceList.push(evidence('blog', true, 25, 'Blog/article terms found')); }
  if (news) { score.news += 25; evidenceList.push(evidence('news', true, 25, 'News terms found')); }
  if (portfolio) { score.portfolio += 20; evidenceList.push(evidence('portfolio', true, 20, 'Portfolio/gallery terms found')); }
  if (requiresJavaScript) { score.spa += 15; score.webApplication += 10; evidenceList.push(evidence('javascript', true, 15, 'JavaScript-dependent content detected')); }
  if (spaRoot) { score.spa += 25; evidenceList.push(evidence('spa-root', true, 25, 'Application root element detected')); }
  if (scriptCount > 10) { score.webApplication += 15; evidenceList.push(evidence('scripts', true, 15, scriptCount + ' script tags')); }
  if (forms > 2) { score.webApplication += 10; evidenceList.push(evidence('forms', true, 10, forms + ' forms')); }
  if (linkCount > 40) { score.static += 10; score.documentation += 5; evidenceList.push(evidence('navigation', true, 10, linkCount + ' internal links')); }
  if (sitemapAvailable) { evidenceList.push(evidence('sitemap', true, 10, 'Sitemap available')); score.documentation += 5; score.static += 5; }
  if (hasNoscript) { evidenceList.push(evidence('noscript', true, 5, 'Noscript fallback present')); score.static += 5; }
  if (scriptCount <= 3 && linkCount > 10) { score.static += 25; evidenceList.push(evidence('low-javascript', true, 25, 'Low script count with navigation')); }

  const entries = Object.entries(score).sort((a, b) => b[1] - a[1]);
  const [classificationKey, classificationScore] = entries[0];
  const secondScore = entries[1] ? entries[1][1] : 0;
  const keyToLabel = {
    spa: 'single-page-application',
    webApplication: 'web-application',
    documentation: 'documentation',
    blog: 'blog',
    news: 'news',
    ecommerce: 'ecommerce',
    portfolio: 'portfolio',
    static: 'static-html'
  };
  const classification = keyToLabel[classificationKey] || 'unknown';
  const confidence = Math.max(20, Math.min(100, Math.round(classificationScore * 2.5 + (requiresJavaScript ? 10 : 0) + (technologies.length * 5))));
  const uncertainty = confidence < 60 ? 'Low confidence; classification is based on limited or conflicting signals.' : (secondScore > classificationScore * 0.8 ? 'Moderate uncertainty; multiple site types scored similarly.' : 'Classification is reasonably supported by detected signals.');

  const characteristics = {
    requiresJavaScript,
    scriptCount,
    linkCount,
    formCount: forms,
    assetCounts,
    sitemapAvailable,
    hasNoscript,
    framework: technologies[0] || 'unknown'
  };

  const recommendedStrategy = {
    httpCapture: true,
    browserRendering: classification === 'single-page-application' || classification === 'web-application' || requiresJavaScript || technologies.length > 0,
    sitemapDiscovery: sitemapAvailable,
    domDiscovery: true,
    routeDiscovery: classification === 'single-page-application' || classification === 'web-application' || linkCount > 20,
    paginationDiscovery: /page=|\/page\/|\?p=|pagination/i.test(source),
    assetDiscovery: true,
    responsiveCapture: true,
    validationRetries: true
  };

  return {
    classification,
    confidence,
    uncertainty,
    technologies,
    evidence: evidenceList,
    characteristics,
    recommendedStrategy,
    scores: score
  };
}

module.exports = { classifySite };
