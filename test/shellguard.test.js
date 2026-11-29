// 0.4.0: the guard also reads shell commands (Bash / PowerShell tool) for writes to protected paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeRepo } from './helpers.js';
import * as store from '../src/store.js';
import { shellWriteTargets, tokenize } from '../src/shellguard.js';
import { shellBlockingRule, setGuard } from '../src/guard.js';
import { HOOKS } from '../src/install.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const cli = (root, args, input) => spawnSync(process.execPath, [CLI, ...args], { cwd: root, input, encoding: 'utf8', env: { ...process.env, TAGTEAM_GUARD: '' } });
const bash = (root, command, tool_name = 'Bash') => cli(root, ['guard', '--hook'], JSON.stringify({ cwd: root, tool_name, tool_input: { command } }));
const targets = (command) => shellWriteTargets(command, '/r').map((t) => t.path);

function guardedRepo() {
  const root = makeRepo();
  store.ensureProject(root);
  store.addConstraint(root, { text: 'Do not change the payment gateway', paths: ['src/payments/**'] });
  store.addConstraint(root, { text: 'Careful with config', paths: ['config/**'], enforce: 'warn' });
  return root;
}

test('tokenize: quotes, escapes, operators and redirections', () => {
  assert.deepEqual(tokenize('echo "a b" \'c d\' e\\ f'), ['echo', 'a b', 'c d', 'e f']);
  assert.deepEqual(tokenize('a && b || c; d | e'), ['a', '&&', 'b', '||', 'c', ';', 'd', '|', 'e']);
  assert.deepEqual(tokenize('x 2>err >>out &>all'), ['x', '2>', 'err', '>>', 'out', '&>', 'all']);
  assert.deepEqual(tokenize('Remove-Item src\\payments'), ['Remove-Item', 'src\\payments'], 'a backslash before a normal character is literal');
});

test('shellWriteTargets: the common ways a shell writes, moves or deletes files', () => {
  assert.deepEqual(targets('echo hi > src/a.js'), ['src/a.js']);
  assert.deepEqual(targets('echo hi >> src/a.js'), ['src/a.js']);
  assert.deepEqual(targets('sed -i "s/a/b/" src/a.js'), ['src/a.js']);
  assert.deepEqual(targets("sed -i '' -e s/a/b/ x.js y.js"), ['x.js', 'y.js']);
  assert.deepEqual(targets('perl -pi -e s/a/b/ f.js'), ['f.js']);
  assert.deepEqual(targets('rm -rf src'), ['src']);
  assert.deepEqual(targets('mv src/a.js lib/'), ['src/a.js', 'lib/', 'lib/a.js']);
  assert.deepEqual(targets('cp foo.js src/payments/'), ['src/payments/', 'src/payments/foo.js']);
  assert.deepEqual(targets('npm test 2>&1 | tee log.txt'), ['log.txt']);
  assert.deepEqual(targets('FOO=1 sudo tee -a src/x.js < in.txt'), ['src/x.js']);
  assert.deepEqual(targets('dd if=/dev/zero of=src/a.js'), ['src/a.js']);
  assert.deepEqual(targets('git checkout -- src/a.js'), ['src/a.js']);
  assert.deepEqual(targets('git restore src/a.js'), ['src/a.js']);
  assert.deepEqual(targets('Set-Content -Path src/a.js -Value x'), ['src/a.js']);
  assert.deepEqual(targets('Remove-Item src\\payments -Recurse'), ['src\\payments']);
  assert.deepEqual(targets('"x" | Out-File src/a.js'), ['src/a.js']);
});

test('shellWriteTargets: reads and harmless commands are not writes', () => {
  assert.deepEqual(targets('cat src/payments/a.js > /tmp/out'), ['/tmp/out']);
  assert.deepEqual(targets('ls 2>/dev/null; echo x >&2'), []);
  assert.deepEqual(targets('grep -r foo src < /dev/null'), []);
  assert.deepEqual(targets('git checkout main && git log --oneline | head'), []);
  assert.deepEqual(targets('sed -n 1,5p src/a.js'), []);
});

test('shellWriteTargets: heredoc bodies are data, and cd is followed', () => {
  assert.deepEqual(targets("cat <<'EOF' > src/a.js\nrm -rf everything\nEOF"), ['src/a.js']);
  assert.deepEqual(targets('cat > notes.md <<EOF\nhello > there\nEOF\necho done'), ['notes.md']);
  const [t] = shellWriteTargets('cd src && rm payments/a.js', '/r');
  assert.equal(path.resolve(t.cwd, t.path), path.resolve('/r/src/payments/a.js'));
});

test('shellBlockingRule: the file, a folder holding it, or a glob reaching it; never warn-only rules', () => {
  const root = guardedRepo();
  const at = (p) => shellBlockingRule(root, path.join(root, p));
  assert.equal(at('src/payments/gateway.js').text, 'Do not change the payment gateway');
  assert.equal(at('src/payments').text, 'Do not change the payment gateway');
  assert.equal(at('src').text, 'Do not change the payment gateway', 'rm -rf src deletes the protected folder');
  assert.equal(shellBlockingRule(root, root).text, 'Do not change the payment gateway', 'the whole repo');
  assert.equal(at('src/*').text, 'Do not change the payment gateway');
  assert.equal(at('src/payments/*.js').text, 'Do not change the payment gateway');
  assert.equal(at('src/foo*'), null, 'a glob that cannot reach it');
  assert.equal(at('src/app.js'), null);
  assert.equal(at('config/prod.json'), null, 'warn-only');
  assert.equal(shellBlockingRule(root, path.join(root, '..', 'elsewhere')), null);
  setGuard(root, false);
  assert.equal(at('src/payments/gateway.js'), null, 'guard off');
});

test('guard hook on Bash and PowerShell: blocks writes to protected paths, allows the rest', () => {
  const root = guardedRepo();
  const blocked = bash(root, 'sed -i "s/a/b/" src/payments/gateway.js');
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /blocked this shell command/);
  assert.match(blocked.stderr, /Do not change the payment gateway/);
  assert.doesNotMatch(blocked.stderr, /guard off/);
  assert.equal(bash(root, 'echo x > src/payments/gateway.js').status, 2);
  assert.equal(bash(root, 'rm -rf src').status, 2);
  assert.equal(bash(root, 'cd src && rm -rf payments').status, 2);
  assert.equal(bash(root, 'Remove-Item src/payments -Recurse', 'PowerShell').status, 2);
  assert.equal(bash(root, 'npm test 2>&1 | tee test.log').status, 0);
  assert.equal(bash(root, 'cat src/payments/gateway.js').status, 0);
  assert.equal(bash(root, 'echo x > config/prod.json').status, 0, 'warn-only');
  assert.equal(bash(root, '').status, 0);
});

test("guard hook on Bash: tagteam's own rules and switch cannot be rewritten from the shell", () => {
  const root = guardedRepo();
  const guardJson = path.join(store.projectDir(root), 'guard.json');
  const r = bash(root, `echo '{"enabled":false}' > "${guardJson}"`);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /tagteam's own rules and settings/);
  assert.equal(bash(root, 'rm .tagteam/constraints.json').status, 2);
  assert.equal(bash(root, 'rm .claude/settings.local.json').status, 2);
});

test('the guard hook covers the Bash and PowerShell tools', () => {
  const [, matcher] = HOOKS.find(([e, , c]) => e === 'PreToolUse' && c === 'tagteam guard --hook');
  for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell']) assert.ok(matcher.split('|').includes(tool), tool);
  assert.ok(fs.existsSync(CLI));
});
