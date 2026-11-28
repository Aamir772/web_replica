'use strict';

function scoreValidation(categories) {
  const weights = {
    visual: 0.2,
    content: 0.2,
    structural: 0.15,
    assets: 0.15,
    links: 0.1,
    responsive: 0.1,
    offline: 0.1
  };
  const values = {
    visual: Number(categories.visual) || 0,
    content: Number(categories.content) || 0,
    structural: Number(categories.structural) || 0,
    assets: Number(categories.assets) || 0,
    links: Number(categories.links) || 0,
    responsive: Number(categories.responsive) || 0,
    offline: Number(categories.offline) || 0
  };
  const overall = Math.round(Object.keys(weights).reduce((sum, key) => sum + (values[key] * weights[key]), 0));
  return { overall, weights, values };
}

module.exports = { scoreValidation };
