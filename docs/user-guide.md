# tagteam user guide

Follow one task from Claude Code to Codex and back. The examples use PowerShell on Windows. You need Git, Node.js 20 or later, and a local Git checkout. Install and sign in to the agents you want to use.

## Quick start: pick the situation you’re in

A **handoff** is a saved note for the next coding agent. It tells the agent what you were doing, what has been checked, and what to do next. A **checkout** is the project folder you were working in.

### A. I already use tt and want to continue

1. Open PowerShell in your project folder.
2. List your saved handoffs and preview the first one:

   ```powershell
   tt session list
   tt session select 1
   ```

   The list shows the four newest checkpoints, with local time, title, and next step. Change `1` to the row you want. Check the **project folder**, **task title**, and **Next action** before continuing. If your task is missing, run `tt session list --all` to find its project folder, then switch to that folder.

3. If the newest handoff is the one you want, continue in a new PowerShell window. Choose one agent:

   ```powershell
   tt run codex --latest --new-terminal
   tt run claude --latest --new-terminal
   ```

   To start from an older row, use `tt session select 2 codex`, replacing `2` with the row you want. To keep working under an existing task name, use its name, for example `tt session select fix-retries codex`.

### B. I’m new to tagteam and can still use my coding agent

1. **Install tagteam.** Use Step 1 below for this checkout build. When installation is done, run `tt --help` to confirm it is available.
2. **Open your project and set up the agents.** Paste the real project folder when asked:

   ```powershell
   $project = Read-Host 'Paste the full path of your project checkout'
   Set-Location -LiteralPath $project -ErrorAction Stop
   tt setup --agent 'claude,codex'
   ```

3. **Start a named task.** This example opens Claude Code. Complete its sign-in when prompted:

   ```powershell
   claude auth login
   tt profile add claude
   tt run claude --task first-task
   ```

   For Codex, use `codex login`, `tt profile add codex`, and `tt run codex --task first-task`.
4. **Save your first handoff.** After one small piece of work, ask the agent: “Save a tagteam handoff for `first-task`. Include what I asked for, what you did, what you checked, and what to do next.” In another PowerShell window in the same project, confirm the result:

   ```powershell
   tt session list --task first-task
   tt session select first-task
   ```

### C. The agent stopped in the middle of my work

Use this path if the agent hit a usage limit, exited, or stopped responding. You can recover what was saved without asking the original agent for another reply.

1. **Open a separate PowerShell window in the same project.** If `tt` is unavailable, install it using Step 1 below and run setup as shown in path B. Setting up now helps future sessions capture checkpoints.
2. **Find out what was already saved.** Run `tt session list`. If you see your work, preview it with `tt session select 1` or use the number on its row. If no saved handoff has enough detail, find the stopped session’s local JSONL file and session ID using Step 6. Import it from PowerShell:

   ```powershell
   $transcript = Read-Host 'Paste the full path of the stopped session JSONL file'
   $session = Read-Host 'Paste its source session ID'
   tt save --transcript $transcript --session $session --task recovery-test
   tt restore --task recovery-test
   ```

   Listing, restoring and importing work while the original agent is unavailable. Import captures Git state and up to five recent user messages. If you have neither a checkpoint nor a readable transcript, run `tt checkpoint save --task recovery-test` to record the current Git state. The receiving agent can then inspect the project to work out what remains.
3. **Check before continuing.** Read the project folder, task title or recent messages, and next action if there is one. If you imported a transcript and the next action is missing, ask the receiving agent to check the latest file changes and identify the next step before making edits.
4. **Start an available agent.** If you used the import commands above, run:

   ```powershell
   codex login
   tt profile add codex
   tt run codex --task recovery-test
   ```

   For Claude Code, use `claude auth login`, `tt profile add claude`, and `tt run claude --task recovery-test`. If you found an existing handoff instead, continue it using path A. After the next small piece of work, ask the receiving agent to save a structured handoff under the same task name.

## Detailed user guide

## 1. Install tagteam

For the current development build, run this on the machine with the tagteam checkout:

```powershell
Push-Location -LiteralPath 'D:\Node.js-Backend\agent-continuity'
npm.cmd install -g .
Pop-Location
tagteam --help
```

Once these commands are available in a published release, you can install that release with `npm.cmd install -g tagteam-ai`. Check that `tagteam --help` lists `save`, `sessions`, and `restore` before following this guide. If PowerShell blocks the npm script shim, use `tagteam.cmd` in place of `tagteam`.

`tt` is a short name for the same command. Use either one in the examples.

## 2. Open the checkout where the work lives

**Use the Git checkout you're already in.** This also works from a subfolder of that checkout.

```powershell
$project = git rev-parse --show-toplevel
if ($LASTEXITCODE -eq 0) { tagteam setup --repo $project --agent 'claude,codex' }
```

**Choose a different checkout and switch to it.** When prompted, paste the real folder path without quotes or angle brackets. Press Enter to use your current folder.

