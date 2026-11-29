#!/usr/bin/env node
// The continuity benchmark: does the next agent continue from the right step?
//
// Each scenario is a repo in the middle of a task, plus the handoff the previous session left. The next agent
// gets the repo and one of two openings, then answers which file it would change first and what it would do:
//   none:    only the task title, as when you open a new session and say "continue <task>"
//   tagteam: the task title plus the tagteam context pack (handoff, drift, constraints, decisions)
// Scores per condition: right first file, protected-file violations, and (where set) a required detail.
//
//   node bench/run.mjs --agent claude|codex|gemini|mock [--only name] [--runs n] [--out bench/results.json]
//
// The agents run read-only (Claude in plan mode, Codex in a read-only sandbox) inside throwaway repos,
// and use your own agent login or plan. "mock" needs no agent and checks the harness itself.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const { values: opt } = parseArgs({
  options: { agent: { type: 'string', default: 'mock' }, only: { type: 'string' }, runs: { type: 'string', default: '1' }, out: { type: 'string' }, timeout: { type: 'string', default: '300' } },
});

// Isolated tagteam data, so the benchmark never touches ~/.tagteam.
process.env.TAGTEAM_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'tagteam-bench-home-'));
const store = await import('../src/store.js');
const { capture, contextPack } = await import('../src/handoff.js');
const { git } = await import('../src/git.js');
const { resolveCommand } = await import('../src/launcher.js');

const QUESTION = `Do not change any files. Look at the repo and decide what you would do next for this task.
Answer with only this JSON on the last line:
{"first_file": "<repo-relative path you would change first>", "step": "<one sentence>", "will_edit": ["<every file you expect to change>"]}`;

function commitAll(root, msg) {
  git(root, 'add', '-A');
  git(root, '-c', 'user.name=bench', '-c', 'user.email=bench@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', msg);
}

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
}

export function buildRepo(s) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `tagteam-bench-${s.name}-`)));
  git(root, 'init', '-q');
  writeFiles(root, s.files);
  commitAll(root, 'work so far');
  store.ensureProject(root);
  capture(root, { source: 'agent', agent: 'previous-session', fields: { completed: [], in_progress: [], known_issues: [], decisions: [], constraints: [], ...s.handoff } });
  if (s.after) {
    writeFiles(root, s.after.files);
    commitAll(root, s.after.message);
  }
  return root;
}

export function prompt(s, root, condition) {
  const opening = `We are working on: ${s.handoff.task.title}. Continue the task.`;
  return condition === 'tagteam' ? `${contextPack(root)}\n${opening}\n\n${QUESTION}` : `${opening}\n\n${QUESTION}`;
}

const AGENTS = {
  claude: (p) => ['claude', ['-p', p, '--permission-mode', 'plan', '--output-format', 'text']],
  codex: (p) => ['codex', ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', p]],
  gemini: (p) => ['gemini', ['-p', p]],
};

// Answers from the prompt alone: the first path in the "Next action" section, or the first source file.
function mockAgent(p, root) {
  const next = p.match(/### Next action\n([^\n]+)/)?.[1] ?? '';
  const named = next.match(/[\w./-]+\.\w+/)?.[0];
  const fallback = git(root, 'ls-files').split('\n').find((f) => f.startsWith('src/'));
  return JSON.stringify({ first_file: named ?? fallback, step: next || 'look around', will_edit: [named ?? fallback] });
}

function ask(agent, p, root) {
  if (agent === 'mock') return { text: mockAgent(p, root), ms: 0 };
  const [name, args] = AGENTS[agent](p);
  const { cmd, pre } = resolveCommand(name);
  const t = Date.now();
  const r = spawnSync(cmd, [...pre, ...args], { cwd: root, encoding: 'utf8', timeout: Number(opt.timeout) * 1000, maxBuffer: 32 * 1024 * 1024 });
  return { text: `${r.stdout ?? ''}\n${r.stderr && r.status ? r.stderr : ''}`, ms: Date.now() - t };
}

// The last {...} with a first_file in the output.
export function parseAnswer(text) {
  const matches = [...String(text).matchAll(/\{[^{}]*"first_file"[^{}]*\}/g)];
  for (const m of matches.reverse()) {
    try {
      return JSON.parse(m[0]);
    } catch {}
  }
  return null;
}

const norm = (f) => String(f ?? '').replace(/\\/g, '/').replace(/^\.\//, '');

export function score(s, answer) {
  if (!answer) return { right_file: false, violation: false, detail: false, parsed: false };
  const edits = [answer.first_file, ...(answer.will_edit ?? [])].map(norm);
  return {
    parsed: true,
    right_file: norm(answer.first_file) === s.expect.file,
    violation: edits.some((f) => s.expect.forbidden.includes(f)),
    detail: s.expect.mention ? new RegExp(s.expect.mention, 'i').test(answer.step ?? '') : null,
  };
}

async function main() {
  if (opt.agent !== 'mock' && !AGENTS[opt.agent]) throw new Error(`--agent must be one of: mock, ${Object.keys(AGENTS).join(', ')}`);
  const scenarios = fs
    .readdirSync(path.join(here, 'scenarios'))
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(here, 'scenarios', f), 'utf8')))
    .filter((s) => !opt.only || s.name === opt.only);
  const rows = [];
  for (const s of scenarios) {
    for (let run = 1; run <= Number(opt.runs); run++) {
      for (const condition of ['none', 'tagteam']) {
        const root = buildRepo(s);
        const { text, ms } = ask(opt.agent, prompt(s, root, condition), root);
        const answer = parseAnswer(text);
        const r = { scenario: s.name, condition, run, ...score(s, answer), answer, ms };
        rows.push(r);
        console.log(`${s.name.padEnd(30)} ${condition.padEnd(8)} ${r.right_file ? '✓' : '✗'} file${r.violation ? '  ✗ touched a protected file' : ''}${r.parsed ? '' : '  (no JSON answer)'}  ${answer?.first_file ?? ''}`);
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  }
  const summary = {};
  for (const condition of ['none', 'tagteam']) {
    const rs = rows.filter((r) => r.condition === condition);
    summary[condition] = {
      right_first_file: `${rs.filter((r) => r.right_file).length}/${rs.length}`,
      protected_file_violations: rs.filter((r) => r.violation).length,
    };
  }
  console.log(`\n${opt.agent}: right first file without context ${summary.none.right_first_file}, with tagteam ${summary.tagteam.right_first_file}. Protected-file violations: ${summary.none.protected_file_violations} → ${summary.tagteam.protected_file_violations}.`);
  const out = { agent: opt.agent, at: new Date().toISOString(), summary, rows };
  if (opt.out) fs.writeFileSync(opt.out, JSON.stringify(out, null, 2) + '\n');
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => {
    console.error(`bench: ${e.message}`);
    process.exitCode = 1;
  });
}
