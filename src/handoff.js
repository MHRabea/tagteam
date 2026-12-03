// Handoff model: capture, drift + guardrail checks, and the context pack rendered for agents.
import { z } from 'zod';
import * as store from './store.js';
import { gitState, isAncestor, commitsSince, filesChangedSince, filesChangedInRange, tryGit } from './git.js';
import { redactDeep } from './redact.js';
import { readVerification } from './verify.js';

const strList = z.array(z.string()).default([]);

// Raw zod shape: reused as the MCP save_handoff input schema.
export const handoffFields = {
  task: z
    .object({ title: z.string(), goal: z.string().optional(), acceptance: strList })
    .describe('The task being worked on'),
  completed: strList.describe('Concrete steps finished in this session'),
  in_progress: strList.describe('Work started but not finished'),
  next_action: z.string().describe('The single next concrete step, specific enough to start without re-reading the session'),
  known_issues: strList.describe('Failing tests, errors, open questions'),
  evidence: z.array(z.object({
    check: z.string(),
    status: z.enum(['verified', 'failed', 'unverified']),
    checked_at: z.string().optional(),
    reference: z.string().optional(),
    notes: z.string().optional(),
  })).optional().describe('Observed results with dates and references. Mark inconclusive checks unverified.'),
  tests: z
    .object({
      command: z.string().optional().describe('The exact test command, runnable from the repo root (e.g. "npm test"); avoid shell-specific setup such as $env: or export'),
      result: z.enum(['pass', 'fail', 'not_run']),
      notes: z.string().optional(),
    })
    .optional(),
  pending_checks: z
    .array(z.object({ check: z.string(), why: z.string().optional() }))
    .default([])
    .describe('Checks that still need to run before this work can be trusted (e.g. "refund path against the payment sandbox"), each with why it has not run. List them even when other tests pass'),
  decisions: z
    .array(z.object({ decision: z.string(), why: z.string().optional() }))
    .default([])
    .describe('New architecture or design decisions made this session'),
  constraints: z
    .array(z.object({ text: z.string(), paths: z.array(z.string()).optional() }))
    .default([])
    .describe('New user rules that must not be broken; paths are globs the rule protects'),
};
export const HandoffInput = z.object(handoffFields);

const AGENT_KEYS = ['task', 'completed', 'in_progress', 'next_action', 'known_issues', 'tests', 'pending_checks', 'evidence'];

export const newId = (d = new Date()) => d.toISOString().replace(/[:.]/g, '-');

// Auto handoffs carry the last agent-written fields forward and remember the git
// state those fields were written against (fields_git), so drift is measured from there.
// source: 'agent' (agent wrote it), 'summary' (tagteam summarizer wrote it), 'auto' (mechanical: git + messages only).
export function buildHandoff({ source, reason, agent, session_id, fields, git, recent_user_messages, recent_assistant_message, transcript_path, prev }) {
  const now = new Date();
  const h = {
    id: newId(now),
    created_at: now.toISOString(),
    source,
    reason,
    agent: agent || 'unknown',
    session_id: session_id || null,
  };
  if (source !== 'auto') {
    for (const k of AGENT_KEYS) if (fields?.[k] !== undefined) h[k] = fields[k];
  } else if (prev) {
    for (const k of AGENT_KEYS) if (prev[k] !== undefined) h[k] = prev[k];
    if (prev.source !== 'auto') {
      h.carried_from = prev.id;
      h.fields_at = prev.created_at;
      h.fields_git = prev.git;
    } else if (prev.carried_from) {
      h.carried_from = prev.carried_from;
      h.fields_at = prev.fields_at;
      h.fields_git = prev.fields_git;
    }
  }
  h.git = git;
  if (recent_user_messages?.length) h.recent_user_messages = recent_user_messages;
  if (recent_assistant_message) h.recent_assistant_message = recent_assistant_message;
  if (transcript_path) h.transcript_path = transcript_path;
  return h;
}

