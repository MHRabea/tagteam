// 0.5.2: two gaps reported by Filopateer Rizk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRepo, commit, write } from './helpers.js';
import * as store from '../src/store.js';
import { git, gitState, untrackedFiles } from '../src/git.js';
import { capture, computeDrift, checkRange, weakenedRules } from '../src/handoff.js';

const rule = { text: 'Do not change payments', paths: ['src/payments/**'] };

function repoWithSharedRule() {
  const root = makeRepo();
  store.ensureProject(root);
  store.addSharedConstraint(root, rule);
  write(root, 'src/payments/gateway.js', 'v1');
  commit(root, 'rules');
  return { root, base: git(root, 'rev-parse', 'HEAD') };
}

test('PR check: a branch cannot delete the rule and break it in the same change', () => {
  const { root, base } = repoWithSharedRule();
  fs.writeFileSync(store.sharedConstraintsFile(root), '[]\n');
  write(root, 'src/payments/gateway.js', 'v2');
  commit(root, 'drop the rule, change the gateway');
  const { violations } = checkRange(root, base);
  assert.ok(violations.some((v) => /removes or loosens shared rule.*Do not change payments/.test(v.constraint)), 'the removal is flagged');
  assert.ok(violations.some((v) => v.constraint === rule.text && v.files.includes('src/payments/gateway.js')), 'the base rule still applies');
});

test('PR check: loosening a rule (other paths, or warn-only) is flagged too', () => {
  const { root, base } = repoWithSharedRule();
  fs.writeFileSync(store.sharedConstraintsFile(root), JSON.stringify([{ ...rule, enforce: 'warn' }]));
  commit(root, 'make it warn-only');
  assert.ok(checkRange(root, base).violations.some((v) => /loosens/.test(v.constraint)));
  assert.deepEqual(weakenedRules([rule], [{ ...rule, paths: ['src/payments/gateway.js'] }]).length, 1, 'narrower paths');
  assert.deepEqual(weakenedRules([rule], [rule, { text: 'new' }]), [], 'adding a rule is fine');
});

test('PR check: adding a rule is not a violation, and the new rule applies', () => {
  const { root, base } = repoWithSharedRule();
  store.addSharedConstraint(root, { text: 'No changes to auth', paths: ['src/auth/**'] });
  write(root, 'src/auth/login.js', 'x');
  commit(root, 'new rule');
  const { violations } = checkRange(root, base);
  assert.ok(!violations.some((v) => /loosens/.test(v.constraint)));
  assert.ok(violations.some((v) => v.constraint === 'No changes to auth'));
});

test('PR check: no shared rules at the base works as before', () => {
  const root = makeRepo();
  const base = git(root, 'rev-parse', 'HEAD');
  store.addSharedConstraint(root, rule);
  write(root, 'src/payments/a.js', 'x');
  commit(root, 'first rules and a change');
  assert.ok(checkRange(root, base).violations.some((v) => v.constraint === rule.text));
});

test('drift: editing an untracked file after the handoff is detected', () => {
  const root = makeRepo();
  store.ensureProject(root);
  write(root, 'notes/new.js', 'first');
  const h = capture(root, { source: 'agent', agent: 'x', fields: { task: { title: 't', acceptance: [] }, completed: [], in_progress: [], next_action: 'n', known_issues: [], pending_checks: [], decisions: [], constraints: [] } });
  assert.deepEqual(computeDrift(root, h, gitState(root)), []);
  write(root, 'notes/new.js', 'second');
  assert.ok(computeDrift(root, h, gitState(root)).some((w) => /Uncommitted changes differ/.test(w)));
});

test('untrackedFiles reads only "??" entries, skipping rename sources', () => {
  assert.deepEqual(untrackedFiles('?? a.js\0 M b.js\0R  new.js\0old.js\0?? dir/c.js\0'), ['a.js', 'dir/c.js']);
  assert.ok(path.isAbsolute(makeRepo()));
});
