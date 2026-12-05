// stdio MCP server: any MCP client (Claude Code, Codex, Cursor, ...) reads and writes the same handoffs.
// Never write to stdout here; it carries the protocol.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import * as store from './store.js';
import { gitRoot, remoteUrl } from './git.js';
import { redact, redactDeep } from './redact.js';
import { capture, contextPack, handoffFields, HandoffInput, handoffGaps } from './handoff.js';
import { readFileSync } from 'node:fs';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const text = (t) => ({ content: [{ type: 'text', text: t }] });

// The Claude Code plugin starts this server in every folder, git repo or not. Outside a repo it still starts (a
// server that exits shows as a connection error in every session) and each tool says why it cannot act.
export async function startMcp(cwd) {
  let root;
  const repo = (fn) => async (args) => {
    root ??= gitRoot(cwd);
    if (!root) return text(`tagteam works per git repository, and ${cwd} is not inside one. Open the agent in a git repo (or run git init) to save and load handoffs.`);
    store.ensureProject(root, redact(remoteUrl(root)));
    return fn(args);
  };

  const server = new McpServer({ name: 'tagteam', version: VERSION });
  const clientName = () => server.server.getClientVersion()?.name;
  const taskInput = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).optional().describe('Task ID for independent handoffs in the same checkout');
  const launcherTask = process.env.TAGTEAM_TASK;
  let selectedTask = launcherTask;
  const selectTask = (taskId) => {
    if (launcherTask && taskId && taskId !== launcherTask) throw new Error(`This session is bound to task "${launcherTask}".`);
    if (taskId !== undefined) selectedTask = taskId;
    return selectedTask;
  };

  server.registerTool(
    'get_context',
    {
      description: 'Current task, constraints, decisions, project memory and drift warnings. Provide a task ID to select that task for this MCP session.',
      inputSchema: { task_id: taskInput },
    },
    repo(async ({ task_id }) => text(contextPack(root, { maxChars: Infinity, taskId: selectTask(task_id) }) || 'No saved context yet for this repo.')),
  );

  server.registerTool(
    'save_handoff',
    {
      description: 'Save a structured handoff so the next session or agent can continue. Call before stopping or when context is getting long.',
      inputSchema: { ...handoffFields, task_id: taskInput, agent: z.string().optional().describe('Your agent name, e.g. claude-code, codex') },
    },
    repo(async ({ agent, task_id, ...fields }) => {
      const h = capture(root, { source: 'agent', reason: 'manual', agent: agent || clientName(), taskId: selectTask(task_id), fields: HandoffInput.parse(fields) });
      const saved = `Saved handoff ${h.id} at ${h.git.branch ?? 'no branch'}@${h.git.head?.slice(0, 7) ?? 'none'}.`;
      const gaps = handoffGaps(h);
      // Tell the agent right away, while it still has the context to fill the gaps.
      if (!gaps.length) return text(saved);
      const listed = gaps.map((g) => `- ${g}`).join('\n');
      return text(`${saved}\nGaps the next agent will hit:\n${listed}\nIf you know these, call save_handoff again with them.`);
    }),
  );

  server.registerTool(
    'add_decision',
    { description: 'Record an architecture or design decision and why it was made.', inputSchema: { decision: z.string(), why: z.string().optional() } },
    repo(async (d) => {
      store.addDecision(root, redactDeep({ date: new Date().toISOString().slice(0, 10), ...d }));
      return text('Decision saved.');
    }),
  );

  server.registerTool(
    'add_constraint',
    {
      description:
        'Record a rule from the user that must never be broken. paths: only for rules that keep agents OUT of those files ("do not touch the payment gateway"): the guard then blocks every agent edit to them, including yours. Leave paths out for rules about what to write or how to work ("no secrets in handoffs"), even when they mention files. shared: true only when the user asks for a team-wide rule; it is written to .tagteam/constraints.json in the repo, where teammates and CI (tagteam check) see it.',
      inputSchema: { text: z.string(), paths: z.array(z.string()).optional(), shared: z.boolean().optional() },
    },
    repo(async ({ shared, ...c }) => {
      if (shared) {
        store.addSharedConstraint(root, redactDeep(c));
        return text('Shared constraint saved to .tagteam/constraints.json. Commit that file so teammates and CI get it.');
      }
      store.addConstraint(root, redactDeep(c));
      return text(c.paths?.length
        ? `Constraint saved. Agent edits to ${c.paths.join(', ')} are now blocked, yours included. If this rule is about content rather than keeping agents out of those files, tell the user to run: tagteam constraint list, then tagteam constraint edit <n> --no-paths`
        : 'Constraint saved.');
    }),
  );

  server.registerTool(
    'update_memory',
    {
      description: 'Update slow-changing project memory (architecture, rules, business logic). mode=append adds a section; mode=replace rewrites the file.',
      inputSchema: { content: z.string(), mode: z.enum(['append', 'replace']).default('append') },
    },
    repo(async ({ content, mode }) => {
      const clean = redact(content);
      store.writeMemory(root, mode === 'replace' ? `${clean.trim()}\n` : `${store.readMemory(root).trimEnd()}\n\n${clean.trim()}\n`);
      return text('Memory updated.');
    }),
  );

  server.registerTool(
    'list_handoffs',
    { description: 'List recent handoffs (newest first).', inputSchema: { limit: z.number().int().min(1).max(50).default(10) } },
    repo(async ({ limit }) => {
      const rows = store.listHandoffs(root).slice(0, limit).map((id) => {
        const h = store.readHandoff(root, id);
        return `${id}  ${h.source}  ${h.reason}  ${h.task?.title ?? '-'}`;
      });
      return text(rows.join('\n') || 'No handoffs yet.');
    }),
  );

  await server.connect(new StdioServerTransport());
}
