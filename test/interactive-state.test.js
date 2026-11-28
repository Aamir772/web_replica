'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { safeCandidate } = require('../lib/crawler/interactive-state');

test('interactive-state candidate filtering avoids unsafe actions', () => {
  assert.equal(safeCandidate('Buy now', 'button', 'button', 'false'), false);
  assert.equal(safeCandidate('Show more', 'button', 'button', 'false'), true);
  assert.equal(safeCandidate('Tab one', 'tab', 'button', 'false'), true);
  assert.equal(safeCandidate('Already open', 'button', 'button', 'true'), false);
});