```powershell
$project = Read-Host 'Paste the full path of your project checkout'
if ([string]::IsNullOrWhiteSpace($project)) { $project = (Get-Location).Path }
Set-Location -LiteralPath $project -ErrorAction Stop
$project = git rev-parse --show-toplevel
if ($LASTEXITCODE -eq 0) { tagteam setup --repo $project --agent 'claude,codex' }
```

The Git command should print the checkout you meant to open. If you use Git worktrees, choose the one containing the task's files and changes. If you only use one agent, give `setup --agent` just that agent's name. Run setup once in each checkout. It can be rerun after an upgrade.

**PowerShell quoting.** If you see `Unknown agent(s): claude codex`, PowerShell passed the unquoted comma-separated list as two names separated by a space. From the checkout, rerun setup with single quotes around the whole list:

```powershell
tagteam setup --agent 'claude,codex'
```

You can also stay in your current terminal folder and use `--repo $project` on a tagteam command. In Codex, review and trust the tagteam hooks using `/hooks` in the CLI or **Settings → Hooks** in the desktop app. Restart or reopen a session if it started before the hooks were installed. [Codex hook review](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks)

### What a successful setup looks like

- **Claude** shows `Hooks`, `MCP`, `Command`, and `Skill`. The checkout has its Claude settings, the tagteam tool connection, and the `/handoff` command. Start a fresh Claude Code session in this checkout to load them.
- **Codex** shows `Updated …\AGENTS.md`. That file tells Codex how to read and save handoffs. **Optional MCP** is for using tagteam tools when opening Codex directly. You can skip that manual configuration for a first terminal test. `tagteam run codex` supplies the MCP connection when it launches Codex.
- The current development build also prints a **Hooks** line under Codex. If setup shows only `AGENTS.md` and **Optional MCP**, check `tagteam --help` for `save`, `sessions`, and `restore`. If they are missing, install the checkout build from Step 1 and rerun setup.

After setup, run:

```powershell
tagteam doctor
```

Then follow Step 3 for your destination agent and Step 4 to save your first named handoff.

## 3. Sign in and create profiles

Use the sign-in flow for the client you will use. In a terminal with both clients installed:

```powershell
claude auth login
codex login
tagteam profile add claude
tagteam profile add codex
```

Complete sign-in in the browser when the client asks. The profile commands are a one-time tagteam setup for terminal launches. In the desktop apps, sign in through the app and open your local project. For a different account, use the destination client's own sign-in and select the intended account. tagteam keeps the local handoff while you change accounts. [Claude Code authentication](https://code.claude.com/docs/en/claude-code-on-the-web) · [Codex authentication](https://learn.chatgpt.com/docs/auth)

## 4. Start a task and save the details

Choose a short task ID. Reuse it when you continue the same work. Here the example task is `fix-retries`.

```powershell
$task = 'fix-retries'
tagteam run claude --repo $project --task $task
```

Work normally. After a meaningful step, use `/handoff` in Claude Code, or ask Claude or Codex:

> Save a structured tagteam handoff for task fix-retries. Include the goal, what's done, files changed, decisions and constraints, the exact tests run and their results, any checks still pending, and the single next action. Include dates and references for things you verified outside the codebase.

Use the same task ID for later saves. If MCP is unavailable, ask the agent to write the structured handoff using `tagteam capture --json --task fix-retries`. The CLI reads the JSON from standard input. The agent can run this command for you.

From another terminal, you can save a checkpoint even if neither agent is responding. Set `$project` and `$task` again in that terminal first.

```powershell
tagteam save --repo $project --task $task
tagteam sessions --repo $project --task $task
```

The structured handoff records what happened and what to do next. A terminal checkpoint records Git state and carries forward the task details already on disk. With the hooks active, Claude Code and supported Codex versions checkpoint when you submit a prompt, after a turn, before compaction, and at session end. Prompt capture can save your request before the model replies. When a readable local transcript is available, checkpoints also include recent user messages and the latest assistant excerpt. Ask the agent to save structured results and decisions at milestones so those are available separately from the excerpt.

## 5. Continue in a different agent or account

Run one of these in an ordinary terminal. Set `$project` and `$task` in the new terminal if needed.

| Destination | What to do |
| --- | --- |
| **Codex CLI** | Sign in with `codex login` if needed. Run `tagteam run codex --repo $project --task $task`. |
| **Claude Code CLI** | Sign in with `claude auth login` if needed. Run `tagteam run claude --repo $project --task $task`. Use the same commands when you switch back to the original account. |
| **Claude Code in the Claude desktop app** | Sign in, open a local Claude Code session for the same checkout, and use the desktop steps below. |
| **Codex in the ChatGPT desktop app** | Sign in, open the same local project in Codex, and use the desktop steps below. |

For either **desktop app**:

1. If tagteam MCP is connected, ask the agent to call `get_context` with the task ID `fix-retries`. Otherwise, run the command below in PowerShell and paste its output into the new desktop thread.

   ```powershell
   tagteam resume --repo $project --task $task
   ```

