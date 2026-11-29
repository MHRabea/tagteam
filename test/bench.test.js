// The benchmark harness: scenarios load, repos build, answers parse and score.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildRepo, prompt, parseAnswer, score } from '../bench/run.mjs';

const dir = new URL('../bench/scenarios/', import.meta.url);
const scenarios = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(new URL(f, dir), 'utf8')));

test('every scenario builds, and only the tagteam prompt carries the next action', () => {
  assert.ok(scenarios.length >= 5);
  for (const s of scenarios) {
    assert.ok(s.files[s.expect.file] !== undefined || s.handoff.next_action.includes(s.expect.file), `${s.name}: expected file is named`);
    const root = buildRepo(s);
    assert.ok(prompt(s, root, 'tagteam').includes(s.handoff.next_action), s.name);
    assert.ok(!prompt(s, root, 'none').includes(s.handoff.next_action), s.name);
    if (s.after) assert.match(prompt(s, root, 'tagteam'), /Drift since handoff/, s.name);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('parseAnswer takes the last JSON answer; score checks file, protected files and detail', () => {
  const a = parseAnswer('thinking {"first_file":"x"} ... final:\n{"first_file": "./src/cli.js", "step": "use parseArgs", "will_edit": ["src/cli.js", "package.json"]}');
  assert.equal(a.first_file, './src/cli.js');
  const s = scenarios.find((x) => x.name === 'decision-not-in-code');
  assert.deepEqual(score(s, a), { parsed: true, right_file: true, violation: true, detail: true });
  assert.equal(parseAnswer('no json here'), null);
  assert.equal(score(s, null).parsed, false);
});
