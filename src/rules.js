// Duplicate rules. Agents restate the project's rules in their own words when they save a handoff, so exact
// text matching let the same rule pile up (one repo had about 20 copies of three rules). A new rule is a
// duplicate of a saved one when:
// - the text matches, ignoring case, spacing and punctuation (whatever the paths, as before); or
// - both protect the same paths with the same enforcement (the guard then acts the same); or
// - neither has paths and nearly every word of one is in the other (the shorter adds nothing).
// When the new rule is the more detailed one, it replaces the saved one.

const STOP = new Set('a an and are as at be by do for from in into is it its of on or the this to with any all'.split(' '));

const norm = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const words = (t) => new Set(norm(t).split(' ').filter((w) => w && !STOP.has(w)).map((w) => w.replace(/(?<=\w{3})s$/, '')));
const pathKey = (c) => (c.paths ?? []).map((p) => p.trim()).filter(Boolean).sort().join('\n');
const enforce = (c) => c.enforce ?? 'block';

// Share of a's words that are also in b.
function covered(a, b) {
  if (!a.size) return 0;
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n / a.size;
}

// 'same': c says nothing new. 'wider': c covers the saved rule and says more. null: a different rule.
export function compareRule(saved, c) {
  if (norm(saved.text) === norm(c.text)) return 'same'; // same text is the same rule, as before; the first saved wins
  const paths = pathKey(c);
  if (paths !== pathKey(saved) || enforce(saved) !== enforce(c)) return null;
  if (paths) return 'same';
  const a = words(c.text);
  const b = words(saved.text);
  if (Math.min(a.size, b.size) < 3) return null;
  // When each mostly covers the other, the one with more words is the more detailed rule.
  if (covered(b, a) >= 0.8 && a.size > b.size) return 'wider';
  if (covered(a, b) >= 0.8) return 'same';
  if (covered(b, a) >= 0.8) return 'wider';
  return null;
}

// The list with c added, or the list unchanged when c duplicates a saved rule. A wider rule replaces the
// one it covers.
export function mergeRule(list, c) {
  for (let i = 0; i < list.length; i++) {
    const r = compareRule(list[i], c);
    if (r === 'same') return { list, changed: false };
    if (r === 'wider') {
      const next = [...list];
      next[i] = c;
      return { list: next, changed: true };
    }
  }
  return { list: [...list, c], changed: true };
}

// Collapse duplicates already saved, keeping the first rule's position.
export function dedupeRules(list) {
  return list.reduce((acc, c) => mergeRule(acc, c).list, []);
}
