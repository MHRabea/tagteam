// 0.7.2: list, edit and remove rules. Before this a rule could only be added, so a rule saved with the wrong
// paths (an agent once protected its own HANDOFF.md and docs/**) could only be fixed by editing JSON by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeRepo } from './helpers.js';
import * as store from '../src/store.js';
import { blockingRule, denyMessage } from '../src/guard.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const tt = (root, ...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: root, encoding: 'utf8', env: process.env });
  return { out: `${r.stdout}${r.stderr}`, status: r.status };
};

function setup() {
  const root = makeRepo();
  store.ensureProject(root);
  store.addSharedConstraint(root, { text: 'Never edit the payment gateway', paths: ['src/gateway.js'] });
  store.addConstraint(root, { text: 'No custom cryptography' });
  store.addConstraint(root, { text: 'No secrets in handoffs', paths: ['HANDOFF.md', 'docs/**'] });
  return root;
}

test('list numbers shared rules first, then local, and says what each one blocks', () => {
  const root = setup();
  const { out, status } = tt(root, 'constraint', 'list');
  assert.equal(status, 0, out);
  assert.match(out, /1\. Never edit the payment gateway\n\s+shared \(repo\) · BLOCKS agent edits to: src\/gateway\.js/);
  assert.match(out, /2\. No custom cryptography\n\s+local · reminder only, blocks nothing/);
  assert.match(out, /3\. No secrets in handoffs\n\s+local · BLOCKS agent edits to: HANDOFF\.md, docs\/\*\*/);
  const json = JSON.parse(tt(root, 'constraints', '--json').out);
  assert.deepEqual(json.map((c) => [c.n, c.shared]), [[1, true], [2, false], [3, false]]);
});

test('edit --no-paths keeps the rule as a reminder and lifts the block', () => {
  const root = setup();
  assert.ok(blockingRule(root, 'HANDOFF.md'));
  const { out, status } = tt(root, 'constraint', 'edit', '3', '--no-paths');
  assert.equal(status, 0, out);
  assert.match(out, /reminder only/);
  assert.equal(blockingRule(root, 'HANDOFF.md'), null);
  assert.deepEqual(store.readConstraints(root)[1], { text: 'No secrets in handoffs' });
});

test('edit changes text, paths and enforcement; a shared rule is edited in the repo file', () => {
  const root = setup();
  tt(root, 'constraint', 'edit', '2', '--text', 'No home-made crypto', '--paths', 'src/crypto/**', '--warn-only');
  assert.deepEqual(store.readConstraints(root)[0], { text: 'No home-made crypto', paths: ['src/crypto/**'], enforce: 'warn' });
  assert.equal(blockingRule(root, 'src/crypto/x.js'), null, 'warn-only never blocks');
  tt(root, 'constraint', 'edit', '2', '--block');
  assert.ok(blockingRule(root, 'src/crypto/x.js'));
  const { out } = tt(root, 'constraint', 'edit', '1', '--paths', 'src/gateway/**');
  assert.match(out, /Shared rule: commit/);
  assert.deepEqual(store.readSharedConstraints(root)[0].paths, ['src/gateway/**']);
});

test('remove deletes exactly one rule; bad numbers and empty edits fail without changing anything', () => {
  const root = setup();
  const { out, status } = tt(root, 'constraint', 'remove', '2');
  assert.equal(status, 0, out);
  assert.match(out, /Removed: "No custom cryptography"/);
  assert.deepEqual(store.readConstraints(root).map((c) => c.text), ['No secrets in handoffs']);
  for (const args of [['remove', '9'], ['remove', 'x'], ['edit', '1'], ['edit', '1', '--paths', 'a', '--no-paths'], ['edit', '1', '--text', ' ']]) {
    const r = tt(root, 'constraint', ...args);
    assert.notEqual(r.status, 0, args.join(' '));
  }
  assert.equal(store.listRules(root).length, 2);
});

test('adding a blocking rule says which files agents can no longer edit; the guard message names the fix', () => {
  const root = makeRepo();
  const { out } = tt(root, 'constraint', 'No secrets in docs', '--paths', 'docs/**');
  assert.match(out, /Agents are now blocked from editing docs\/\*\*/);
  assert.doesNotMatch(tt(root, 'constraint', 'Be nice').out, /blocked/);
  assert.doesNotMatch(tt(root, 'constraint', 'Careful with CI', '--paths', '.github/**', '--warn-only').out, /blocked/);
  const msg = denyMessage('docs/a.md', { text: 'No secrets in docs', paths: ['docs/**'] });
  assert.match(msg, /tagteam constraint list/);
  assert.match(msg, /tagteam constraint edit <n> --no-paths/);
});