export function capture(root, { source = 'auto', reason = 'manual', agent, session_id, fields, recent_user_messages, recent_assistant_message, submittedPrompt, transcript_path, taskId = process.env.TAGTEAM_TASK } = {}) {
  const git = gitState(root); // outside the lock: git can take a while on big repos
  return store.withLock(root, () => {
    const prev = store.latestHandoff(root, taskId);
    if (source === 'auto' && session_id && prev?.session_id === session_id) {
      if (prev.reason === 'prompt' && recent_user_messages?.length && prev.recent_user_messages?.length) {
        const observed = redactDeep(recent_user_messages);
        const pending = prev.recent_user_messages.filter((prompt) => !observed.some((message) => message.startsWith(prompt)));
        recent_user_messages = [...recent_user_messages, ...pending].slice(-5);
      }
      recent_user_messages ??= prev.recent_user_messages;
      recent_assistant_message ??= prev.recent_assistant_message;
      transcript_path ??= prev.transcript_path;
    }
    if (submittedPrompt && !redactDeep(recent_user_messages?.at(-1) ?? '').startsWith(redactDeep(submittedPrompt))) {
      recent_user_messages = [...(recent_user_messages ?? []), submittedPrompt].slice(-5);
    }
    // Hooks that fire every turn (Antigravity's Stop) would otherwise save an identical auto handoff each time.
    const same = (a, b) => a && b && a.head === b.head && a.diff_hash === b.diff_hash && a.branch === b.branch;
    const sameMessages = JSON.stringify(prev?.recent_user_messages ?? []) === JSON.stringify(redactDeep(recent_user_messages ?? []));
    const sameSession = !session_id || prev?.session_id === session_id;
    const sameAssistant = (prev?.recent_assistant_message ?? '') === redactDeep(recent_assistant_message ?? '');
    if (reason !== 'save' && source === 'auto' && prev?.source === 'auto' && !prev.shared && sameMessages && sameAssistant && sameSession && same(prev.git, git) &&
      (!transcript_path || prev.transcript_path === transcript_path)) return prev;
    const clean = redactDeep(buildHandoff({ source, reason, agent, session_id, fields, git, recent_user_messages, recent_assistant_message, transcript_path, prev }));
    if (taskId !== undefined) {
      clean.task_id = taskId;
      if (clean.evidence === undefined && prev?.evidence) clean.evidence = prev.evidence;
    }
    const saved = store.saveHandoff(root, clean);
    const date = clean.created_at.slice(0, 10);
    for (const d of fields?.decisions ?? []) store.addDecision(root, redactDeep({ date, ...d }));
    for (const c of fields?.constraints ?? []) store.addConstraint(root, redactDeep(c));
    return saved;
  });
}

const short = (sha) => (sha ? sha.slice(0, 7) : 'none');
const list = (items, max = 8) => items.slice(0, max).join(', ') + (items.length > max ? ` (+${items.length - max} more)` : '');

// Compare the git state a handoff was written against with the live repo.
export function computeDrift(root, h, now, at = Date.now()) {
  const base = h.fields_git || h.git;
  if (!base) return [];
  const w = [];
  if (base.branch !== now.branch) w.push(`Branch changed: handoff was on "${base.branch}", now on "${now.branch}".`);
  if (base.head && now.head && base.head !== now.head) {
    if (!isAncestor(root, base.head)) {
      w.push(`HEAD is ${short(now.head)} and the handoff commit ${short(base.head)} is not in its history (rebase, reset or branch switch).`);
    } else {
      const n = commitsSince(root, base.head);
      const files = filesChangedSince(root, base.head) ?? [];
      w.push(`${n} new commit(s) since the handoff, touching ${files.length} file(s)${files.length ? `: ${list(files)}` : ''}.`);
    }
  } else if (!base.head && now.head) {
    w.push('Commits were made since the handoff (repo had no commits then).');
  }
  const was = new Set(base.dirty_files);
  const is = new Set(now.dirty_files);
  const added = now.dirty_files.filter((f) => !was.has(f));
  const gone = base.dirty_files.filter((f) => !is.has(f));
  // diff_hash is relative to HEAD, so it only proves a change while HEAD is unchanged.
  if (added.length || gone.length || (base.head === now.head && base.diff_hash !== now.diff_hash)) {
    let msg = 'Uncommitted changes differ from the handoff.';
    if (added.length) msg += ` Newly modified: ${list(added)}.`;
    if (gone.length) msg += ` No longer modified: ${list(gone)}.`;
    w.push(msg);
  }
  const days = Math.floor((at - Date.parse(h.fields_at || h.created_at)) / 86_400_000);
  if (days >= 1) w.push(`Handoff summary is ${days} day(s) old.`);
  return w;
}

