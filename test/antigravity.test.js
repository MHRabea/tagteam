// Antigravity: camelCase hook input, JSON decisions and injectSteps (payloads as in antigravity.google/docs/hooks).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeRepo } from './helpers.js';
import * as store from '../src/store.js';
import { capture } from '../src/handoff.js';
import { installAntigravity, INSTALLERS } from '../src/install.js';
import { normaliseHook } from '../src/hooks.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (root, args, input) => spawnSync(process.execPath, [CLI, ...args], { cwd: root, input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, TAGTEAM_GUARD: '' } });
const common = (root) => ({ conversationId: 'c1', workspacePaths: [root], transcriptPath: '/nowhere/transcript.jsonl', modelName: 'm', lastUserInput: 'go' });
const tool = (root, name, args) => run(root, ['guard', '--hook', '--agent', 'antigravity'], { ...common(root), stepIdx: 3, toolCall: { name, args } });

function guarded() {
  const root = makeRepo();
  store.ensureProject(root);
  store.addConstraint(root, { text: 'Do not change payments', paths: ['src/payments/**'] });
  return root;
}

test('install: hooks.json entry, MCP config and AGENTS.md, keeping the user\'s own hooks', () => {
  assert.ok(INSTALLERS.antigravity);
  const root = makeRepo();
  fs.mkdirSync(path.join(root, '.agents'));
  fs.writeFileSync(path.join(root, '.agents', 'hooks.json'), JSON.stringify({ 'my-linter': { PostToolUse: [{ matcher: 'run_command', hooks: [{ command: 'lint.sh' }] }] } }));
  installAntigravity(root);
  installAntigravity(root);
  const h = JSON.parse(fs.readFileSync(path.join(root, '.agents', 'hooks.json'), 'utf8'));
  assert.deepEqual(Object.keys(h), ['my-linter', 'tagteam']);
  assert.match(h.tagteam.PreToolUse[0].matcher, /write_to_file/);
  assert.match(h.tagteam.PreToolUse[0].matcher, /run_command/);
  assert.ok(JSON.parse(fs.readFileSync(path.join(root, '.agents', 'mcp_config.json'), 'utf8')).mcpServers.tagteam);
  assert.equal(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8').match(/tagteam:start/g).length, 1);
});

test('normaliseHook maps Antigravity tools onto the guard\'s fields', () => {
  const n = normaliseHook({ workspacePaths: ['/w'], toolCall: { name: 'run_command', args: { CommandLine: 'rm -rf src', Cwd: '/w/sub' } } });
  assert.deepEqual([n.tool_name, n.tool_input.command, n.tool_input.dir_path, n.cwd], ['Bash', 'rm -rf src', '/w/sub', '/w']);
  const f = normaliseHook({ workspacePaths: ['/w'], toolCall: { name: 'replace_file_content', args: { TargetFile: '/w/a.js' } } });
  assert.deepEqual([f.tool_name, f.tool_input.file_path, f.cwd], ['replace_file_content', '/w/a.js', '/w']);
  const claude = { tool_name: 'Edit', cwd: '/x' };
  assert.equal(normaliseHook(claude), claude, 'other agents pass through');
});

test('guard: a JSON deny on stdout (exit 0) for protected writes; nothing for allowed ones', () => {
  const root = guarded();
  const target = path.join(root, 'src', 'payments', 'gateway.js');
  for (const [name, args] of [
    ['write_to_file', { TargetFile: target, CodeContent: 'x', Overwrite: true }],
    ['replace_file_content', { TargetFile: target, TargetContent: 'a', ReplacementContent: 'b' }],
    ['multi_replace_file_content', { TargetFile: target, ReplacementChunks: [] }],
    ['run_command', { CommandLine: 'rm -rf payments', Cwd: path.join(root, 'src') }],
    ['write_to_file', { TargetFile: path.join(root, '.agents', 'hooks.json'), CodeContent: '{}' }],
  ]) {
    const r = tool(root, name, args);
    assert.equal(r.status, 0, name);
    assert.ok(r.stdout, `${name}: no output, stderr: ${r.stderr}`);
    const out = JSON.parse(r.stdout);
    assert.equal(out.decision, 'deny', name);
    assert.match(out.reason, /tagteam blocked/, name);
  }
  const ok = tool(root, 'write_to_file', { TargetFile: path.join(root, 'src', 'app.js'), CodeContent: 'x' });
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout, '');
  assert.equal(tool(root, 'run_command', { CommandLine: 'npm test', Cwd: root }).stdout, '');
  assert.equal(tool(root, 'view_file', { AbsolutePath: target }).stdout, '', 'reads are never blocked');
});

test('SessionStart: context as injectSteps systemMessage', () => {
  const root = guarded();
  const r = run(root, ['resume', '--hook', '--agent', 'antigravity'], common(root));
  const out = JSON.parse(r.stdout);
  assert.match(out.injectSteps[0].systemMessage.systemMessage, /Do not change payments/);
});

test('Stop: saves the git state once, not again on every unchanged turn', () => {
  const root = guarded();
  capture(root, { source: 'agent', agent: 'codex', fields: { task: { title: 'Refunds', acceptance: [] }, completed: [], in_progress: [], next_action: 'Write src/refund.js', known_issues: [], pending_checks: [], decisions: [], constraints: [] } });
  const stop = () => run(root, ['capture', '--auto', '--agent', 'antigravity', '--reason', 'session_end'], common(root));
  assert.equal(stop().status, 0);
  assert.equal(stop().status, 0);
  assert.equal(stop().status, 0);
  assert.equal(store.listHandoffs(root).length, 2, 'the agent handoff + one auto save');
  assert.equal(store.latestHandoff(root).next_action, 'Write src/refund.js', 'task fields carried forward');
  assert.equal(store.latestHandoff(root).session_id, 'c1');
  fs.writeFileSync(path.join(root, 'new.js'), 'x');
  stop();
  assert.equal(store.listHandoffs(root).length, 3, 'a change in the repo is saved');
});
