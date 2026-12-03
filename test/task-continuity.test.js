import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeRepo, tmp } from './helpers.js';
import { git } from '../src/git.js';
import { installCodex } from '../src/install.js';
import { saveProfile } from '../src/profiles.js';
import * as store from '../src/store.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (args, cwd, input = '') => new Promise((resolve, reject) => {
  const child = execFile(process.execPath, [cli, ...args], { cwd }, (err, stdout, stderr) => {
    if (err) reject(new Error(stderr || err.message));
    else resolve(stdout);
  });
  child.stdin.end(input);
});

test('concurrent saves and interruption checkpoints stay in their named task', async () => {
  const root = makeRepo();
  const cwd = tmp('tagteam-elsewhere-');
  const save = (title, flags = []) => run(['capture', '--repo', root, '--json', ...flags], cwd,
    JSON.stringify({ task: { title }, next_action: `Continue ${title}` }));
  await save('Legacy');
  await Promise.all([save('Alpha', ['--task', 'alpha']), save('Beta', ['--task', 'beta'])]);
  await Promise.all(['alpha', 'beta'].map((task) => run(
    ['capture', '--auto', '--reason', 'session_end', '--task', task], cwd,
    JSON.stringify({ session_id: task, cwd: root }),
  )));
  const alpha = await run(['resume', '--repo', root, '--task', 'alpha'], cwd);
  assert.match(alpha, /Continue Alpha/);
  assert.doesNotMatch(alpha, /Continue Beta|Continue Legacy/);
  assert.equal(store.latestHandoff(root, 'beta').next_action, 'Continue Beta');
  assert.equal(store.latestHandoff(root).next_action, 'Continue Legacy');
  const worktree = path.join(cwd, 'linked');
  git(root, 'worktree', 'add', '--detach', worktree);
  assert.match(await run(['resume', '--repo', worktree, '--task', 'alpha'], cwd), /Project not registered/);
  assert.match(await run(['resume', '--repo', root, '--task', 'alpha'], worktree), /Continue Alpha/);
  assert.match(await run(['resume', '--repo', root, '--task', 'new-task'], cwd), /No saved handoff for task "new-task"/);
  await assert.rejects(run(['resume', '--repo', root, '--task', '../alpha'], cwd), /Use a task ID/);
});

test('attach matches session and checkout, redacts earlier messages, and routes later hooks', async () => {
  const root = makeRepo();
  const otherRoot = makeRepo();
  const transcript = path.join(tmp('tagteam-history-'), 'rollout.jsonl');
  const session = 'codex-session';
  fs.writeFileSync(transcript, [
    { type: 'session_meta', payload: { id: session, cwd: root } },
    { type: 'response_item', payload: {
      type: 'message', role: 'user',
      content: [{ type: 'input_text', text: 'Earlier context OPENAI_API_KEY=sk-proj-FAKE1234567890abcdefghijklmnop' }],
    } },
  ].map((line) => JSON.stringify(line)).join('\n'));

  const args = ['attach', transcript, '--session', session, '--task', 'billing'];
  await assert.rejects(run(args, otherRoot), /does not match/);
  await assert.rejects(run(['attach', transcript, '--session', 'wrong', '--task', 'billing'], root), /does not match/);
  assert.match(await run(args, root), /with 1 recent user messages/);
  assert.match(store.latestHandoff(root, 'billing').recent_user_messages[0], /Earlier context/);
  assert.doesNotMatch(store.latestHandoff(root, 'billing').recent_user_messages[0], /FAKE1234567890/);

  const hooks = ['capture', '--auto', '--agent', 'codex', '--reason', 'checkpoint'];
  const input = JSON.stringify({ cwd: root, session_id: session, transcript_path: transcript });
  await run(hooks, root, input);
  const saved = store.latestHandoff(root, 'billing');
  assert.equal(saved.agent, 'codex');
  assert.equal(saved.transcript_path, transcript);
  assert.equal(store.latestHandoff(root), null);
  await run(hooks, root, input);
  assert.equal(store.latestHandoff(root, 'billing').id, saved.id);
  assert.match(await run(['resume', '--hook', '--agent', 'codex'], root, input), /Earlier context/);
});

test('Codex setup preserves existing hooks and installs checkpoint hooks once', () => {
  const root = makeRepo();
  const location = path.join(root, '.codex', 'hooks.json');
  fs.mkdirSync(path.dirname(location));
  fs.writeFileSync(location, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'my-hook' }] }] } }));
  installCodex(root);
  installCodex(root);
  const { hooks } = JSON.parse(fs.readFileSync(location, 'utf8'));
  assert.deepEqual(hooks.Stop.flatMap((group) => group.hooks.map((hook) => hook.command)), [
    'my-hook', 'tagteam capture --auto --agent codex --reason checkpoint',
  ]);
  assert.match(hooks.SessionStart[0].matcher, /compact/);
  assert.equal(hooks.PreCompact.length, 1);
  assert.equal(hooks.SessionEnd.length, 1);
});

test('save, sessions and restore work from another checkout and restore an exact snapshot', async () => {
  const root = makeRepo();
  const other = makeRepo();
  const save = (next_action) => run(['capture', '--json', '--repo', root], other,
    JSON.stringify({ task: { title: 'CLI recovery' }, next_action }));
  await save('First next action');
  const result = await run(['save', '--repo', root], other);
  const id = /Saved handoff ([\w-]+)/.exec(result)[1];
  await save('Second next action');
  await run(['save'], other);

  const list = await run(['sessions', '--details', '--repo', root], other);
  assert.ok(list.includes(root));
  assert.ok(list.includes(id));
  assert.ok(!list.includes(other));
  const all = await run(['sessions', '--all'], other);
  assert.ok(all.includes(root));
  assert.ok(all.includes(other));
  const restored = await run(['restore', id, '--repo', root, '--task', 'different-task'], other);
  assert.match(restored, /First next action/);
  assert.doesNotMatch(restored, /Second next action|Task ID: different-task/);
  assert.match(await run(['resume', '--repo', root], other), /Second next action/);
  await assert.rejects(run(['restore', id], other), /Run tagteam sessions --all/);
});

