// 0.5.0: installs for Gemini CLI, OpenCode, Cline and Aider.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeRepo } from './helpers.js';
import * as store from '../src/store.js';
import { installGemini, installOpenCode, installCline, installAider, INSTALLERS } from '../src/install.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const read = (root, f) => fs.readFileSync(path.join(root, f), 'utf8');
const json = (root, f) => JSON.parse(read(root, f));
const hook = (root, args, input) => spawnSync(process.execPath, [CLI, ...args], { cwd: root, input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, TAGTEAM_GUARD: '' } });

test('every documented agent has an installer', () => {
  assert.deepEqual(Object.keys(INSTALLERS).sort(), ['aider', 'antigravity', 'claude', 'cline', 'codex', 'cursor', 'gemini', 'opencode']);
});

test('gemini: hooks, MCP and GEMINI.md, idempotent and keeping the user\'s own hooks', () => {
  const root = makeRepo();
  fs.mkdirSync(path.join(root, '.gemini'));
  fs.writeFileSync(path.join(root, '.gemini', 'settings.json'), JSON.stringify({ theme: 'x', hooks: { BeforeTool: [{ matcher: 'run_shell_command', hooks: [{ type: 'command', command: 'mine.sh' }] }] } }));
  installGemini(root);
  installGemini(root);
  const s = json(root, '.gemini/settings.json');
  assert.equal(s.theme, 'x');
  assert.deepEqual(s.hooks.SessionStart.map((g) => g.matcher), ['startup', 'resume', 'clear']);
  const before = s.hooks.BeforeTool.flatMap((g) => g.hooks.map((h) => h.command));
  assert.deepEqual(before, ['mine.sh', 'tagteam guard --hook']);
  assert.ok(s.mcpServers.tagteam);
  assert.equal(read(root, 'GEMINI.md').match(/tagteam:start/g).length, 1);
});

test('gemini: SessionStart output is JSON with additionalContext', () => {
  const root = makeRepo();
  store.ensureProject(root);
  store.addConstraint(root, { text: 'Never touch billing' });
  const r = hook(root, ['resume', '--hook', '--agent', 'gemini'], { cwd: root, source: 'startup' });
  const out = JSON.parse(r.stdout);
  assert.match(out.hookSpecificOutput.additionalContext, /Never touch billing/);
});

test('gemini: the guard blocks write_file, replace and run_shell_command on protected paths', () => {
  const root = makeRepo();
  store.ensureProject(root);
  store.addConstraint(root, { text: 'Do not change payments', paths: ['src/payments/**'] });
  const call = (tool_name, tool_input) => hook(root, ['guard', '--hook'], { cwd: root, tool_name, tool_input }).status;
  assert.equal(call('write_file', { file_path: 'src/payments/a.js', content: 'x' }), 2);
  assert.equal(call('replace', { file_path: path.join(root, 'src/payments/a.js'), old_string: 'a', new_string: 'b' }), 2);
  assert.equal(call('run_shell_command', { command: 'rm -rf payments', dir_path: 'src' }), 2);
  assert.equal(call('write_file', { file_path: '.gemini/settings.json', content: '{}' }), 2, 'its own hook settings');
  assert.equal(call('write_file', { file_path: 'src/app.js', content: 'x' }), 0);
  assert.equal(call('run_shell_command', { command: 'npm test' }), 0);
});

test('opencode: AGENTS.md block and opencode.json MCP entry', () => {
  const root = makeRepo();
  fs.writeFileSync(path.join(root, 'opencode.json'), JSON.stringify({ model: 'x' }));
  installOpenCode(root);
  const c = json(root, 'opencode.json');
  assert.equal(c.model, 'x');
  assert.equal(c.mcp.tagteam.type, 'local');
  assert.ok(c.mcp.tagteam.command.includes('mcp'));
  assert.match(read(root, 'AGENTS.md'), /tagteam resume/);
});

test('cline: a rules file in .clinerules', () => {
  const root = makeRepo();
  installCline(root);
  assert.match(read(root, '.clinerules/tagteam.md'), /save_handoff/);
});

test('aider: CONVENTIONS.md block, and .aider.conf.yml only changed when safe', () => {
  const root = makeRepo();
  installAider(root);
  installAider(root);
  assert.equal(read(root, '.aider.conf.yml'), 'read: [CONVENTIONS.md]\n');
  assert.equal(read(root, 'CONVENTIONS.md').match(/tagteam:start/g).length, 1);

  const other = makeRepo();
  fs.writeFileSync(path.join(other, '.aider.conf.yml'), 'read:\n  - docs/STYLE.md\n');
  const out = installAider(other).join('\n');
  assert.equal(read(other, '.aider.conf.yml'), 'read:\n  - docs/STYLE.md\n');
  assert.match(out, /Add CONVENTIONS.md/);
});