2. Ask the receiving agent to read the **Next action**, check any reported Git drift, and continue from there. If you pasted the context, explicitly tell it to save later progress under `fix-retries`.
3. Ask for a structured handoff after the next milestone. Check that the new save appears in `tagteam sessions --repo $project --task $task`.

This continues the **task** in a new conversation using local handoff data. To revisit an original native conversation, use that client's own history or resume feature under the appropriate account. Extra folder permissions are granted by the receiving client. For Codex CLI you can repeat `--add-dir` on the tagteam launch for any extra folders you choose to make writable.

## 6. Recover when the source agent has stopped

You can do all the recovery steps from a regular PowerShell window.

Use these short commands from the project checkout:

```powershell
tt session list
tt session list --limit 10
tt session list --limit 15
tt session list --all
tt session list --details
tt restore
tt checkpoint save
tt session show 1
tt session select 1
tt session select 1 codex
```

`session show` displays the saved handoff. `session select` displays it with current Git drift. Add a profile to launch Claude or Codex. Selecting a row number or exact checkpoint ID launches from that snapshot in a separate named task. Selecting a task name, for example `tt session select fix-retries codex`, continues the newest checkpoint in that same task. Row numbers are relative to the checkout and task filter and can shift as new checkpoints arrive. Use `--details` to see the full ID and checkout path.

`tt session list` shows the latest four checkpoints by default. `tt restore` opens the newest saved checkpoint in the current checkout or selected task. To continue the latest task in a separate Windows PowerShell window, run `tt run codex --latest --new-terminal` or `tt run claude --latest --new-terminal`.

1. **Find the right saved checkpoint.**

   ```powershell
   tagteam sessions --all
   ```

   Each row in `--all` includes the real checkout path. Select from that checkout using the row number, or use `--all --details` to get an exact checkpoint ID. If the task has a name, keep using it. Older unnamed handoffs are read with no `--task` flag.

   Each receipt shows the checkpoint ID, saved device-local date and time with its UTC offset, checkout path, task ID, and title. Older checkpoints without a saved offset display in your current device time zone. Compare the receipt from `tagteam restore` or `tagteam show` with the row you selected. Every agent that continues a task should save a new checkpoint under the same task ID, so the previous agent's checkpoint remains available.

   A terminal launched inside a named tagteam session can inherit `TAGTEAM_TASK`. In that terminal, `sessions --all` searches every checkout but still filters by that task. Run the command in a fresh PowerShell window to list all tasks and older unnamed handoffs. To temporarily clear the filter in the same window:

   ```powershell
   $savedTaskFilter = $env:TAGTEAM_TASK
   try {
       Remove-Item Env:TAGTEAM_TASK -ErrorAction SilentlyContinue
       tagteam sessions --all
   } finally {
       $env:TAGTEAM_TASK = $savedTaskFilter
   }
   ```

2. **Read the exact checkpoint you want.**

   ```powershell
   $project = Read-Host 'Paste the checkout path printed by tagteam sessions'
   $checkpoint = Read-Host 'Paste the saved handoff ID'
   tagteam restore $checkpoint --repo $project
   ```

   To launch from the task's **latest** checkpoint, use Step 5. To continue from the **older** checkpoint you just inspected, paste its restored output into a new conversation and ask the agent to continue from that exact snapshot after checking drift. Restore shows the saved context and current warnings. Git files stay where they are.

3. **If there is no usable checkpoint, import the source transcript.** You need the full local JSONL file path and the source session ID. Select the exact session and checkout. For standard local installs, look under `$HOME\.claude\projects` for Claude Code or `$HOME\.codex\sessions` for Codex. If you configured `CLAUDE_CONFIG_DIR` or `CODEX_HOME`, look in that configured directory instead. A cloud-only session may have no local JSONL file.

   ```powershell
   $project = Read-Host 'Paste the full path of the checkout that contains your work'
   $task = Read-Host 'Enter a task ID, for example fix-retries'
   $transcript = Read-Host 'Paste the full path of the source JSONL transcript'
   $session = Read-Host 'Paste the source session ID'

   tagteam save --repo $project --task $task --transcript $transcript --session $session
   tagteam resume --repo $project --task $task
   ```

   Tagteam checks the transcript's session ID and checkout and imports up to five recent user messages with redaction. Have the receiving agent check the files, tests, and available context before acting. Exact recovery depends on what the previous session saved.

   If you have the file but need its session ID, run the snippet below after setting `$transcript`. It prints IDs from metadata without printing message text. If more than one ID appears, confirm which one belongs to the session you want before importing.

   ```powershell
   Get-Content -LiteralPath $transcript | ForEach-Object {
     try { $entry = $_ | ConvertFrom-Json -ErrorAction Stop } catch { $entry = $null }
     if ($entry.type -eq 'session_meta') { $entry.payload.id }
     elseif ($entry.sessionId) { $entry.sessionId }
   } | Sort-Object -Unique
   ```

4. **Launch an available destination using Step 5.** If both agents are unavailable, keep the checkpoint and return later. For multiple interrupted tasks, recover each one with its own task ID. Use separate Git worktrees if those tasks also need independent file changes.
