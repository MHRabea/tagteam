// Guard: stop an agent from editing a path a constraint protects, before the edit happens.
// Runs as a Claude Code PreToolUse hook on Edit/Write/MultiEdit/NotebookEdit, and on Bash/PowerShell through
// shellguard.js. Writes it cannot see (scripts) are caught by `tagteam status`, `check` and the GitHub Action.
import fs from 'node:fs';
import path from 'node:path';
import * as store from './store.js';
import { matchesPath } from './handoff.js';

const guardFile = (root) => path.join(store.projectDir(root), 'guard.json');

// Windows and macOS file systems ignore case by default: SRC/Payments/x.js is the same file as src/payments/x.js.
export const CASE_INSENSITIVE = process.platform === 'win32' || process.platform === 'darwin';

export const guardEnabled = (root) => process.env.TAGTEAM_GUARD !== 'off' && store.readJson(guardFile(root), { enabled: true }).enabled !== false;

export function setGuard(root, enabled) {
  store.writeJson(guardFile(root), { enabled, changed_at: new Date().toISOString() });
}

// The real path with symlinks resolved. A file that does not exist yet keeps its name under the real path of
// its nearest existing folder, so a symlinked folder cannot be used to reach a protected path.
export function realPath(p) {
  const rest = [];
  let cur = p;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...rest);
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return p;
      rest.unshift(path.basename(cur));
      cur = parent;
    }
  }
}

const inside = (dir, abs) => {
  const rel = path.relative(dir, abs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// Path of the file a tool call writes, relative to the repo with forward slashes; null when outside the repo.
export function targetPath(root, input = {}) {
  const raw = input.file_path ?? input.notebook_path ?? input.path;
  if (typeof raw !== 'string' || !raw) return null;
  const abs = realPath(path.resolve(input.cwd ?? root, raw));
  const rel = path.relative(realPath(root), abs); // case-insensitive on Windows
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

// Edits to tagteam's own data (the guard switch, rules, handoffs), the repo's shared rules, or the Claude Code
// settings that run this hook would let an agent switch off the rules that bind it, so they are blocked while
// the guard is on.
export function selfTarget(root, input = {}) {
  if (!guardEnabled(root)) return null;
  // With no blocking rule there is nothing to protect, so the user's own settings stay freely editable.
  if (!store.allConstraints(root).some((c) => c.enforce !== 'warn' && c.paths?.length)) return null;
  const raw = input.file_path ?? input.notebook_path ?? input.path;
  if (typeof raw !== 'string' || !raw) return null;
  const abs = realPath(path.resolve(input.cwd ?? root, raw));
  if (inside(realPath(store.home()), abs)) return abs;
  if (inside(realPath(path.join(root, '.tagteam')), abs)) return abs;
  // The Claude Code and Gemini CLI settings that hold the guard hook itself.
  const fold = (s) => (CASE_INSENSITIVE ? s.toLowerCase() : s);
  const hookFiles = [['.claude', 'settings.json'], ['.claude', 'settings.local.json'], ['.gemini', 'settings.json'], ['.agents', 'hooks.json']].map((f) => fold(realPath(path.join(root, ...f))));
  if (hookFiles.includes(fold(abs))) return abs;
  return null;
}

// The rule that blocks this edit, or null. Rules saved with enforce: 'warn' never block.
export function blockingRule(root, file, { caseInsensitive = CASE_INSENSITIVE } = {}) {
  if (!file || !guardEnabled(root)) return null;
  const fold = (s) => (caseInsensitive ? s.toLowerCase() : s);
  for (const c of store.allConstraints(root)) {
    if (c.enforce === 'warn' || !c.paths?.length) continue;
    if (c.paths.some((p) => matchesPath(fold(p), fold(file)))) return c;
  }
  return null;
}

// The literal folder a pattern lives in: "src/payments/**" → "src/payments", "**/*.env" → "".
const literalPrefix = (p) => {
  const parts = p.replace(/\\/g, '/').replace(/^\.\//, '').split('/');
  const fixed = [];
  for (const part of parts) {
    if (/[*?[]/.test(part)) break;
    fixed.push(part);
  }
  return fixed.join('/');
};

// For a path a shell command writes, moves or deletes: the rule it breaks, or null. Beyond blockingRule, a
// folder that contains protected files (rm -rf src) and a glob that can match them (rm src/*) also count.
export function shellBlockingRule(root, abs, { caseInsensitive = CASE_INSENSITIVE } = {}) {
  if (!guardEnabled(root)) return null;
  const real = realPath(abs);
  const rel = path.relative(realPath(root), real);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const file = rel.split(path.sep).join('/');
  const fold = (s) => (caseInsensitive ? s.toLowerCase() : s);
  for (const c of store.allConstraints(root)) {
    if (c.enforce === 'warn' || !c.paths?.length) continue;
    for (const p of c.paths) {
      if (file && matchesPath(fold(p), fold(file))) return c;
      const prefix = fold(literalPrefix(p));
      const f = fold(file);
      if (f === '' || f === '*' || prefix === f || prefix.startsWith(`${f}/`)) return c; // the repo, or a folder holding protected files
      // A glob that matches the protected folder or one of its parents (rm src/*, rm -rf */).
      if (/[*?[]/.test(f) && prefix) {
        const parts = prefix.split('/');
        for (let n = 1; n <= parts.length; n++) if (matchesPath(f.replace(/\/$/, ''), parts.slice(0, n).join('/'))) return c;
      }
    }
  }
  return null;
}

export function shellDenyMessage(file, rule) {
  return [
    `tagteam blocked this shell command: it writes to, moves or deletes ${file}.`,
    `That is protected by the rule "${rule.text}" (paths: ${rule.paths.join(', ')}).`,
    'Do not try to change it another way.',
    ASK,
  ].join(' ');
}

const ASK =
  'If the change is really needed, stop and ask the user: only they can lift a rule, from their own terminal. Tell them the commands: `tagteam constraint list` shows the rules with numbers; `tagteam constraint edit <n> --no-paths` keeps the rule as a reminder but stops it blocking files; `tagteam constraint remove <n>` deletes it.';

export function denyMessage(file, rule) {
  return [
    `tagteam blocked this edit to ${file}.`,
    `It is protected by the rule "${rule.text}" (paths: ${rule.paths.join(', ')}).`,
    'Do not try to change it another way (shell commands, copies, renames, symlinks).',
    ASK,
  ].join(' ');
}

export const selfDenyMessage = (file) =>
  [`tagteam blocked this edit to ${file}: it holds tagteam's own rules and settings, which agents may not change.`, ASK].join(' ');
