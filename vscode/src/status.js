// Turns `tagteam status --json` into what the status bar shows. No vscode import, so it is testable with node.
'use strict';

const ago = (iso, now = Date.now()) => {
  const mins = Math.max(0, Math.round((now - Date.parse(iso)) / 60000));
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
};

// level: 'ok' | 'stale' | 'blocked' | 'none' | 'error'
function describe(status, now = Date.now()) {
  if (!status) return { level: 'error', text: '$(error) tagteam', tooltip: 'tagteam is not installed or this folder is not a git repo. Install: npm i -g tagteam-ai' };
  const h = status.handoff;
  if (!h) return { level: 'none', text: '$(circle-slash) tagteam: no handoff', tooltip: 'No handoff saved for this repo yet. Ask your agent to run /handoff.' };
  const lines = [`**${h.title ?? 'Untitled task'}**`, `Saved ${ago(h.created_at, now)} by ${h.agent} (${h.source})${h.shared ? ', shared' : ''}`];
  if (h.next_action) lines.push(`Next: ${h.next_action}`);
  if (h.tests) lines.push(`Tests (claimed): ${h.tests}`);
  const pending = h.pending_checks ?? [];
  if (pending.length) lines.push('', '**Not checked yet:**', ...pending.map((c) => `- ${c.check}${c.why ? ` (${c.why})` : ''}`));
  const unchecked = pending.length ? `, ${pending.length} unchecked` : '';
  if (status.guardrails.length) {
    lines.push('', '**Protected paths touched:**', ...status.guardrails.map((g) => `- ${g.constraint}: ${g.files.join(', ')}`));
    return { level: 'blocked', text: `$(shield) tagteam: ${status.guardrails.length} rule hit`, tooltip: lines.join('\n') };
  }
  if (status.drift.length) {
    lines.push('', '**Drift since the handoff:**', ...status.drift.map((d) => `- ${d}`));
    return { level: 'stale', text: `$(warning) tagteam: stale (${ago(h.created_at, now)}${unchecked})`, tooltip: lines.join('\n') };
  }
  if (status.gaps.length) lines.push('', ...status.gaps.map((g) => `- ${g}`));
  return { level: 'ok', text: `$(check) tagteam: fresh (${ago(h.created_at, now)}${unchecked})`, tooltip: lines.join('\n') };
}

module.exports = { describe, ago };
