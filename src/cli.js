#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as store from './store.js';
import { gitRoot, remoteUrl } from './git.js';
import { redact } from './redact.js';
import { capture, contextPack, handoffReceipt, handoffTime, statusReport, renderHandoff, HandoffInput, checkRange, prReport, statusJson } from './handoff.js';
import { attachedMessages, readTranscript, recentUserMessages } from './transcript.js';
import { INSTALLERS, repoHasTagteamHooks } from './install.js';
import { setup } from './setup.js';
import { normaliseHook, sessionContext, denyTool } from './hooks.js';
import { PRESETS, readConfig, buildProfile, saveProfile, removeProfile, setChain, promptHidden, needsKey } from './profiles.js';

const HELP = `tagteam — git-verified session handoffs for AI coding agents

Usage:
  Use --repo <folder> to select a checkout and --task <id> to select a named handoff.
  tt session list [--limit N] [--all] [--details]
                                        List the last four checkpoints or search all checkouts
  tt session show <handoff-id>         Read a saved handoff
  tt session select <number|task|id> [profile]
                                        Preview a checkpoint or continue it with a profile
  tt checkpoint save                   Save local progress
  tt checkpoint resume <id> [profile]  Preview a checkpoint or launch a profile from it in a new task
  tagteam save [--session <id> --transcript <path> --task <id>]
                                        Save a local checkpoint without calling an agent
  tagteam sessions [--all]              List saved checkpoints in this checkout or all registered checkouts
  tagteam restore [handoff-id]          Print the selected or newest checkpoint with current drift warnings
  tagteam attach <transcript> --session <id> --task <id>
                                        Save recent messages from an explicitly selected local session
  tagteam                               Start the first profile of your chain here (same as tagteam run)
  tagteam run [profile] [--latest] [--new-terminal] [--no-summary] [--auto-switch] [--add-dir <folder>]
                                        Start an agent with the saved context; on exit save a handoff and offer the next
                                        profile. --auto-switch: if it stopped on a usage limit, start the next one without asking
  tagteam profile add <name> [--key] [--preset p] [--agent claude|codex|custom] [--base-url u] [--model m] [--command c]
  tagteam profile list | rm <name>      Presets: ${Object.keys(PRESETS).join(', ')}
  tagteam chain a,b,c                   Profile order used when switching

  tagteam setup [--agent a,b] [--dry-run]
                                        Register this repo and wire tagteam into every agent found on this machine
                                        (or the ones named). Safe to re-run
  tagteam init                         Register the current git repo
  tagteam install <agent>               Wire tagteam into an agent for this repo:
                                        claude, codex, cursor, gemini, antigravity, opencode, cline, aider
  tagteam capture [--json] [--agent n]  Save a handoff (--json: read handoff fields from stdin)
  tagteam resume                        Print the context pack (task, constraints, drift)
  tagteam status [--json]               Drift, guardrail and completeness report (exit 2 on drift or guardrail hits)
  tagteam check [--base <ref>]          CI/pre-push: files changed since <ref> (default origin/HEAD) vs constraints (exit 2 on hits)
  tagteam share [on|off]                Team mode: write the latest handoff to .tagteam/handoff.json (commit it).
                                        on: automatically share unnamed agent handoffs
  tagteam report [--base <ref>]         Markdown summary for a PR: shared handoff, changes since it, constraint hits
  tagteam log                           List handoffs
  tagteam show [id]                     Show a handoff (default: latest)
  tagteam constraint "<text>" [--paths "a/**,b"] [--shared] [--warn-only]
                                        --shared: save in .tagteam/constraints.json (commit it). --warn-only: never block edits
  tagteam constraint list [--json]      Numbered rules: shared and local, and which files each one blocks
  tagteam constraint edit <n> [--text "..."] [--paths "a/**"] [--no-paths] [--warn-only | --block]
  tagteam constraint remove <n>         Delete rule n (numbers from constraint list)
  tagteam decision "<text>" [--why "..."]
  tagteam guard [on|off]                Block agent edits to protected paths (Claude Code hook; default on)
  tagteam verify [--yes] [--timeout s]  Re-run the handoff's test command and compare with what it claims (exit 2 on a false pass)
  tagteam mcp                           Start the MCP server (stdio)
  tagteam doctor                        Check node, git, agents, keys and the repo (exit 1 on problems)
  tagteam --version                     Print the installed version

Hook mode (used by installed hooks; reads hook JSON on stdin, never fails the agent):
  tagteam resume --hook
  tagteam capture --auto --reason checkpoint|precompact|session_end`;

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      version: { type: 'boolean', short: 'v' },
      auto: { type: 'boolean' },
      hook: { type: 'boolean' },
      json: { type: 'boolean' },
      reason: { type: 'string' },
      agent: { type: 'string' },
      paths: { type: 'string' },
      why: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      key: { type: 'boolean' },
      'key-stdin': { type: 'boolean' },
      preset: { type: 'string' },
      'base-url': { type: 'string' },
      model: { type: 'string' },
      command: { type: 'string' },
      'summary-model': { type: 'string' },
      'no-summary': { type: 'boolean' },
      'auto-switch': { type: 'boolean' },
      'add-dir': { type: 'string', multiple: true },
      shared: { type: 'boolean' },
      'warn-only': { type: 'boolean' },
      'no-paths': { type: 'boolean' },
      block: { type: 'boolean' },
      text: { type: 'string' },
      yes: { type: 'boolean', short: 'y' },
      timeout: { type: 'string' },
      base: { type: 'string' },
      'dry-run': { type: 'boolean' },
      plugin: { type: 'boolean' },
      repo: { type: 'string' },
      task: { type: 'string' },
      session: { type: 'string' },
      transcript: { type: 'string' },
      all: { type: 'boolean' },
      limit: { type: 'string' },
      details: { type: 'boolean' },
      latest: { type: 'boolean' },
      'new-terminal': { type: 'boolean' },
    },
  });
} catch (e) {
  // A bad flag gets one readable line, not a Node stack trace. Hooks must never break the agent session.
  const hook = process.argv.includes('--hook') || process.argv.includes('--auto');
  console.error(`tagteam: ${e.message.split('. ')[0]}.\nRun "tagteam --help" for usage.`);
  process.exit(hook ? 0 : 1);
}
const { values: opt, positionals } = parsed;
const inheritedTask = process.env.TAGTEAM_TASK;
const [command, subcommand, ...rest] = positionals;
const aliases = {
  session: { list: 'sessions', show: 'show', select: 'restore' },
  checkpoint: { list: 'sessions', show: 'show', save: 'save', resume: 'restore' },
  list: { handoffs: 'sessions' },
  show: { session: 'show' },
  select: { session: 'restore' },
  view: { handoffs: 'sessions' },
};
const alias = Object.hasOwn(aliases, command) && Object.hasOwn(aliases[command], subcommand)
  ? aliases[command][subcommand]
  : undefined;
