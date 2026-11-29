// tagteam for VS Code: handoff status in the status bar. It only runs the tagteam CLI; it stores nothing.
'use strict';
const vscode = require('vscode');
const { execFile } = require('child_process');
const { describe } = require('./status');

const win = process.platform === 'win32';

function run(args, cwd) {
  const bin = vscode.workspace.getConfiguration('tagteam').get('path') || 'tagteam';
  return new Promise((resolve) => {
    // npm installs tagteam as a .cmd shim on Windows, which needs a shell to start.
    execFile(bin, args, { cwd, shell: win, timeout: 15000, windowsHide: true }, (err, stdout) => resolve({ err, stdout }));
  });
}

const rootOf = () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;

function activate(context) {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  item.command = 'tagteam.menu';
  context.subscriptions.push(item);
  let last = null;

  async function refresh() {
    const cwd = rootOf();
    if (!cwd) return item.hide();
    const { stdout } = await run(['status', '--json'], cwd);
    try {
      last = JSON.parse(stdout);
    } catch {
      last = null;
    }
    const d = describe(last);
    item.text = d.text;
    item.tooltip = new vscode.MarkdownString(d.tooltip);
    item.backgroundColor = d.level === 'blocked' ? new vscode.ThemeColor('statusBarItem.errorBackground') : d.level === 'stale' ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    item.show();
  }

  async function showOutput(args, language = 'markdown') {
    const { stdout, err } = await run(args, rootOf());
    const doc = await vscode.workspace.openTextDocument({ content: stdout || String(err?.message ?? ''), language });
    vscode.window.showTextDocument(doc, { preview: true });
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('tagteam.refresh', refresh),
    vscode.commands.registerCommand('tagteam.showHandoff', () => showOutput(['show'])),
    vscode.commands.registerCommand('tagteam.showContext', () => showOutput(['resume'])),
    vscode.commands.registerCommand('tagteam.copyNext', async () => {
      const next = last?.handoff?.next_action;
      if (!next) return vscode.window.showInformationMessage('The latest handoff has no next action.');
      await vscode.env.clipboard.writeText(next);
      vscode.window.showInformationMessage('Next action copied.');
    }),
    vscode.commands.registerCommand('tagteam.menu', async () => {
      const pick = await vscode.window.showQuickPick(
        [
          { label: '$(book) Show the latest handoff', cmd: 'tagteam.showHandoff' },
          { label: '$(note) Show the full context pack', cmd: 'tagteam.showContext' },
          { label: '$(clippy) Copy the next action', cmd: 'tagteam.copyNext', description: last?.handoff?.next_action ?? '' },
          { label: '$(refresh) Refresh', cmd: 'tagteam.refresh' },
        ],
        { placeHolder: last?.handoff?.title ?? 'tagteam' },
      );
      if (pick) vscode.commands.executeCommand(pick.cmd);
    }),
    vscode.workspace.onDidSaveTextDocument(() => refresh()),
  );

  const every = Math.max(10, vscode.workspace.getConfiguration('tagteam').get('refreshSeconds') ?? 30);
  const timer = setInterval(refresh, every * 1000);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });
  refresh();
}

module.exports = { activate, deactivate() {} };
