'use strict';

const USER_AGENT = 'SiteArchiveStudio';

function normalizePattern(pattern) {
  return String(pattern || '').trim();
}

function patternToRegExp(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp('^' + escaped + (pattern.endsWith('$') ? '' : '.*') + '$');
}

function sameAgents(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function parseRobots(text) {
  const groups = [];
  let pendingAgents = [];
  let current = null;
  for (const line of String(text || '').split(/\r?\n/)) {
    const clean = line.replace(/#.*$/, '').trim();
    if (!clean) continue;
    const colon = clean.indexOf(':');
    if (colon === -1) continue;
    const field = clean.slice(0, colon).trim().toLowerCase();
    const value = clean.slice(colon + 1).trim();
    if (field === 'user-agent') {
      pendingAgents.push(value.toLowerCase());
      continue;
    }
    if (!pendingAgents.length) continue;
    if (!current || !sameAgents(current.agents, pendingAgents)) {
      current = groups.find((group) => sameAgents(group.agents, pendingAgents));
      if (!current) {
        current = { agents: Array.from(pendingAgents), rules: [], crawlDelay: null };
        groups.push(current);
      }
    }
    if ((field === 'disallow' || field === 'allow') && value) {
      current.rules.push({ type: field, pattern: normalizePattern(value), regex: patternToRegExp(value) });
    } else if (field === 'crawl-delay') {
      const delay = Number(value);
      if (Number.isFinite(delay) && delay >= 0) current.crawlDelay = delay;
    }
  }
  return { groups };
}

function createRobotsChecker(parsed, userAgent = USER_AGENT) {
  const allGroups = (parsed && parsed.groups) || [];
  const agent = userAgent.toLowerCase();
  const specific = allGroups.filter((group) => group.agents.includes(agent));
  const groups = specific.length ? specific : allGroups.filter((group) => group.agents.includes('*'));

  function isAllowed(url) {
    const target = typeof url === 'string' ? new URL(url) : url;
    const path = target.pathname + target.search;
    let bestLength = -1;
    let allowed = true;
    for (const group of groups) {
      for (const rule of group.rules) {
        if (!rule.regex.test(path)) continue;
        const length = rule.pattern.replace(/\$$/, '').length;
        if (length > bestLength || (length === bestLength && rule.type === 'allow')) {
          bestLength = length;
          allowed = rule.type === 'allow';
        }
      }
    }
    return allowed;
  }

  function crawlDelay() {
    let delay = 0;
    for (const group of groups) delay = Math.max(delay, group.crawlDelay || 0);
    return delay;
  }

  return { groups, isAllowed, crawlDelay };
}

function extractSitemaps(text) {
  const urls = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = /^\s*sitemap\s*:\s*(.+?)\s*$/i.exec(line.replace(/#.*$/, ''));
    if (match && match[1]) {
      const value = match[1].trim();
      if (value && !urls.includes(value)) urls.push(value);
    }
  }
  return urls;
}

module.exports = { USER_AGENT, createRobotsChecker, extractSitemaps, parseRobots };