const cmd = alias ?? (command === 'session' && !subcommand ? 'sessions' : command === 'resume' && opt['new-terminal'] ? 'run' : command);
const args = alias ? rest : positionals.slice(1);
const hookMode = Boolean(opt.auto || opt.hook);

async function readStdin() {
  if (process.stdin.isTTY) return '';
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

function parseJson(text, what) {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`Invalid ${what} JSON on stdin: ${e.message}`);
  }
}

function requireRoot(cwd = opt.repo ?? process.cwd()) {
  const root = gitRoot(cwd);
  if (!root) throw new Error(`Not inside a git repository: ${cwd}`);
  return root;
}

// --plugin: the hook comes from the Claude Code plugin. It does nothing when tagteam's own hooks already run here
// (from `tagteam install claude` in the repo, or a session started by `tagteam run`, which sets TAGTEAM_ROOT).
const pluginDefers = (root) => Boolean(opt.plugin && (process.env.TAGTEAM_ROOT || repoHasTagteamHooks(root)));

// One line on what a rule does, for constraint list/edit.
function describeRule(c) {
  const where = c.shared ? 'shared (repo)' : 'local';
  if (!c.paths?.length) return `${where} · reminder only, blocks nothing`;
  return `${where} · ${c.enforce === 'warn' ? 'warns on' : 'BLOCKS agent edits to'}: ${c.paths.join(', ')}`;
}

const register = (root) => store.ensureProject(root, redact(remoteUrl(root)));

