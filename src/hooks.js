// Hook input and output for agents whose hook protocol differs from Claude Code's.
// Claude Code and Gemini CLI send snake_case JSON (tool_name, tool_input, cwd) and block a tool with exit 2.
// Antigravity sends camelCase (toolCall {name, args}, workspacePaths, conversationId, transcriptPath),
// blocks with a JSON { decision: "deny" } on stdout, and injects context as injectSteps.

const ANTIGRAVITY_FILE_TOOLS = new Set(['write_to_file', 'replace_file_content', 'multi_replace_file_content']);

// Antigravity input → the Claude-shaped fields the rest of tagteam reads. Other input is returned as is.
export function normaliseHook(h) {
  if (!h || typeof h !== 'object' || (!h.toolCall && !Array.isArray(h.workspacePaths))) return h ?? {};
  const name = h.toolCall?.name;
  const args = h.toolCall?.args ?? {};
  const out = {
    cwd: h.workspacePaths?.[0] || args.Cwd,
    session_id: h.conversationId,
    transcript_path: h.transcriptPath,
  };
  // The command's own folder goes in dir_path, resolved by the guard like Gemini CLI's run_shell_command.
  if (name === 'run_command') Object.assign(out, { tool_name: 'Bash', tool_input: { command: args.CommandLine, ...(args.Cwd ? { dir_path: args.Cwd } : {}) } });
  else if (ANTIGRAVITY_FILE_TOOLS.has(name)) Object.assign(out, { tool_name: name, tool_input: { file_path: args.TargetFile } });
  else if (name) Object.assign(out, { tool_name: name, tool_input: {} });
  return out;
}

// Session-start context in the format each agent reads; null means plain text on stdout.
export function sessionContext(agent, pack) {
  if (agent === 'gemini') return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: pack } };
  if (agent === 'antigravity') return { injectSteps: [{ systemMessage: { systemMessage: pack } }] };
  return null;
}

// Block a tool call. Antigravity: JSON decision on stdout (exit 0). Others: reason on stderr, exit 2.
export function denyTool(agent, reason) {
  if (agent === 'antigravity') {
    process.stdout.write(JSON.stringify({ decision: 'deny', reason }));
    return;
  }
  console.error(reason);
  process.exitCode = 2;
}
