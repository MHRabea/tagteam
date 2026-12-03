// Duplicate rules: agents restate the same rule in their own words on every handoff.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo } from './helpers.js';
import * as store from '../src/store.js';
import { compareRule, mergeRule, dedupeRules } from '../src/rules.js';

const LIC = ['LICENSE', 'NOTICE'];

test('same text up to case, spacing and punctuation is a duplicate', () => {
  assert.equal(compareRule({ text: 'Keep auth native.' }, { text: 'keep  AUTH native' }), 'same');
});

test('same paths and enforcement: the guard acts the same, so it is a duplicate', () => {
  assert.equal(compareRule({ text: 'License changes need approval', paths: LIC }, { text: 'Preserve LICENSE and NOTICE unless approved.', paths: ['NOTICE', 'LICENSE'] }), 'same');
  assert.equal(compareRule({ text: 'x', paths: LIC }, { text: 'y', paths: LIC, enforce: 'warn' }), null, 'warn-only differs');
  assert.equal(compareRule({ text: 'x', paths: LIC }, { text: 'y', paths: ['LICENSE'] }), null, 'other paths differ');
});

test('a reworded rule with no new words is a duplicate; a more detailed one replaces the saved one', () => {
  const long = { text: 'Do not market tagteam as a way around Claude usage limits. Lead demos with compaction or a new session.' };
  const short = { text: 'Do not market as a way around usage limits.' };
  assert.equal(compareRule(long, short), 'same');
  assert.equal(compareRule(short, long), 'wider');
  assert.deepEqual(mergeRule([short], long).list, [long]);
  assert.equal(compareRule({ text: 'Plugin icon before plugin directory submission.' }, { text: 'Add the plugin icon before any plugin directory submission.' }), 'wider');
});

test('different rules stay apart', () => {
  assert.equal(compareRule({ text: 'Do not change the payment gateway' }, { text: 'Keep account authentication native and user-directed.' }), null);
  assert.equal(compareRule({ text: 'No force push' }, { text: 'No force merge' }), null, 'too short to judge by words');
});

test('dedupeRules collapses a real pile-up to the distinct rules', () => {
  const pile = [
    { text: 'License and attribution files change only with maintainer approval', paths: LIC },
    { text: 'Do not market as a way around usage limits.' },
    { text: 'Changes to LICENSE or NOTICE require maintainer approval', paths: LIC },
    { text: 'Plugin icon before plugin directory submission.' },
    { text: 'Do not market tagteam as a way around Claude usage limits.' },
    { text: 'Add plugin icon before any plugin directory submission.' },
    { text: 'Keep account authentication native and user-directed.' },
  ];
  assert.deepEqual(dedupeRules(pile).map((c) => c.text), [
    'License and attribution files change only with maintainer approval',
    'Do not market tagteam as a way around Claude usage limits.',
    'Add plugin icon before any plugin directory submission.',
    'Keep account authentication native and user-directed.',
  ]);
});

test('store: adding a restated rule writes nothing new; a local duplicate of a shared rule is hidden', () => {
  const root = makeRepo();
  store.ensureProject(root);
  store.addConstraint(root, { text: 'Do not change payments', paths: ['src/payments/**'] });
  store.addConstraint(root, { text: 'Never edit the payment code.', paths: ['src/payments/**'] });
  assert.equal(store.readConstraints(root).length, 1);
  store.addSharedConstraint(root, { text: 'Payments are frozen', paths: ['src/payments/**'] });
  assert.deepEqual(store.allConstraints(root).map((c) => c.text), ['Payments are frozen'], 'local duplicate of a shared rule is dropped');
});