function sessionLimit() {
  if (opt.limit === undefined) return opt.all ? Infinity : 4;
  const limit = Number(opt.limit);
  if (!/^\d+$/.test(opt.limit) || !Number.isSafeInteger(limit) || limit < 1) throw new Error('--limit must be a positive integer.');
  return limit;
}

function selectHandoff(root, selection, taskId = process.env.TAGTEAM_TASK) {
  if (!selection || selection === 'latest') return store.listSessionHandoffs(root, taskId, 1)[0];
  if (/^\d+$/.test(selection)) {
    const position = Number(selection);
    if (!Number.isSafeInteger(position) || position < 1) throw new Error('Choose a positive number from tagteam session list.');
    return store.listSessionHandoffs(root, taskId, position)[position - 1];
  }
  return store.readHandoff(root, selection) ?? store.listSessionHandoffs(root, taskId ?? selection)
    .find((handoff) => handoff.task_id === selection);
}

async function runInNewTerminal(root, args) {
  if (process.platform !== 'win32') throw new Error('--new-terminal supports Windows PowerShell. Open a second terminal to run tagteam on this platform.');
  const quote = (s) => "'" + s.replaceAll("'", "''") + "'";
  const script = `Set-Location -LiteralPath ${quote(root)}; & ${[process.execPath, fileURLToPath(import.meta.url), ...args].map(quote).join(' ')}`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const start = `$ErrorActionPreference = 'Stop'; Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoLogo','-NoExit','-EncodedCommand','${encoded}' -WorkingDirectory ${quote(root)} -WindowStyle Normal`;
  await new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(start, 'utf16le').toString('base64')],
      { cwd: root, windowsHide: true }, (error) => error ? reject(error) : resolve());
  });
}

