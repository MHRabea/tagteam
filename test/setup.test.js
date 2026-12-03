// tagteam setup: one command that finds the agents and wires each one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeRepo } from './helpers.js';
import { detectAgents, setup } from '../src/setup.js';

const emptyHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tt-home-'));
const none = () => false;

test('detects agents from PATH, the home folder and the repo', () => {
  const root = makeRepo();
  const home = emptyHome();
  fs.mkdirSync(path.join(home, '.codex'));
  fs.mkdirSync(path.join(home, '.gemini', 'antigravity'), { recursive: true });
  fs.writeFileSync(path.join(root, '.clinerules'), '');
  const found = detectAgents(root, { onPath: (c) => c === 'claude', home });
  assert.deepEqual(found, [
    { agent: 'claude', why: 'claude on PATH' },
    { agent: 'codex', why: '~/.codex' },
    { agent: 'antigravity', why: '~/.gemini/antigravity' },
    { agent: 'cline', why: '.clinerules in this repo' },
  ]);
});

test('Antigravity alone does not count as Gemini CLI (they share ~/.gemini)', () => {
  const root = makeRepo();
  const home = emptyHome();
  fs.mkdirSync(path.join(home, '.gemini', 'antigravity'), { recursive: true });
  assert.deepEqual(detectAgents(root, { onPath: none, home }).map((f) => f.agent), ['antigravity']);
});

test('setup wires every detected agent, and says which were not found', () => {
  const root = makeRepo();
  const home = emptyHome();
  const { installed, lines } = setup(root, { onPath: (c) => c === 'claude' || c === 'codex', home });
  assert.deepEqual(installed, ['claude', 'codex']);
  assert.ok(fs.existsSync(path.join(root, '.claude', 'settings.local.json')));
  assert.match(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), /tagteam:start/);
  assert.ok(lines.some((l) => /^Not found here: cursor, gemini/.test(l)));
});

test('--agent names the agents; --dry-run writes nothing; unknown names fail', () => {
  const root = makeRepo();
  const dry = setup(root, { agents: ['cursor'], dryRun: true });
  assert.deepEqual(dry.installed, []);
  assert.deepEqual(dry.lines, ['would set up cursor (asked for)']);
  assert.ok(!fs.existsSync(path.join(root, '.cursor')));
  assert.deepEqual(setup(root, { agents: ['cursor'] }).installed, ['cursor']);
  assert.ok(fs.existsSync(path.join(root, '.cursor')));
  assert.throws(() => setup(root, { agents: ['nope'] }), /Unknown agent\(s\): nope/);
});

test('nothing found: a hint, no changes', () => {
  const root = makeRepo();
  const { installed, lines } = setup(root, { onPath: none, home: emptyHome() });
  assert.deepEqual(installed, []);
  assert.match(lines[0], /No agents found\. Name them: tagteam setup --agent/);
});