export function globToRegExp(glob) {
  const g = glob.replace(/\\/g, '/');
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      i++;
      if (g[i + 1] === '/') {
        i++;
        re += '(?:.*/)?';
      } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

// A path without glob characters protects itself and everything under it.
export function matchesPath(pattern, file) {
  const p = pattern.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '');
  const f = file.replace(/\\/g, '/');
  if (!/[*?]/.test(p)) return f === p || f.startsWith(`${p}/`);
  return globToRegExp(p).test(f);
}

export function checkGuardrails(constraints, files) {
  return constraints
    .filter((c) => c.paths?.length)
    .map((c) => ({ constraint: c.text, files: files.filter((f) => c.paths.some((p) => matchesPath(p, f))) }))
    .filter((v) => v.files.length);
}

// What a handoff is missing for the next agent to start without exploring. Advisory only: never fails status.
const VAGUE = /^(continue|keep going|carry on|finish( up)?( the task| it)?|next steps?|tbd|todo|wip|same as before|see above)\b/i;
export function handoffGaps(h) {
  if (!h) return [];
  if (h.source === 'auto' && !h.carried_from) {
    return ['Only git state and recent messages were saved (no agent or summarizer wrote this handoff). Ask the agent to run /handoff.'];
  }
  const gaps = [];
  if (!h.task?.title?.trim()) gaps.push('No task title.');
  const next = h.next_action?.trim() ?? '';
  if (!next) gaps.push('No next action: the next agent will have to work out where to start.');
  else if (next.length < 25 || VAGUE.test(next)) gaps.push(`Next action is vague ("${next.slice(0, 60)}"): name the file, function or command to start with.`);
  if (!h.tests) gaps.push('No test status: the next agent cannot tell whether the code currently passes.');
  else if (h.tests.result === 'fail' && !h.known_issues?.length && !h.tests.notes) gaps.push('Tests fail but no failure is described in known_issues or tests.notes.');
  if (!h.completed?.length && !h.in_progress?.length) gaps.push('Nothing listed as completed or in progress.');
  if (h.tests?.result === 'pass' && h.pending_checks?.length) gaps.push(`Tests are marked pass, but ${h.pending_checks.length} check(s) have not run: "pass" does not cover them.`);
  return gaps;
}

// Files touched since the handoff: committed since its HEAD plus current uncommitted changes.
export function touchedFiles(root, h, now) {
  const base = h?.fields_git || h?.git;
  const committed = base?.head && base.head !== now.head ? filesChangedSince(root, base.head) ?? [] : [];
  return [...new Set([...committed, ...now.dirty_files])];
}

const bullets = (items) => items.map((x) => `- ${x}`).join('\n');
const checkLine = (c) => `${c.check}${c.why ? ` (not run: ${c.why})` : ''}`;