async function main() {
  if (opt.task !== undefined) process.env.TAGTEAM_TASK = store.validateTaskId(opt.task);
  if (opt.version || cmd === 'version') return console.log(VERSION);
  if (opt.help || cmd === 'help') return console.log(HELP);
  if (!cmd && !Object.keys(readConfig().profiles).length) {
    return console.log(`${HELP}\n\nFirst run? Add a profile: tagteam profile add claude`);
  }

  switch (cmd ?? 'run') {
    case 'run': {
      const root = requireRoot();
      register(root);
      if (opt.latest || command === 'resume') {
        const [handoff] = store.listSessionHandoffs(root, process.env.TAGTEAM_TASK, 1);
        if (!handoff) throw new Error('No saved checkpoint in the selected scope. Run tagteam session list to see saved work.');
        if (handoff.task_id) process.env.TAGTEAM_TASK = handoff.task_id;
        console.log(`Continuing latest checkpoint ${handoff.id}.`);
      }
      if (opt['new-terminal']) {
        const forwarded = ['run', ...args, '--repo', root];
        if (opt['no-summary']) forwarded.push('--no-summary');
        if (opt['auto-switch']) forwarded.push('--auto-switch');
        for (const dir of opt['add-dir'] ?? []) forwarded.push('--add-dir', dir);
        await runInNewTerminal(root, forwarded);
        return console.log('Opened a new PowerShell window for tagteam.');
      }
      const { run } = await import('./launcher.js');
      return run(root, { profile: args[0], summary: !opt['no-summary'], autoSwitch: Boolean(opt['auto-switch'] || readConfig().autoSwitch), addDirs: opt['add-dir'] });
    }

    case 'profile': {
      const [sub, name] = args;
      if (sub === 'list') {
        const cfg = readConfig();
        if (!Object.keys(cfg.profiles).length) return console.log('No profiles. Try: tagteam profile add claude');
        for (const [n, p] of Object.entries(cfg.profiles)) {
          const where = p.provider?.base_url || p.env?.ANTHROPIC_BASE_URL || p.command || (p.agent === 'none' ? `${p.api?.baseUrl} (summarizer only)` : 'native login');
          const key = needsKey(p) ? (p.key ? 'key stored' : 'NO KEY') : 'no key needed';
          console.log(`${n.padEnd(14)} ${p.agent.padEnd(7)} ${(p.model ?? '-').padEnd(18)} ${where}  [${key}]`);
        }
        return console.log(`Chain: ${cfg.chain.join(' → ')}`);
      }
      if (sub === 'rm') {
        removeProfile(name);
        return console.log(`Removed ${name}.`);
      }
      if (sub !== 'add' || !name) throw new Error('Usage: tagteam profile add <name> | list | rm <name>');
      const p = buildProfile(name, {
        preset: opt.preset,
        agent: opt.agent,
        model: opt.model,
        baseUrl: opt['base-url'],
        command: opt.command,
        summaryModel: opt['summary-model'],
      });
      const keyed = needsKey(p);
      const had = Boolean(readConfig().profiles[name]?.key);
      let key = null;
      if (keyed && (opt.key || opt['key-stdin'] || !had)) {
        key = opt['key-stdin'] ? (await readStdin()).trim() : await promptHidden(`API key for ${name} (hidden): `);
        if (!key) throw new Error('Empty key.');
      }
      saveProfile(name, p, key);
      return console.log(`Saved "${name}" (${p.agent}, ${keyed ? 'key encrypted' : 'no key needed'}). Chain: ${readConfig().chain.join(' → ')}`);
    }

    case 'chain': {
      if (!args[0]) return console.log(readConfig().chain.join(' → ') || '(empty)');
      setChain(args[0].split(',').map((s) => s.trim()).filter(Boolean));
      return console.log(`Chain: ${readConfig().chain.join(' → ')}`);
    }

    case 'init': {
      const root = requireRoot();
      register(root);
      return console.log(`Registered ${root}\nData: ${store.projectDir(root)}`);
    }

    case 'setup': {
      const root = requireRoot();
      if (!opt['dry-run']) register(root);
      const agents = opt.agent ? opt.agent.split(/[,\s]+/).filter(Boolean) : null;
      const { lines, installed } = setup(root, { agents, dryRun: opt['dry-run'] });
      console.log([`Repo: ${root}`, ...lines].join('\n'));
      if (installed.length) console.log('\nRestart your agents in this repo. Check everything with: tagteam doctor');
      return;
    }

    case 'install': {
      const root = requireRoot();
      register(root);
      const target = args[0];
      const fn = INSTALLERS[target];
      if (!fn) throw new Error(`Usage: tagteam install ${Object.keys(INSTALLERS).join('|')}`);
      return console.log(fn(root).join('\n'));
    }

    case 'save':
    case 'attach': {
      const transcript = cmd === 'attach' ? args[0] : opt.transcript;
      const importing = cmd === 'attach' || transcript !== undefined || opt.session !== undefined;
      const taskId = process.env.TAGTEAM_TASK;
      if (importing && (!transcript || !opt.session || !taskId)) {
        throw new Error('To import a session, use tagteam save --transcript <path> --session <id> --task <id>.');
      }
      const root = requireRoot();
      const previous = store.latestHandoff(root, taskId);
      const messages = importing ? attachedMessages(transcript, opt.session, root) : previous?.recent_user_messages;
      register(root);
      const h = capture(root, { reason: cmd, taskId, session_id: opt.session ?? previous?.session_id, recent_user_messages: messages });
      if (importing) store.bindSession(root, opt.session, taskId);
      const detail = importing ? ` with ${messages.length} recent user messages` : ' from local Git state and existing handoff context';
      return console.log(`Saved handoff ${h.id}${taskId ? ` for "${taskId}"` : ''}${detail}.`);
    }

    case 'capture': {
      let hook = {};
      let fields;
      if (opt.auto) hook = normaliseHook(parseJson((await readStdin()) || '{}', 'hook'));
      if (opt.json) fields = HandoffInput.parse(parseJson(await readStdin(), 'handoff'));
      const root = opt.auto ? gitRoot(hook.cwd || process.cwd()) : requireRoot();
      if (!root) return; // hook fired outside a git repo: nothing to save
      if (pluginDefers(root)) return;
      register(root);
      const history = hook.transcript_path && (!opt.agent || opt.agent === 'codex') ? readTranscript(hook.transcript_path) : [];
      const messages = recentUserMessages(hook.transcript_path, 5, 500, history);
      const assistant = history.findLast((message) => message.role === 'assistant')?.text.slice(0, 1200);
      const submittedPrompt = opt.reason === 'prompt' && typeof hook.prompt === 'string' ? hook.prompt.trim().slice(0, 500) : undefined;
      const h = capture(root, {
        source: fields ? 'agent' : 'auto',
        reason: opt.reason || 'manual',
        agent: opt.agent || (opt.auto ? 'claude-code' : undefined),
        session_id: hook.session_id,
        fields,
        taskId: process.env.TAGTEAM_TASK ?? store.sessionTask(root, hook.session_id),
        recent_user_messages: messages.length ? messages.slice(-5) : undefined,
        recent_assistant_message: assistant,
        submittedPrompt,
        transcript_path: hook.transcript_path,
      });
      if (!opt.auto) console.log(`Saved handoff ${h.id}`);
      return;
    }

    case 'resume': {
      const hook = opt.hook ? normaliseHook(parseJson((await readStdin()) || '{}', 'hook')) : {};
      const root = opt.hook ? gitRoot(hook.cwd || process.cwd()) : requireRoot();
      if (root && pluginDefers(root)) return;
      if (!root || !store.isRegistered(root)) {
        if (!opt.hook) console.log('Project not registered. Run `tagteam init`.');
        return;
      }
      const pack = contextPack(root, { taskId: process.env.TAGTEAM_TASK ?? store.sessionTask(root, hook.session_id) });
      // Gemini CLI and Antigravity read hook output as JSON only; plain text would be ignored.
      const wrapped = opt.hook && pack ? sessionContext(opt.agent, pack) : null;
      if (wrapped) return process.stdout.write(JSON.stringify(wrapped));
      if (pack) process.stdout.write(pack);
      else if (!opt.hook) console.log('No saved context yet.');
      return;
    }

    case 'status': {
      const root = requireRoot();
      if (opt.json) return console.log(JSON.stringify(statusJson(root)));
      const { text, ok } = statusReport(root);
      console.log(text);
      if (!ok) process.exitCode = 2;
      return;
    }

    case 'check': {
      const root = requireRoot();
      const base = opt.base || 'origin/HEAD';
      const { files, constraints, violations } = checkRange(root, base);
      const guarded = constraints.filter((c) => c.paths?.length).length;
      console.log(`tagteam check: ${files.length} changed file(s) since ${base}, ${guarded} path rule(s).`);
      if (!guarded) console.log('No path constraints found. Add shared ones with: tagteam constraint "<rule>" --paths "src/x/**" --shared');
      for (const v of violations) {
        console.log(`✗ "${v.constraint}"\n    touched: ${v.files.join(', ')}`);
        // GitHub Actions turns these into annotations on the PR's changed files.
        if (process.env.GITHUB_ACTIONS) for (const f of v.files) console.log(`::error file=${f},title=tagteam constraint::${v.constraint.replace(/[\r\n]+/g, ' ')}`);
      }
      if (violations.length) process.exitCode = 2;
      else console.log('✓ No protected path was touched.');
      return;
    }

    case 'guard': {
      const g = await import('./guard.js');
      if (opt.hook) {
        // PreToolUse hook: exit 2 with the reason on stderr (Antigravity: a JSON deny) blocks the tool call and tells the agent why.
        const hook = normaliseHook(parseJson((await readStdin()) || '{}', 'hook'));
        const deny = (reason) => denyTool(opt.agent, reason);
        const root = gitRoot(hook.cwd || process.cwd());
        if (!root || pluginDefers(root)) return;
        if (['Bash', 'PowerShell', 'run_shell_command'].includes(hook.tool_name)) {
          const { shellWriteTargets } = await import('./shellguard.js');
          const os = await import('node:os');
          const path = await import('node:path');
          const shellCwd = hook.tool_input?.dir_path ? path.resolve(hook.cwd || root, hook.tool_input.dir_path) : hook.cwd || root;
          for (const t of shellWriteTargets(hook.tool_input?.command, shellCwd)) {
            const p = t.path.replace(/^~(?=[\\/]|$)/, os.homedir());
            const abs = path.resolve(t.cwd, p);
            const self = g.selfTarget(root, { file_path: abs });
            const rule = self ? null : g.shellBlockingRule(root, abs);
            if (!self && !rule) continue;
            return deny(self ? g.selfDenyMessage(self) : g.shellDenyMessage(t.path, rule));
          }
          return;
        }
        const self = g.selfTarget(root, { cwd: hook.cwd, ...hook.tool_input });
        if (self) return deny(g.selfDenyMessage(self));
        const file = g.targetPath(root, { cwd: hook.cwd, ...hook.tool_input });
        const rule = g.blockingRule(root, file);
        if (rule) deny(g.denyMessage(file, rule));
        return;
      }
      const root = requireRoot();
      if (args[0] === 'off' && !(process.stdin.isTTY && process.stdout.isTTY)) {
        // Agents run commands without a terminal. Refusing here keeps an agent from switching off its own guard.
        throw new Error('"tagteam guard off" only works in your own terminal, so an agent cannot switch off its own guard. In CI, set TAGTEAM_GUARD=off.');
      }
      if (args[0] === 'on' || args[0] === 'off') {
        register(root);
        g.setGuard(root, args[0] === 'on');
      } else if (args[0]) throw new Error('Usage: tagteam guard [on|off]');
      const rules = store.allConstraints(root).filter((c) => c.paths?.length);
      const blocking = rules.filter((c) => c.enforce !== 'warn');
      console.log(`Guard: ${g.guardEnabled(root) ? 'on' : 'off'}${process.env.TAGTEAM_GUARD === 'off' ? ' (TAGTEAM_GUARD=off)' : ''}. ${blocking.length} blocking path rule(s), ${rules.length - blocking.length} warn-only.`);
      for (const c of rules) console.log(`  ${c.enforce === 'warn' ? 'warn ' : 'block'}  ${c.paths.join(', ')}  — ${c.text}${c.shared ? ' (shared)' : ''}`);
      return;
    }

    case 'verify': {
      const root = requireRoot();
      const { runTests, recordVerification } = await import('./verify.js');
      const h = store.latestHandoff(root);
      const command = h?.tests?.command;
      if (!command) throw new Error('The latest handoff names no test command to re-run.');
      console.log(`Handoff ${h.id} claims tests: ${h.tests.result}\nCommand from the handoff: ${command}`);
      if (!opt.yes) {
        if (!process.stdin.isTTY) throw new Error('Pass --yes to run it without a prompt (only for a command you trust).');
        const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout });
        const a = (await rl.question('Run this command in the repo? [y/N] ')).trim();
        rl.close();
        if (!/^y(es)?$/i.test(a)) return console.log('Not run.');
      }
      const secs = Number(opt.timeout ?? 600);
      if (!(secs > 0)) throw new Error('--timeout must be a number of seconds');
      const v = recordVerification(root, h, command, runTests(root, command, { timeoutMs: secs * 1000 }));
      const mark = v.ok === null ? '?' : v.ok ? '✓' : '✗';
      console.log(`\n${mark} tagteam verify: ${v.verdict}${v.note ? ` (${v.note})` : ''}. The next agent will see this result.`);
      // 2: the claim is false. 1: nothing could be checked (not a test failure).
      if (v.ok === false) process.exitCode = 2;
      else if (v.ok === null) process.exitCode = 1;
      return;
    }

    case 'share': {
      const root = requireRoot();
      register(root);
      if (args[0] === 'on' || args[0] === 'off') {
        store.writeSettings(root, { share: args[0] === 'on' });
        if (args[0] === 'off') return console.log('Team mode off. Handoffs stay on this machine.');
      } else if (args[0]) throw new Error('Usage: tagteam share [on|off]');
      const h = store.localHandoff(root);
      if (!h) return console.log(`Team mode ${store.readSettings(root).share ? 'on' : 'off'}. No handoff to share yet.`);
      store.writeSharedHandoff(root, h);
      return console.log(`Shared handoff ${h.id} in ${store.sharedHandoffFile(root)}. Commit it so teammates continue from it.${store.readSettings(root).share ? '\nTeam mode on: later agent handoffs are shared too.' : ''}`);
    }

    case 'report': {
      const root = requireRoot();
      return process.stdout.write(prReport(root, opt.base || 'origin/HEAD'));
    }

    case 'sessions': {
      const roots = opt.all ? store.registeredRoots() : [requireRoot()];
      const taskId = process.env.TAGTEAM_TASK;
      const limit = sessionLimit();
      const sessions = roots.flatMap((root) => store.listSessionHandoffs(root, taskId, limit).map((handoff) => ({ root, handoff })))
        .sort((a, b) => b.handoff.id.localeCompare(a.handoff.id, 'en', { numeric: true })).slice(0, limit);
      if (!sessions.length) {
        const scope = taskId ? ` for task "${taskId}"` : '';
        console.log(`No saved sessions${scope}. Run tagteam save to create a checkpoint.`);
      }
      const positions = new Map();
      for (const { root, handoff: h } of sessions) {
        const position = (positions.get(root) ?? 0) + 1;
        positions.set(root, position);
        const detail = h.next_action?.replace(/\s+/g, ' ').trim();
        const short = detail?.length > 100 ? `${detail.slice(0, 97)}…` : detail;
        const title = (h.task?.title ?? 'Local checkpoint').replace(/\s+/g, ' ').trim();
        const label = h.task_id ? `${h.task_id} — ${title}` : title;
        const receipt = opt.details ? handoffReceipt(root, h) : `${handoffTime(h)} | ${label}${opt.all ? ` | ${root}` : ''}`;
        console.log(`[${position}] ${receipt}${short ? ` | Next: ${short}` : ''}${opt.details && h.session_id ? ` | session ${h.session_id}` : ''}`);
      }
      return;
    }

    case 'restore': {
      const root = requireRoot();
      const launching = args[1] && (command === 'checkpoint' || command === 'session' || command === 'select');
      const handoff = selectHandoff(root, args[0], launching && opt.task ? inheritedTask ?? null : process.env.TAGTEAM_TASK);
      if (!handoff) throw new Error('Handoff not found in this checkout. Run tagteam sessions --all to find its checkout.');
      if (launching) {
        const sameTask = command !== 'checkpoint' && args[0] === handoff.task_id && (!opt.task || opt.task === handoff.task_id);
        const taskId = store.validateTaskId(sameTask ? handoff.task_id : opt.task ?? `checkpoint-${handoff.id.toLowerCase()}`);
        const { run } = await import('./launcher.js');
        const cfg = readConfig();
        if (!Object.hasOwn(cfg.profiles, args[1]) || cfg.profiles[args[1]].agent === 'none') {
          throw new Error(`No runnable profile named "${args[1]}". See: tagteam profile list`);
        }
        if (!sameTask) store.withLock(root, () => {
          if (store.latestHandoff(root, taskId)) throw new Error(`Task "${taskId}" already exists. Use tagteam run with that task or choose a new --task name.`);
          const createdAt = new Date().toISOString();
          const { session_id, transcript_path, ...fields } = handoff;
          store.saveHandoff(root, {
            ...fields, id: createdAt.replace(/[:.]/g, '-'), created_at: createdAt, task_id: taskId,
            source: 'auto', reason: 'restore', carried_from: handoff.carried_from ?? handoff.id,
            fields_at: handoff.fields_at ?? handoff.created_at, fields_git: handoff.fields_git ?? handoff.git,
          });
        });
        process.env.TAGTEAM_TASK = taskId;
        console.log(`Continuing checkpoint ${handoff.id} in task "${taskId}".`);
        return run(root, { profile: args[1], summary: !opt['no-summary'], autoSwitch: Boolean(opt['auto-switch'] || cfg.autoSwitch), addDirs: opt['add-dir'] });
      }
      return process.stdout.write(contextPack(root, { handoff, maxChars: Infinity }));
    }

    case 'log': {
      const root = requireRoot();
      const ids = store.listHandoffs(root).slice(0, 20);
      if (!ids.length) return console.log('No handoffs yet.');
      for (const id of ids) {
        const h = store.readHandoff(root, id);
        console.log(`${id}  ${h.source.padEnd(5)}  ${h.reason.padEnd(11)}  ${h.task_id ? `[${h.task_id}] ` : ''}${h.task?.title ?? '-'}`);
      }
      return;
    }

    case 'show': {
      const root = requireRoot();
      const h = selectHandoff(root, args[0]);
      if (!h) throw new Error('Handoff not found.');
      return console.log(`${handoffReceipt(root, h)}\n\n${renderHandoff(h)}`);
    }

    case 'constraint':
    case 'constraints': {
      const root = requireRoot();
      const sub = args[0];
      const parsePaths = () => opt.paths?.split(',').map((p) => p.trim()).filter(Boolean);
      const ruleNumber = () => {
        const n = Number(args[1]);
        if (!Number.isInteger(n) || n < 1) throw new Error(`Usage: tagteam constraint ${sub} <number>. See the numbers with: tagteam constraint list`);
        return n;
      };

      if (sub === 'list' || (cmd === 'constraints' && !sub)) {
        const rules = store.listRules(root);
        if (!rules.length) return console.log('No rules saved. Add one with: tagteam constraint "<rule>" [--paths "src/x/**"]');
        if (opt.json) return console.log(JSON.stringify(rules.map(({ at, ...c }) => c), null, 2));
        for (const c of rules) console.log(`${String(c.n).padStart(3)}. ${c.text}\n     ${describeRule(c)}`);
        return console.log('\nChange one: tagteam constraint edit <n> [--text "..."] [--paths "a/**"] [--no-paths] [--warn-only | --block]\nRemove one: tagteam constraint remove <n>');
      }

      if (sub === 'remove' || sub === 'rm') {
        const { before, shared } = store.updateRule(root, ruleNumber(), () => null);
        return console.log(`Removed: "${before.text}"${shared ? `\nIt was a shared rule: commit ${store.sharedConstraintsFile(root)}.` : ''}`);
      }

      if (sub === 'edit') {
        const n = ruleNumber();
        const paths = parsePaths();
        if (opt.paths !== undefined && opt['no-paths']) throw new Error('Use --paths or --no-paths, not both.');
        if (opt['warn-only'] && opt.block) throw new Error('Use --warn-only or --block, not both.');
        if (opt.text === undefined && opt.paths === undefined && !opt['no-paths'] && !opt['warn-only'] && !opt.block) {
          throw new Error('Nothing to change. Pass --text, --paths, --no-paths, --warn-only or --block.');
        }
        const { after, shared } = store.updateRule(root, n, (c) => {
          const next = { ...c };
          if (opt.text !== undefined) {
            if (!opt.text.trim()) throw new Error('--text cannot be empty. To delete the rule use: tagteam constraint remove ' + n);
            next.text = redact(opt.text);
          }
          if (opt['no-paths']) delete next.paths;
          else if (opt.paths !== undefined) {
            if (paths.length) next.paths = paths;
            else delete next.paths;
          }
          if (opt['warn-only']) next.enforce = 'warn';
          if (opt.block) delete next.enforce;
          return next;
        });
        return console.log(`Rule ${n} is now: "${after.text}"\n     ${describeRule(after)}${shared ? `\nShared rule: commit ${store.sharedConstraintsFile(root)}.` : ''}`);
      }

      if (!sub) throw new Error('Usage: tagteam constraint "<text>" [--paths "a/**,b"] | list | edit <n> | remove <n>');
      register(root);
      const paths = parsePaths();
      const c = { text: redact(sub), ...(paths?.length ? { paths } : {}), ...(opt['warn-only'] ? { enforce: 'warn' } : {}) };
      if (opt.shared) store.addSharedConstraint(root, c);
      else store.addConstraint(root, c);
      console.log(opt.shared ? `Shared constraint saved to ${store.sharedConstraintsFile(root)}. Commit it so teammates and CI (tagteam check) get it.` : 'Constraint saved.');
      if (c.paths && c.enforce !== 'warn') {
        console.log(`Agents are now blocked from editing ${c.paths.join(', ')}. If the rule is about what goes into those files rather than keeping agents out of them, drop the paths: tagteam constraint list, then tagteam constraint edit <n> --no-paths`);
      }
      return;
    }

    case 'decision': {
      const root = requireRoot();
      if (!args[0]) throw new Error('Usage: tagteam decision "<text>" [--why "..."]');
      register(root);
      store.addDecision(root, { date: new Date().toISOString().slice(0, 10), decision: redact(args[0]), ...(opt.why ? { why: redact(opt.why) } : {}) });
      return console.log('Decision saved.');
    }

    case 'doctor': {
      const { diagnose, printDoctor } = await import('./doctor.js');
      process.exitCode = printDoctor(diagnose());
      return;
    }

    case 'mcp': {
      const { startMcp } = await import('./mcp.js');
      return startMcp(opt.repo ?? (process.env.TAGTEAM_ROOT || process.cwd()));
    }

    default:
      throw new Error(`Unknown command: ${cmd}\n\n${HELP}`);
  }
}

main().catch((e) => {
  console.error(`tagteam: ${e.message}`);
  // Hooks must never break the agent session.
  process.exitCode = hookMode ? 0 : 1;
});
