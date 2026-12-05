# tagteam for VS Code

Shows the state of your repo's [tagteam](https://github.com/MHRabea/tagteam-ai) handoff in the status bar:

- `✓ tagteam: fresh (2h ago)` means the handoff matches the code.
- `⚠ tagteam: stale` means commits or edits happened after the handoff. Hover to see what changed.
- `🛡 tagteam: 1 rule hit` means a protected path was touched.

Hover to see the task, the next action and the claimed test result. Click for a menu with these actions: show the handoff, show the full context pack, and copy the next action.

The extension only runs the `tagteam` CLI (`npm i -g tagteam-ai`). It stores nothing and sends nothing anywhere.

Settings: `tagteam.path` (path to the CLI) and `tagteam.refreshSeconds`.
