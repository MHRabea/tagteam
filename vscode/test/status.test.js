'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { describe, ago } = require('../src/status');

const now = Date.parse('2026-11-29T12:00:00Z');
const h = { id: 'x', created_at: '2026-11-29T10:00:00Z', source: 'agent', agent: 'claude-code', title: 'Refunds', next_action: 'Add the refund handler', tests: 'pass' };

test('ago', () => {
  assert.equal(ago('2026-11-29T11:55:00Z', now), '5m ago');
  assert.equal(ago('2026-11-29T10:00:00Z', now), '2h ago');
  assert.equal(ago('2026-11-25T12:00:00Z', now), '4d ago');
});

test('levels: error, none, fresh, stale, blocked', () => {
  assert.equal(describe(null).level, 'error');
  assert.equal(describe({ handoff: null, drift: [], guardrails: [], gaps: [] }).level, 'none');
  const fresh = describe({ handoff: h, drift: [], guardrails: [], gaps: [] }, now);
  assert.equal(fresh.level, 'ok');
  assert.match(fresh.text, /fresh \(2h ago\)/);
  assert.match(fresh.tooltip, /Next: Add the refund handler/);
  assert.equal(describe({ handoff: h, drift: ['2 new commits'], guardrails: [], gaps: [] }, now).level, 'stale');
  const blocked = describe({ handoff: h, drift: ['x'], guardrails: [{ constraint: 'No payments', files: ['src/p.js'] }], gaps: [] }, now);
  assert.equal(blocked.level, 'blocked');
  assert.match(blocked.tooltip, /No payments: src\/p\.js/);
});
