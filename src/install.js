// Wire tagteam into agents. Every writer is idempotent: re-running replaces only tagteam's own entries.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson, writeFile } from './store.js';

const TEMPLATE = fileURLToPath(new URL('../templates/handoff.md', import.meta.url));
const SKILL = fileURLToPath(new URL('../templates/skill/SKILL.md', import.meta.url));
// Also matches hooks from the pre-rename name (acm) so re-installing replaces them.
const isOurs = (command) => /^(tagteam|acm)\s/.test(command ?? '');

export function mergeHook(settings, event, matcher, command) {
  settings.hooks ??= {};
  const groups = (settings.hooks[event] ?? [])
    .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h.command)) }))
    .filter((g) => g.hooks.length);
  groups.push({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command }] });
  settings.hooks[event] = groups;
  return settings;
}

// [event, matcher, command]: shared with the launcher so Claude Code de-duplicates identical commands.
export const HOOKS = [
  ['SessionStart', 'startup|resume|compact', 'tagteam resume --hook'],
  ['PreCompact', null, 'tagteam capture --auto --reason precompact'],
  ['SessionEnd', null, 'tagteam capture --auto --reason session_end'],
  ['UserPromptSubmit', null, 'tagteam capture --auto --reason prompt'],
  ['Stop', null, 'tagteam capture --auto --reason checkpoint'],
  // Blocks edits to paths a constraint protects, before they happen: file tools, and common shell writes.
  ['PreToolUse', 'Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell', 'tagteam guard --hook'],
];

export function installClaude(root) {
  // Hooks go in settings.local.json: per-developer and git-ignored by Claude Code.
  const settingsFile = path.join(root, '.claude', 'settings.local.json');
  const s = readJson(settingsFile, {});
  for (const [event, matcher, command] of HOOKS) mergeHook(s, event, matcher, command);
  // Pre-approve our own .mcp.json entry so there is no approval prompt.
  s.enabledMcpjsonServers = [...new Set([...(s.enabledMcpjsonServers ?? []), 'tagteam'])];
  writeJson(settingsFile, s);

  const mcpFile = path.join(root, '.mcp.json');
  const m = readJson(mcpFile, {});
  m.mcpServers ??= {};
  const old = m.mcpServers.acm; // entry written before the rename
  if (old && [old.command, ...(old.args ?? [])].includes('acm')) delete m.mcpServers.acm;
  // Windows cannot spawn the npm .cmd shim directly.
  m.mcpServers.tagteam = process.platform === 'win32' ? { command: 'cmd', args: ['/c', 'tagteam', 'mcp'] } : { command: 'tagteam', args: ['mcp'] };
  writeJson(mcpFile, m);

  const cmdFile = path.join(root, '.claude', 'commands', 'handoff.md');
  writeFile(cmdFile, fs.readFileSync(TEMPLATE, 'utf8'));
  const skillFile = path.join(root, '.claude', 'skills', 'tagteam', 'SKILL.md');
  writeFile(skillFile, fs.readFileSync(SKILL, 'utf8'));

  return [
    `Hooks:   ${settingsFile}`,
    `MCP:     ${mcpFile}`,
    `Command: ${cmdFile}  (/handoff)`,
    `Skill:   ${skillFile}  (tagteam)`,
    'Restart Claude Code in this repo.',
  ];
}

const START = '<!-- tagteam:start -->';
const END = '<!-- tagteam:end -->';

export const AGENT_BLOCK = `## Session continuity (tagteam)
- At session start, run \`tagteam resume\` and read the output. It holds the current task, constraints, decisions and drift warnings for this repo.
- Never break a listed constraint. If drift is reported, check the handoff against the code before acting on it.
- Save a structured handoff after meaningful milestones and before long-running work. Keep the selected task ID for subsequent saves.
- Before you stop, save a handoff: call the \`save_handoff\` tool of the \`tagteam\` MCP server if you have it; otherwise pipe JSON to \`tagteam capture --json --agent <your-name>\`.
  Fields: task {title, goal, acceptance[]}, completed[], in_progress[], next_action, known_issues[], tests {command, result: pass|fail|not_run, notes}, pending_checks[{check, why}], decisions[{decision, why}], constraints[{text, paths[]}].`;

export function upsertBlock(text, block) {
  const b = `${START}\n${block.trim()}\n${END}`;
  const i = text.indexOf(START);
  const j = text.indexOf(END);
  if (i >= 0 && j > i) return text.slice(0, i) + b + text.slice(j + END.length);
  return (text.trimEnd() ? `${text.trimEnd()}\n\n` : '') + `${b}\n`;
}