// compact: for a context pack that must fit a hook's output limit. Long lists keep their last items (the most
// recent work), and the auto-captured user messages are left out.
export function renderHandoff(h, { pendingShown = false, compact = false } = {}) {
  const items = (xs) => {
    if (!compact || xs.length <= COMPACT_ITEMS) return bullets(xs);
    return `- (${xs.length - COMPACT_ITEMS} earlier, see \`tagteam show\`)\n${bullets(xs.slice(-COMPACT_ITEMS))}`;
  };
  const out = [];
  if (h.task) {
    out.push(`## Current task: ${h.task.title}`);
    if (h.task.goal) out.push(`Goal: ${h.task.goal}`);
    if (h.task.acceptance?.length) out.push(`Acceptance:\n${bullets(h.task.acceptance)}`);
  }
  if (h.completed?.length) out.push(`### Completed\n${items(h.completed)}`);
  if (h.in_progress?.length) out.push(`### In progress\n${items(h.in_progress)}`);
  if (h.next_action) out.push(`### Next action\n${h.next_action}`);
  if (h.known_issues?.length) out.push(`### Known issues\n${items(h.known_issues)}`);
  if (h.evidence?.length) {
    const results = h.evidence.map((e) =>
      [e.status, e.check, e.checked_at, e.reference, e.notes].filter(Boolean).join(' | '));
    out.push(`### Evidence\n${items(results)}`);
  }
  if (h.tests) {
    const t = h.tests;
    out.push(`### Tests\n${t.result}${t.command ? ` — \`${t.command}\`` : ''}${t.notes ? `\n${t.notes}` : ''}`);
  }
  // The context pack shows these at the top instead.
  if (h.pending_checks?.length && !pendingShown) out.push(`### ⚠ Not checked yet\n${bullets(h.pending_checks.map(checkLine))}`);
  const g = h.git;
  if (g) {
    const dirty = g.dirty_files.length ? `, uncommitted: ${list(g.dirty_files)}` : ', clean tree';
    out.push(`### Git at save\n${g.branch ?? 'no branch'} @ ${short(g.head)}${dirty}${g.diff_stat ? ` (${g.diff_stat})` : ''}`);
  }
  if (h.recent_user_messages?.length && !compact) {
    out.push(`### Last user messages (auto capture)\n${bullets(h.recent_user_messages.map((m) => m.replace(/\s+/g, ' ')))}`);
  }
  if (h.recent_assistant_message && !compact) out.push(`### Recent assistant excerpt (unverified)\n${h.recent_assistant_message}`);
  const by = (h.carried_from ? `task fields from ${h.carried_from}` : `${h.source}, ${h.agent}`) + (h.shared ? '; shared in .tagteam/handoff.json' : '');
  out.push(`_Handoff ${h.id} (${h.reason}; ${by})_`);
  return out.join('\n\n');
}

// Claude Code passes at most 10,000 characters of a hook's output to the model; past that it shows only a ~2 KB
// preview, so the handoff would silently arrive cut. Hook output stays under this, with room to spare.
export const HOOK_MAX_CHARS = 9000;
const COMPACT_ITEMS = 10;
const MIN_SECTION_CHARS = 200;

// Cut text to at most n characters, at a line break when there is one.
function cutLines(text, n) {
  if (text.length <= n) return text;
  const cut = text.slice(0, Math.max(0, n - 2));
  const nl = cut.lastIndexOf('\n');
  return `${nl > n / 2 ? cut.slice(0, nl) : cut}\n…`;
}

// Sections in display order, each with a priority (0 always kept; higher numbers are cut first) and a name for
// the note that says what was cut. Cuts from the lowest priority up, and from the end of the pack backwards, so
// warnings, rules and the next step are the last to go.
function fitSections(sections, max) {
  const size = () => sections.reduce((n, s) => n + s.text.length + 2, 0);
  if (size() <= max) return { sections, cut: [] };
  const NOTE = 300;
  const cut = [];
  const prios = [...new Set(sections.map((s) => s.prio))].filter((p) => p > 0).sort((a, b) => b - a);
  for (const p of prios) {
    for (let i = sections.length - 1; i >= 0; i--) {
      const over = size() + NOTE - max;
      if (over <= 0) break;
      const s = sections[i];
      if (s.prio !== p) continue;
      const keep = s.text.length - over;
      if (keep >= MIN_SECTION_CHARS) sections[i] = { ...s, text: cutLines(s.text, keep) };
      else sections.splice(i, 1);
      cut.unshift(s.name);
    }
  }
  return { sections, cut };
}

// maxChars: the output limit of the channel the pack goes through. Hooks and launch prompts use HOOK_MAX_CHARS;
// the MCP get_context tool, which has no such limit, passes Infinity for the full context.
export const handoffTime = (handoff) => handoff.saved_local_at ?? store.localTimestamp(handoff.created_at);

export function handoffReceipt(root, handoff) {
  const title = (handoff.task?.title ?? 'Local checkpoint').replace(/\s+/g, ' ').trim();
  return `${handoff.id} | ${handoffTime(handoff)} | ${root} | ${handoff.task_id ?? '(unnamed)'} | ${title}`;
}

export function contextPack(root, { maxChars = HOOK_MAX_CHARS, taskId = process.env.TAGTEAM_TASK, handoff } = {}) {
  const h = handoff ?? store.latestHandoff(root, taskId);
  if (handoff) taskId = handoff.task_id;
  const now = gitState(root);
  const constraints = store.allConstraints(root);
  const decisions = store.readDecisions(root);
  const memory = store.readMemory(root).trim();
  const drift = h ? computeDrift(root, h, now) : [];
  const guard = checkGuardrails(constraints, touchedFiles(root, h, now));
  const gaps = handoffGaps(h);

  const build = (compact) => {
    const out = [];
    const add = (name, prio, text) => out.push({ name, prio, text });
    if (taskId) add('task ID', 1, h ? `Task ID: ${taskId}` : `No saved handoff for task "${taskId}". Save progress using this task ID.`);
    if (drift.length) add('drift', 1, `## ⚠ Drift since handoff — verify before trusting it\n${bullets(drift)}`);
    if (guard.length) {
      add('guardrail warnings', 1, `## ⚠ Guardrail warnings\n${bullets(guard.map((g) => `"${g.constraint}" — touched: ${list(g.files)}`))}`);
    }
    if (h?.pending_checks?.length) {
      const pass = h.tests?.result === 'pass' ? '\nThe test result below says pass, but it does not cover these.' : '';
      add('pending checks', 1, `## ⚠ Not checked yet — do not treat this work as verified\n${bullets(h.pending_checks.map(checkLine))}${pass}`);
    }
    if (constraints.length) {
      add('constraints', 1, `## Constraints (do not violate)\n${bullets(constraints.map((c) => c.text + (c.paths?.length ? ` [${c.paths.join(', ')}]` : '')))}`);
    }
    if (h) add('handoff', 1, renderHandoff(h, { pendingShown: true, compact }));
    if (h?.tests) {
      const v = readVerification(root);
      add(
        'test check',
        2,
        v?.handoff_id === h.id
          ? `### Test check (re-run by tagteam verify, ${v.at.slice(0, 16).replace('T', ' ')} at ${short(v.head)})\n\`${v.command}\`: ${v.actual === 'unknown' ? 'COULD NOT RUN' : v.actual.toUpperCase()}. ${v.verdict}.`
          : `_The test result above is what the previous agent claimed; it has not been re-run. Run the tests before relying on it._`,
      );
    }
    if (gaps.length) add('handoff gaps', 2, `### Handoff gaps — confirm these with the code or the user before relying on the handoff\n${bullets(gaps)}`);
    if (decisions.length) {
      add('decisions', 3, `## Recent decisions\n${bullets(decisions.slice(-10).map((d) => `${d.date}: ${d.decision}${d.why ? ` — ${d.why}` : ''}`))}`);
    }
    if (memory && memory !== store.MEMORY_TEMPLATE.trim()) add('project memory', 4, memory);
    if (!out.length) return out;
    out.unshift({ name: 'header', prio: 0, text: h ? `# Session context (tagteam)\n\n${handoffReceipt(root, h)}` : '# Session context (tagteam)' });
    out.push({ name: 'footer', prio: 0, text: 'Before you stop, save a handoff with /handoff (or the tagteam MCP tool save_handoff).' });
    return out;
  };

  let sections = build(false);
  if (!sections.length) return '';
  const join = (xs) => xs.map((s) => s.text).join('\n\n') + '\n';
  if (join(sections).length <= maxChars) return join(sections);

  const full = sections;
  const compact = build(true);
  const shortened = compact.some((s, i) => s.text !== full[i].text) ? ['older handoff items'] : [];
  const fitted = fitSections(compact, maxChars);
  const what = [...shortened, ...fitted.cut].join(', ');
  const note = `_Shortened to fit the agent's context limit (${what}). The full context: \`tagteam show\`, \`tagteam log\`, or the tagteam MCP tool get_context._`;
  sections = fitted.sections;
  sections.splice(sections.length - 1, 0, { name: 'note', prio: 0, text: note });
  // Kept sections alone can still be too long (a huge task or rule list): cut the end as a last resort.
  const text = join(sections);
  return text.length <= maxChars ? text : `${cutLines(text, maxChars - 1)}\n`;
}

export function statusReport(root) {
  const h = store.latestHandoff(root);
  const now = gitState(root);
  const drift = h ? computeDrift(root, h, now) : [];
  const guard = checkGuardrails(store.allConstraints(root), touchedFiles(root, h, now));
  const gaps = handoffGaps(h);
  const out = [h ? `Latest handoff: ${h.id} (${h.source}, ${h.reason})` : 'No handoff saved yet.'];
  out.push(drift.length ? `Drift:\n${bullets(drift)}` : h ? 'Drift: none' : '');
  out.push(guard.length ? `Guardrails:\n${bullets(guard.map((g) => `"${g.constraint}" — touched: ${list(g.files)}`))}` : 'Guardrails: ok');
  if (h) out.push(gaps.length ? `Completeness (advisory):\n${bullets(gaps)}` : 'Completeness: ok');
  return { text: out.filter(Boolean).join('\n'), ok: !drift.length && !guard.length, gaps };
}

// The repo's shared rules as they were at <ref>; null when the file did not exist there.
function sharedRulesAt(root, ref) {
  const text = tryGit(root, 'show', `${ref}:.tagteam/constraints.json`);
  if (text === null) return null;
  try {
    const list = JSON.parse(text);
    return Array.isArray(list) ? list.filter((c) => c && typeof c.text === 'string') : null;
  } catch {
    return null;
  }
}

const ruleKey = (c) => JSON.stringify([c.text, [...(c.paths ?? [])].sort(), c.enforce ?? 'block']);

// Base rules the branch removed or changed (other paths, or block → warn). New rules are not counted.
export function weakenedRules(before, after) {
  const now = new Set(after.map(ruleKey));
  return before.filter((c) => !now.has(ruleKey(c)));
}

// CI check: files changed between <base> and HEAD (plus uncommitted ones) against the repo's shared
// constraints and, if present, local ones. Needs no saved handoff, so it works on a fresh checkout.
// The shared rules come from where the branch left <base>, not from the branch itself, so a pull request
// cannot loosen a rule and break it in the same change; a branch that removes or loosens a rule is flagged.
export function checkRange(root, base) {
  const committed = filesChangedInRange(root, base);
  if (committed === null) throw new Error(`Cannot diff against "${base}". In CI, check out with fetch-depth: 0 (or fetch the base commit).`);
  const files = [...new Set([...committed, ...gitState(root).dirty_files])];
  const forkPoint = tryGit(root, 'merge-base', base, 'HEAD');
  const baseRules = forkPoint ? sharedRulesAt(root, forkPoint) : null;
  let constraints = store.allConstraints(root);
  const violations = [];
  if (baseRules) {
    const local = store.readConstraints(root);
    const seen = new Set(baseRules.map((c) => c.text));
    // Base rules, plus rules the branch adds (a new rule can only make the check stricter), plus local ones.
    const added = store.readSharedConstraints(root).filter((c) => !seen.has(c.text));
    for (const c of added) seen.add(c.text);
    constraints = [...baseRules.map((c) => ({ ...c, shared: true })), ...added.map((c) => ({ ...c, shared: true })), ...local.filter((c) => !seen.has(c.text))];
    const weakened = weakenedRules(baseRules, store.readSharedConstraints(root));
    if (weakened.length) {
      violations.push({
        constraint: `This branch removes or loosens shared rule(s): ${weakened.map((c) => `"${c.text}"`).join(', ')}. Changing the repo's rules needs its own review.`,
        files: ['.tagteam/constraints.json'],
      });
    }
  }
  violations.push(...checkGuardrails(constraints, files));
  return { files, constraints, violations };
}

// Markdown for a pull request comment: the shared handoff, what changed since it, and constraint hits.
export const REPORT_MARKER = '<!-- tagteam-report -->';
const code = (f) => `\`${f}\``;

export function prReport(root, base) {
  const { files, violations } = checkRange(root, base);
  const h = store.readSharedHandoff(root);
  const out = [REPORT_MARKER, '### tagteam'];
  if (violations.length) out.push(`**✗ Protected paths touched**\n${bullets(violations.map((v) => `"${v.constraint}": ${list(v.files.map(code))}`))}`);
  else out.push(`✓ No protected path touched (${files.length} file(s) changed).`);
  if (!h) {
    out.push('_No shared handoff in this branch. Run `tagteam share on` so agents leave one in `.tagteam/handoff.json`._');
    return out.join('\n\n') + '\n';
  }
  out.push(`**Handoff:** ${h.task?.title ?? '(no title)'} (${h.agent}, ${h.created_at.slice(0, 16).replace('T', ' ')} UTC)`);
  if (h.next_action) out.push(`**Next action:** ${h.next_action}`);
  if (h.tests) out.push(`**Tests (claimed by the agent):** ${h.tests.result}${h.tests.command ? `, ${code(h.tests.command)}` : ''}`);
  if (h.pending_checks?.length) out.push(`**⚠ Not checked yet**\n${bullets(h.pending_checks.map(checkLine))}`);
  if (h.known_issues?.length) out.push(`**Known issues**\n${bullets(h.known_issues)}`);
  const head = h.git?.head;
  if (head) {
    const since = isAncestor(root, head) ? filesChangedSince(root, head)?.filter((f) => !f.startsWith('.tagteam/')) : null;
    if (since === null) out.push(`_The handoff commit ${short(head)} is not in this branch's history._`);
    else if (!since.length) out.push(`The handoff is up to date with this branch (${short(head)}).`);
    else out.push(`**Changed since the handoff** (${commitsSince(root, head)} commit(s) after ${short(head)}): ${list(since.map(code), 15)}`);
  }
  return out.join('\n\n') + '\n';
}

// Machine-readable status for editors (the VS Code extension) and scripts.
export function statusJson(root) {
  const h = store.latestHandoff(root);
  const now = gitState(root);
  return {
    handoff: h ? { id: h.id, created_at: h.created_at, source: h.source, agent: h.agent, shared: Boolean(h.shared), title: h.task?.title ?? null, next_action: h.next_action ?? null, tests: h.tests?.result ?? null, pending_checks: h.pending_checks ?? [] } : null,
    drift: h ? computeDrift(root, h, now) : [],
    guardrails: checkGuardrails(store.allConstraints(root), touchedFiles(root, h, now)),
    gaps: handoffGaps(h),
  };
}
