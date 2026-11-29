// pending_checks: a "tests: pass" must not hide checks that never ran.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo } from './helpers.js';
import * as store from '../src/store.js';
import { capture, contextPack, renderHandoff, handoffGaps, statusJson, prReport, HandoffInput } from '../src/handoff.js';
import { normalise } from '../src/summarize.js';

const base = { task: { title: 'Refunds', acceptance: [] }, completed: ['refund() written'], in_progress: [], next_action: 'Run the refund path against the payment sandbox', known_issues: [], decisions: [], constraints: [] };
const pending = [{ check: 'refund path against the payment sandbox', why: 'no sandbox key here' }, { check: 'refund of an unpaid order' }];

test('pending checks are shown at the top of the context, once, and flagged against a pass', () => {
  const root = makeRepo();
  store.ensureProject(root);
  capture(root, { source: 'agent', agent: 'codex', fields: HandoffInput.parse({ ...base, tests: { command: 'npm test', result: 'pass' }, pending_checks: pending }) });
  const pack = contextPack(root);
  assert.match(pack, /## ⚠ Not checked yet — do not treat this work as verified/);
  assert.match(pack, /refund path against the payment sandbox \(not run: no sandbox key here\)/);
  assert.match(pack, /says pass, but it does not cover these/);
  assert.equal(pack.match(/refund of an unpaid order/g).length, 1, 'not repeated in the handoff section');
  assert.ok(pack.indexOf('Not checked yet') < pack.indexOf('## Current task'), 'before the handoff body');
  assert.match(renderHandoff(store.latestHandoff(root)), /### ⚠ Not checked yet/, 'tagteam show lists them too');
  assert.ok(handoffGaps(store.latestHandoff(root)).some((g) => /2 check\(s\) have not run/.test(g)));
  assert.equal(statusJson(root).handoff.pending_checks.length, 2);
});

test('no pending checks: nothing extra, and no gap', () => {
  const root = makeRepo();
  store.ensureProject(root);
  capture(root, { source: 'agent', agent: 'codex', fields: HandoffInput.parse({ ...base, tests: { result: 'pass' } }) });
  assert.doesNotMatch(contextPack(root), /Not checked yet/);
  assert.ok(!handoffGaps(store.latestHandoff(root)).some((g) => /have not run/.test(g)));
});

test('auto saves carry pending checks forward; the PR report lists them', () => {
  const root = makeRepo();
  store.ensureProject(root);
  store.writeSettings(root, { share: true });
  capture(root, { source: 'agent', agent: 'codex', fields: HandoffInput.parse({ ...base, tests: { result: 'pass' }, pending_checks: pending }) });
  capture(root, { source: 'auto', reason: 'session_end' });
  assert.equal(store.latestHandoff(root).pending_checks.length, 2);
  assert.match(prReport(root, 'HEAD'), /\*\*⚠ Not checked yet\*\*\n- refund path against the payment sandbox/);
});

test('summarizer output: empty entries dropped', () => {
  const r = normalise({ ...base, pending_checks: [{ check: '', why: '' }, { check: 'load test', why: '' }, null] });
  assert.deepEqual(r.pending_checks, [{ check: 'load test' }]);
});