test('short commands launch from the selected historical checkpoint in an independent task', async () => {
  const root = makeRepo();
  saveProfile('local-check', { agent: 'custom', command: 'node --version' });
  const payload = (step) => JSON.stringify({ task: { title: 'Recovery test' }, next_action: step });
  await run(['capture', '--json', '--task', 'original'], root, payload('Continue the first checkpoint'));
  const first = store.latestHandoff(root, 'original');
  assert.match(first.saved_local_at, /[+-]\d{2}:\d{2}$/);
  assert.equal(Date.parse(first.saved_local_at), Date.parse(first.created_at));
  await run(['capture', '--json', '--task', 'original'], root, payload('Continue the newer checkpoint'));
  const listed = await run(['session', 'list'], root);
  assert.match(listed, /\[2\].*original.*Continue the first checkpoint/);
  assert.ok(listed.includes(first.saved_local_at));
  assert.doesNotMatch(listed, new RegExp(first.id));
  assert.match(await run(['session', 'show', first.id], root), /Continue the first checkpoint/);
  assert.match(await run(['session', 'select', 'original'], root), /Continue the newer checkpoint/);
  assert.match(await run(['restore', '2'], root), /Continue the first checkpoint/);
  const output = await run(['session', 'select', '2', 'local-check', '--task', 'replay'], root);
  assert.match(output, /Continuing checkpoint .* in task "replay"/);
  assert.equal(store.latestHandoff(root, 'replay').next_action, 'Continue the first checkpoint');
  assert.equal(store.latestHandoff(root, 'original').next_action, 'Continue the newer checkpoint');
  const continued = await run(['session', 'select', 'original', 'local-check'], root);
  assert.match(continued, /in task "original"/);
  await assert.rejects(run(['checkpoint', 'resume', first.id, 'local-check', '--task', 'replay'], root), /already exists/);
});

test('session lists default to four and restore and launch select the newest task', async () => {
  const root = makeRepo();
  store.ensureProject(root);
  saveProfile('latest-check', { agent: 'custom', command: 'node --version' });
  for (let i = 1; i <= 16; i++) {
    const createdAt = new Date(Date.UTC(2025, 0, 1, 0, 0, i)).toISOString();
    store.saveHandoff(root, {
      id: createdAt.replace(/[:.]/g, '-'), created_at: createdAt, source: 'agent', reason: 'manual',
      task_id: i === 16 ? 'newest-task' : undefined, task: { title: `Checkpoint number ${i}` },
      next_action: `Restore next action ${i}`,
    });
  }
  for (const [flags, expected] of [[[], 4], [['--limit', '10'], 10], [['--limit', '15'], 15], [['--all'], 16]]) {
    const listing = (await run(['session', 'list', '--details', ...flags], root)).trim().split('\n')
      .filter((row) => row.includes(` | ${root} | `));
    assert.equal(listing.length, expected);
    assert.match(listing[0], /Checkpoint number 16/);
  }
  assert.match(await run(['restore'], root), /Restore next action 16/);
  assert.match(await run(['restore', 'latest', '--task', 'newest-task'], root), /Restore next action 16/);
  const result = await run(['run', 'latest-check', '--latest'], root);
  assert.match(result, /Continuing latest checkpoint 2025-01-01T00-00-16-000Z/);
  assert.equal(store.latestHandoff(root, 'newest-task').next_action, 'Restore next action 16');
  assert.equal(store.latestHandoff(root).next_action, 'Restore next action 15');
  await assert.rejects(run(['session', 'list', '--limit', '0'], root), /positive integer/);
});

test('a prompt is saved before any reply and an incomplete transcript cannot erase it', async () => {
  const root = makeRepo();
  const transcript = path.join(tmp('tagteam-live-'), 'session.jsonl');
  const sessionInput = { cwd: root, session_id: 'active-test', transcript_path: transcript };
  const hook = (reason, extra) => run(['capture', '--auto', '--reason', reason, '--task', 'active'], root,
    JSON.stringify({ ...sessionInput, ...extra }));
  await hook('prompt', { prompt: 'Investigate the retry test' });
  assert.deepEqual(store.latestHandoff(root, 'active').recent_user_messages, ['Investigate the retry test']);
  await hook('prompt', { prompt: 'Check the timeout too' });
  assert.deepEqual(store.latestHandoff(root, 'active').recent_user_messages, ['Investigate the retry test', 'Check the timeout too']);
  fs.writeFileSync(transcript, [
    { type: 'user', message: { role: 'user', content: 'Earlier task detail' } },
    { type: 'assistant', message: { role: 'assistant', content: 'Found the stale retry state' } },
  ].map((entry) => JSON.stringify(entry)).join('\n'));
  await hook('checkpoint');
  const saved = store.latestHandoff(root, 'active');
  assert.equal(saved.recent_user_messages.at(-1), 'Check the timeout too');
  assert.ok(saved.recent_user_messages.includes('Investigate the retry test'));
  assert.equal(saved.recent_assistant_message, 'Found the stale retry state');
  assert.match(await run(['session', 'select', saved.id], root), /Recent assistant excerpt \(unverified\)/);
});
