// The Claude Code plugin (.claude-plugin/): manifests in step with the package, hooks that run, and hooks that
// step aside when the repo already runs tagteam's own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeRepo } from './helpers.js';
import * as store from '../src/store.js';
import { capture, HandoffInput } from '../src/handoff.js';
import { installClaude } from '../src/install.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
const CLI = path.join(ROOT, 'src', 'cli.js');

test('plugin.json carries the package version; the marketplace lists the repo root as the plugin', () => {
  assert.equal(read('.claude-plugin/plugin.json').version, read('package.json').version);
  const m = read('.claude-plugin/marketplace.json');
  assert.equal(m.name, 'tagteam');
  assert.deepEqual(m.plugins.map((p) => [p.name, p.source]), [['tagteam', './']]);
});

test('every plugin hook and the MCP server run src/cli.js with a known command', () => {
  const { hooks } = read('hooks/hooks.json');
  const runs = Object.values(hooks).flat().flatMap((g) => g.hooks);
  assert.deepEqual(Object.keys(hooks).sort(), ['PreCompact', 'PreToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit']);
  assert.equal(runs.length, 6);
  for (const h of runs) {
    assert.equal(h.command, 'node');
    assert.equal(h.args[0], '${CLAUDE_PLUGIN_ROOT}/src/cli.js');
    assert.ok(['resume', 'capture', 'guard'].includes(h.args[1]));
    assert.ok(h.args.includes('--plugin'));
  }
  const mcp = read('.claude-plugin/plugin.json').mcpServers.tagteam;
  assert.deepEqual(mcp.args, ['${CLAUDE_PLUGIN_ROOT}/src/cli.js', 'mcp']);
  for (const p of read('.claude-plugin/plugin.json').commands) assert.ok(fs.existsSync(path.join(ROOT, p)), p);
  assert.ok(fs.existsSync(path.join(ROOT, 'templates/skill/SKILL.md')));
});

function hook(root, args, env = {}) {
  const e = { ...process.env, ...env };
  if (!('TAGTEAM_ROOT' in env)) delete e.TAGTEAM_ROOT;
  return spawnSync(process.execPath, [CLI, ...args], { input: JSON.stringify({ cwd: root }), encoding: 'utf8', env: e });
}

function repoWithHandoff() {
  const root = makeRepo();
  store.ensureProject(root);
  capture(root, {
    source: 'agent',
    agent: 'codex',
    fields: HandoffInput.parse({ task: { title: 'Plugin task', acceptance: [] }, completed: [], in_progress: [], next_action: 'Do x in a.txt', known_issues: [], decisions: [], constraints: [] }),
  });
  return root;
}

test('plugin hooks inject the context in a repo without its own tagteam hooks', () => {
  const root = repoWithHandoff();
  assert.match(hook(root, ['resume', '--hook', '--plugin']).stdout, /Plugin task/);
});

test('plugin hooks step aside after tagteam install claude, and inside tagteam run', () => {
  const root = repoWithHandoff();
  installClaude(root);
  assert.equal(hook(root, ['resume', '--hook', '--plugin']).stdout, '', 'the repo hook already injects it');
  assert.match(hook(root, ['resume', '--hook']).stdout, /Plugin task/, 'the repo hook itself still works');

  const other = repoWithHandoff();
  assert.equal(hook(other, ['resume', '--hook', '--plugin'], { TAGTEAM_ROOT: other }).stdout, '');
});

test('the plugin guard blocks a protected edit, unless the repo hook already covers it', () => {
  const root = repoWithHandoff();
  store.addConstraint(root, { text: 'Do not change payments', paths: ['src/payments/**'] });
  const edit = (args) =>
    spawnSync(process.execPath, [CLI, 'guard', '--hook', ...args], {
      input: JSON.stringify({ cwd: root, tool_name: 'Edit', tool_input: { file_path: path.join(root, 'src/payments/a.js') } }),
      encoding: 'utf8',
      env: { ...process.env, TAGTEAM_ROOT: '' },
    });
  assert.equal(edit(['--plugin']).status, 2);
  installClaude(root);
  assert.equal(edit(['--plugin']).status, 0);
  assert.equal(edit([]).status, 2);
});

test('the MCP server starts outside a git repo (the plugin runs it in every folder) and says why it cannot act', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-nogit-'));
  const msgs = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_context', arguments: {} } },
  ];
  const r = spawnSync(process.execPath, [CLI, 'mcp'], { cwd: dir, input: msgs.map((m) => JSON.stringify(m)).join('\n') + '\n', encoding: 'utf8', timeout: 20_000, env: { ...process.env, TAGTEAM_ROOT: '' } });
  const replies = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(replies.find((m) => m.id === 1).result.serverInfo.name, 'tagteam');
  assert.match(replies.find((m) => m.id === 2).result.content[0].text, /is not inside one/);
});