const readText = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');

export function installCodex(root) {
  const f = path.join(root, 'AGENTS.md');
  const legacy = /\n*<!-- acm:start -->[\s\S]*?<!-- acm:end -->\n?/; // block written before the rename
  writeFile(f, upsertBlock(readText(f).replace(legacy, '\n'), AGENT_BLOCK));
  const hooksFile = path.join(root, '.codex', 'hooks.json');
  const settings = readJson(hooksFile, {});
  mergeHook(settings, 'SessionStart', 'startup|resume|compact', 'tagteam resume --hook --agent codex');
  for (const [event, reason] of [['UserPromptSubmit', 'prompt'], ['Stop', 'checkpoint'], ['PreCompact', 'precompact'], ['SessionEnd', 'session_end']]) {
    mergeHook(settings, event, null, `tagteam capture --auto --agent codex --reason ${reason}`);
  }
  writeJson(hooksFile, settings);
  return [
    `Updated ${f}`,
    `Hooks: ${hooksFile}. Review and trust the tagteam hooks in Codex to enable local checkpoints.`,
    'Optional MCP: add to ~/.codex/config.toml →  [mcp_servers.tagteam]  command = "tagteam"  args = ["mcp"]  default_tools_approval_mode = "approve"',
  ];
}

export function installCursor(root) {
  const f = path.join(root, '.cursor', 'rules', 'tagteam.mdc');
  writeFile(f, `---\ndescription: Session continuity via tagteam\nalwaysApply: true\n---\n\n${AGENT_BLOCK}\n`);
  return [`Wrote ${f}`, 'Optional MCP: add "tagteam" (command: tagteam, args: ["mcp"]) to .cursor/mcp.json'];
}

const mcpEntry = () => (process.platform === 'win32' ? { command: 'cmd', args: ['/c', 'tagteam', 'mcp'] } : { command: 'tagteam', args: ['mcp'] });

// Gemini CLI: context in GEMINI.md, MCP and hooks in .gemini/settings.json. Its hook protocol matches Claude Code's
// closely (stdin JSON, exit 2 blocks a tool with stderr as the reason), so the guard works there too.
export const GEMINI_HOOKS = [
  ['SessionStart', 'startup|resume|clear', 'tagteam resume --hook --agent gemini'],
  ['PreCompress', null, 'tagteam capture --auto --agent gemini --reason precompact'],
  ['SessionEnd', null, 'tagteam capture --auto --agent gemini --reason session_end'],
  ['BeforeTool', 'write_file|replace|run_shell_command', 'tagteam guard --hook'],
];

export function installGemini(root) {
  const settingsFile = path.join(root, '.gemini', 'settings.json');
  const s = readJson(settingsFile, {});
  // Gemini matches lifecycle events by exact string, so SessionStart gets one group per source.
  for (const [event, matcher, command] of GEMINI_HOOKS) {
    if (event !== 'SessionStart') mergeHook(s, event, matcher, command);
    else {
      mergeHook(s, event, null, command);
      const [group] = s.hooks[event].splice(-1);
      for (const m of matcher.split('|')) s.hooks[event].push({ ...group, matcher: m });
    }
  }
  s.mcpServers ??= {};
  s.mcpServers.tagteam = { ...mcpEntry(), trust: true };
  writeJson(settingsFile, s);
  const f = path.join(root, 'GEMINI.md');
  writeFile(f, upsertBlock(readText(f), AGENT_BLOCK));
  return [`Hooks + MCP: ${settingsFile}`, `Context:     ${f}`, 'Restart Gemini CLI in this repo. .gemini/settings.json holds no secrets; commit it or add it to .gitignore.'];
}

// Antigravity (CLI, App and IDE share these files): AGENTS.md, .agents/mcp_config.json and .agents/hooks.json.
// hooks.json is keyed by hook name, so tagteam owns one entry ("tagteam") and leaves the user's hooks alone.
// Stop fires after each turn, including one cut short by a usage limit, so the git state is always saved.
export const ANTIGRAVITY_HOOK = {
  SessionStart: [{ hooks: [{ type: 'command', command: 'tagteam resume --hook --agent antigravity', timeout: 30 }] }],
  PreToolUse: [
    {
      matcher: 'write_to_file|replace_file_content|multi_replace_file_content|run_command',
      hooks: [{ type: 'command', command: 'tagteam guard --hook --agent antigravity', timeout: 30 }],
    },
  ],
  Stop: [{ hooks: [{ type: 'command', command: 'tagteam capture --auto --agent antigravity --reason session_end', timeout: 30 }] }],
};

