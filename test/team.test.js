// 0.5.0: team mode. A shared handoff in .tagteam/handoff.json and a PR report.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRepo, commit, write } from './helpers.js';
import * as store from '../src/store.js';
import { capture, contextPack, prReport } from '../src/handoff.js';
import { git } from '../src/git.js';

const fields = (title) => ({ task: { title, acceptance: [] }, completed: ['did a thing'], in_progress: [], next_action: 'Open src/pay.js and add the refund handler', known_issues: [], tests: { command: 'npm test', result: 'pass' }, decisions: [], constraints: [] });

test('share off (default): nothing is written in the repo', () => {
  const root = makeRepo();
  store.ensureProject(root);
  capture(root, { source: 'agent', agent: 'claude-code', fields: fields('A') });
  assert.equal(fs.existsSync(store.sharedHandoffFile(root)), false);
});

test('share on: agent handoffs go to .tagteam/handoff.json without private fields; auto ones do not', () => {
  const root = makeRepo();
  store.ensureProject(root);
  store.writeSettings(root, { share: true });
  capture(root, { source: 'agent', agent: 'codex', session_id: 's1', fields: fields('Refunds'), recent_user_messages: ['my secret plan'], transcript_path: '/x' });
  const shared = JSON.parse(fs.readFileSync(store.sharedHandoffFile(root), 'utf8'));
  assert.equal(shared.task.title, 'Refunds');
  assert.equal(shared.session_id, undefined);
  assert.equal(shared.recent_user_messages, undefined);
  assert.equal(shared.transcript_path, undefined);
  const before = fs.readFileSync(store.sharedHandoffFile(root), 'utf8');
  capture(root, { source: 'auto', reason: 'session_end' });
  assert.equal(fs.readFileSync(store.sharedHandoffFile(root), 'utf8'), before);
});

test("a teammate's newer shared handoff is what resume shows", () => {
  const root = makeRepo();
  store.ensureProject(root);
  capture(root, { source: 'agent', agent: 'claude-code', fields: fields('My old task') });
  const teammate = { ...store.localHandoff(root), id: 'z-team', created_at: new Date(Date.now() + 60_000).toISOString(), task: { title: 'Teammate task', acceptance: [] }, agent: 'gemini' };
  store.writeSharedHandoff(root, teammate);
  const pack = contextPack(root);
  assert.match(pack, /Teammate task/);
  assert.match(pack, /shared in \.tagteam\/handoff\.json/);
  assert.doesNotMatch(pack, /My old task/);
  // A broken shared file never breaks resume.
  fs.writeFileSync(store.sharedHandoffFile(root), '{not json');
  assert.match(contextPack(root), /My old task/);
});

test('report: shared handoff, changes since it, and protected paths touched', () => {
  const root = makeRepo();
  store.ensureProject(root);
  const base = git(root, 'rev-parse', 'HEAD');
  store.addSharedConstraint(root, { text: 'Do not change payments', paths: ['src/payments/**'] });
  store.writeSettings(root, { share: true });
  capture(root, { source: 'agent', agent: 'claude-code', fields: fields('Refunds') });
  commit(root, 'handoff');
  write(root, 'src/payments/gateway.js', 'x');
  commit(root, 'touch payments');
  const md = prReport(root, base);
  assert.match(md, /^<!-- tagteam-report -->/);
  assert.match(md, /Protected paths touched/);
  assert.match(md, /Do not change payments/);
  assert.match(md, /Next action:\*\* Open src\/pay\.js/);
  assert.match(md, /2 commit\(s\) after/);
  assert.doesNotMatch(md, /handoff\.json`/, 'tagteam files are not listed as changes');
  assert.match(md, /`src\/payments\/gateway\.js`/);
});

test('report without a shared handoff says how to turn team mode on', () => {
  const root = makeRepo();
  const md = prReport(root, 'HEAD');
  assert.match(md, /No protected path touched/);
  assert.match(md, /tagteam share on/);
});
