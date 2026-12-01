// Claude Code passes at most 10,000 characters of hook output to the model (past that, a ~2 KB preview), so
// the context pack must fit, and keep the parts that matter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo } from './helpers.js';
import * as store from '../src/store.js';
import { capture, contextPack, renderHandoff, HandoffInput, HOOK_MAX_CHARS } from '../src/handoff.js';

const fields = (over = {}) =>
  HandoffInput.parse({
    task: { title: 'Refunds', acceptance: [] },
    completed: [],
    in_progress: [],
    next_action: 'Wire refund() into the checkout controller',
    known_issues: [],
    decisions: [],
    constraints: [],
    ...over,
  });

function bigProject() {
  const root = makeRepo();
  store.ensureProject(root);
  store.addConstraint(root, { text: 'Do not change payments', paths: ['src/payments/**'] });
  store.writeMemory(root, `# Project memory\n${'- an architecture note that goes on for a while\n'.repeat(400)}`);
  for (let i = 0; i < 10; i++) store.addDecision(root, { date: '2026-12-01', decision: `decision ${i} ${'x'.repeat(300)}`, why: 'because' });
  const steps = Array.from({ length: 60 }, (_, i) => `step ${i} ${'done carefully '.repeat(8)}`);
  capture(root, {
    source: 'agent',
    agent: 'claude-code',
    fields: fields({ completed: steps, pending_checks: [{ check: 'refund against the sandbox', why: 'no key' }] }),
  });
  return root;
}

test('a big project fits the hook limit and keeps warnings, rules, the next step and the footer', () => {
  const root = bigProject();
  const pack = contextPack(root);
  assert.ok(pack.length <= HOOK_MAX_CHARS, `pack is ${pack.length} chars`);
  assert.match(pack, /Not checked yet[\s\S]*refund against the sandbox/);
  assert.match(pack, /Do not change payments \[src\/payments\/\*\*\]/);
  assert.match(pack, /### Next action\nWire refund\(\) into the checkout controller/);
  assert.match(pack, /\(50 earlier, see `tagteam show`\)/, 'long lists keep the latest items');
  assert.match(pack, /step 59/);
  assert.doesNotMatch(pack, /step 10 /);
  assert.match(pack, /Shortened to fit the agent's context limit \(older handoff items, .*project memory.*\)/);
  assert.match(pack, /save_handoff\)\.\n$/, 'the footer survives');
});

test('the MCP tool and tagteam show still get everything', () => {
  const root = bigProject();
  const full = contextPack(root, { maxChars: Infinity });
  assert.ok(full.length > HOOK_MAX_CHARS);
  assert.match(full, /step 10 /);
  assert.doesNotMatch(full, /Shortened/);
  assert.match(renderHandoff(store.latestHandoff(root)), /step 0 /);
});

test('a small project is unchanged', () => {
  const root = makeRepo();
  store.ensureProject(root);
  capture(root, { source: 'agent', agent: 'codex', fields: fields({ completed: ['a', 'b'] }) });
  const pack = contextPack(root);
  assert.equal(pack, contextPack(root, { maxChars: Infinity }));
  assert.doesNotMatch(pack, /Shortened/);
});

test('even an oversized required section is cut to the limit', () => {
  const root = makeRepo();
  store.ensureProject(root);
  for (let i = 0; i < 200; i++) store.addConstraint(root, { text: `rule ${i} ${'r'.repeat(80)}` });
  capture(root, { source: 'agent', agent: 'codex', fields: fields() });
  assert.ok(contextPack(root).length <= HOOK_MAX_CHARS);
});