export function installAntigravity(root) {
  const hooksFile = path.join(root, '.agents', 'hooks.json');
  const h = readJson(hooksFile, {});
  h.tagteam = ANTIGRAVITY_HOOK;
  writeJson(hooksFile, h);
  const mcpFile = path.join(root, '.agents', 'mcp_config.json');
  const m = readJson(mcpFile, {});
  m.mcpServers ??= {};
  m.mcpServers.tagteam = mcpEntry();
  writeJson(mcpFile, m);
  const f = path.join(root, 'AGENTS.md');
  writeFile(f, upsertBlock(readText(f), AGENT_BLOCK));
  return [
    `Hooks:   ${hooksFile}`,
    `MCP:     ${mcpFile}`,
    `Rules:   ${f}`,
    'Restart Antigravity (agy, the App or the IDE) in this repo; check with /hooks and /mcp.',
  ];
}

// OpenCode reads AGENTS.md (shared with Codex) and MCP servers from opencode.json.
export function installOpenCode(root) {
  const f = path.join(root, 'AGENTS.md');
  writeFile(f, upsertBlock(readText(f), AGENT_BLOCK));
  const cfgFile = path.join(root, 'opencode.json');
  const c = readJson(cfgFile, { $schema: 'https://opencode.ai/config.json' });
  c.mcp ??= {};
  const { command, args } = mcpEntry();
  c.mcp.tagteam = { type: 'local', command: [command, ...args], enabled: true };
  writeJson(cfgFile, c);
  return [`Updated ${f}`, `MCP:     ${cfgFile}`];
}

// Cline reads every file in .clinerules/. Its MCP servers are set in the extension, not the repo.
export function installCline(root) {
  const f = path.join(root, '.clinerules', 'tagteam.md');
  writeFile(f, `${AGENT_BLOCK}\n`);
  return [
    `Wrote ${f}`,
    'Optional MCP: in Cline, open MCP Servers → Configure and add  "tagteam": { "command": "tagteam", "args": ["mcp"] }',
  ];
}

// Aider has no MCP or hooks: the rules go in CONVENTIONS.md, loaded read-only through .aider.conf.yml.
export function installAider(root) {
  const f = path.join(root, 'CONVENTIONS.md');
  const block = `${AGENT_BLOCK}\n- In aider, load the context with \`/run tagteam resume\` and save with \`/run tagteam capture\` (or ask the user to run it).`;
  writeFile(f, upsertBlock(readText(f), block));
  const confFile = path.join(root, '.aider.conf.yml');
  const conf = readText(confFile);
  const out = [`Updated ${f}`];
  if (/^\s*-?\s*CONVENTIONS\.md\s*$/m.test(conf) || /CONVENTIONS\.md/.test(conf.match(/^read:.*$/m)?.[0] ?? '')) out.push(`${confFile} already reads CONVENTIONS.md`);
  else if (/^read:/m.test(conf)) out.push(`Add CONVENTIONS.md to the "read:" list in ${confFile} (left unchanged so your list is not overwritten).`);
  else {
    writeFile(confFile, `${conf.trimEnd() ? `${conf.trimEnd()}\n` : ''}read: [CONVENTIONS.md]\n`);
    out.push(`Updated ${confFile} (read: CONVENTIONS.md)`);
  }
  out.push('Start a session with: /run tagteam resume');
  return out;
}

export const INSTALLERS = {
  claude: installClaude,
  codex: installCodex,
  cursor: installCursor,
  gemini: installGemini,
  opencode: installOpenCode,
  cline: installCline,
  aider: installAider,
  antigravity: installAntigravity,
};

// True when this repo's own Claude Code settings already run tagteam's hooks (tagteam install claude). The
// plugin's hooks then step aside, so the context is not injected twice and each save happens once.
export function repoHasTagteamHooks(root) {
  return ['settings.json', 'settings.local.json'].some((f) => {
    const s = readJson(path.join(root, '.claude', f), {});
    return Object.values(s.hooks ?? {}).some((groups) =>
      (Array.isArray(groups) ? groups : []).some((g) => (g.hooks ?? []).some((h) => isOurs(h.command))),
    );
  });
}
