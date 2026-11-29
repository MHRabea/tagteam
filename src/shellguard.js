// Which files a shell command writes to, for the guard's Bash hook.
// This is a best-effort reading of common write forms (redirections, sed -i, rm, mv, cp, tee, git restore,
// PowerShell's Set-Content and friends), not a shell interpreter. Commands it cannot see into (a script, a
// python -c one-liner, variables) are not blocked here; `tagteam status`, `check` and the GitHub Action still
// catch the result.
import path from 'node:path';

const SEPARATORS = new Set([';', '&&', '||', '|', '&', '\n']);
const REDIRECTS = /^(?:\d?>>?|&>>?|>\||\d?>\|)$/;
const NULL_SINKS = new Set(['/dev/null', 'nul', '$null', '/dev/stdout', '/dev/stderr']);

// Split a command line into words and operators, honouring quotes and backslash escapes.
export function tokenize(command) {
  const out = [];
  let word = null;
  const push = () => {
    if (word !== null) out.push(word);
    word = null;
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (ch === "'" || ch === '"') {
      const end = command.indexOf(ch, i + 1);
      word = (word ?? '') + command.slice(i + 1, end === -1 ? command.length : end);
      i = end === -1 ? command.length : end;
    } else if (ch === '\\' && /[\s'"$`\\;&|<>()]/.test(command[i + 1] ?? '') && command[i + 1] !== '\n') {
      // An escape only before a shell-special character; otherwise a literal backslash (src\payments on Windows).
      word = (word ?? '') + command[++i];
    } else if (ch === '<') {
      push();
      const op = command.startsWith('<<<', i) ? '<<<' : command.startsWith('<<', i) ? '<<' : '<';
      out.push(op);
      i += op.length - 1;
    } else if (ch === '\n' || ch === ';') {
      push();
      out.push(ch);
    } else if (/\s/.test(ch)) {
      push();
    } else if (ch === '&' || ch === '|') {
      const two = command.slice(i, i + 2);
      if (two === '&&' || two === '||') {
        push();
        out.push(two);
        i++;
      } else if (ch === '&' && command[i + 1] === '>') {
        push();
        const op = command[i + 2] === '>' ? '&>>' : '&>';
        out.push(op);
        i += op.length - 1;
      } else if (ch === '|' && word === null && out.at(-1) && /^\d?>$/.test(out.at(-1))) {
        out[out.length - 1] += '|';
      } else {
        push();
        out.push(ch);
      }
    } else if (ch === '>') {
      // "2>" and "1>>": a lone digit right before > belongs to the operator.
      const fd = word !== null && /^\d$/.test(word) ? word : '';
      if (fd) word = null;
      push();
      const op = fd + (command[i + 1] === '>' ? '>>' : '>');
      out.push(op);
      i += command[i + 1] === '>' ? 1 : 0;
    } else {
      word = (word ?? '') + ch;
    }
  }
  push();
  return out;
}

const isOption = (w) => /^-/.test(w) && w !== '-';
const PREFIXES = new Set(['sudo', 'doas', 'env', 'command', 'nohup', 'time', 'nice', 'exec', 'builtin', 'stdbuf']);

// Options that take a separate value, per command: their value is not a file to write.
const VALUE_OPTS = {
  sed: new Set(['-e', '-f', '--expression', '--file', '-l', '--line-length']),
  perl: new Set(['-e', '-E', '-M', '-I']),
  truncate: new Set(['-s', '--size', '-r', '--reference']),
  shred: new Set(['-n', '--iterations', '-s', '--size']),
  cp: new Set(['-t', '--target-directory', '-S', '--suffix']),
  mv: new Set(['-t', '--target-directory', '-S', '--suffix']),
  install: new Set(['-t', '--target-directory', '-m', '--mode', '-o', '--owner', '-g', '--group', '-S', '--suffix']),
  ln: new Set(['-t', '--target-directory', '-S', '--suffix']),
  tee: new Set([]),
};

function operands(name, words) {
  const values = VALUE_OPTS[name] ?? new Set();
  const args = [];
  let target = null;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === '--') {
      args.push(...words.slice(i + 1));
      break;
    }
    if (isOption(w)) {
      const [flag, inline] = w.split('=', 2);
      if ((flag === '-t' || flag === '--target-directory') && (inline || words[i + 1])) target = inline ?? words[++i];
      else if (values.has(flag) && inline === undefined) i++;
      continue;
    }
    if (w !== '') args.push(w); // BSD `sed -i ''` passes an empty backup suffix
  }
  return { args, target };
}

// cp/mv/install/ln: the destination, and the file each source lands as when the destination is a folder.
function destinations(args, target) {
  if (target) return [target, ...args.map((a) => path.posix.join(target, path.basename(a)))];
  if (args.length < 2) return [];
  const dest = args.at(-1);
  return [dest, ...args.slice(0, -1).map((a) => path.posix.join(dest, path.basename(a)))];
}

const PS_WRITERS = new Set(['set-content', 'add-content', 'clear-content', 'out-file', 'remove-item', 'new-item', 'move-item', 'copy-item', 'rename-item', 'sc', 'ac', 'ni', 'del', 'erase', 'ri', 'move', 'mi', 'copy', 'cpi', 'ren', 'rni']);
const PS_PATH_PARAMS = new Set(['-path', '-literalpath', '-filepath', '-destination', '-newname', '-lp', '-pspath']);
const PS_VALUE_PARAMS = new Set(['-value', '-encoding', '-itemtype', '-type', '-filter', '-include', '-exclude', '-name', '-width', '-delimiter', '-stream']);

function powershellTargets(name, words) {
  const out = [];
  const positional = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const lower = w.toLowerCase();
    if (/^-/.test(w)) {
      const [flag, inline] = lower.split(':', 2);
      if (PS_PATH_PARAMS.has(flag)) {
        const v = inline !== undefined ? w.slice(w.indexOf(':') + 1) : words[++i];
        if (v) out.push(...v.split(','));
      } else if (PS_VALUE_PARAMS.has(flag) && inline === undefined) i++;
      continue;
    }
    positional.push(w);
  }
  // Set-Content/Add-Content take the path first and the value second; the rest take paths only.
  if (['set-content', 'add-content', 'sc', 'ac'].includes(name)) out.push(...positional.slice(0, 1));
  else if (['move-item', 'copy-item', 'rename-item', 'move', 'mi', 'copy', 'cpi', 'ren', 'rni'].includes(name)) out.push(...positional.slice(0, 2));
  else out.push(...positional);
  return out;
}

function gitTargets(words) {
  const sub = words.find((w) => !isOption(w));
  const rest = words.slice(words.indexOf(sub) + 1);
  const dashdash = rest.indexOf('--');
  if (sub === 'checkout') return dashdash === -1 ? [] : rest.slice(dashdash + 1);
  if (sub === 'restore' || sub === 'rm' || sub === 'mv') return (dashdash === -1 ? rest : rest.slice(dashdash + 1)).filter((w) => !isOption(w) && !w.startsWith('--source'));
  return [];
}

// Files one simple command (no separators) writes to.
function commandTargets(words) {
  let i = 0;
  while (i < words.length && (PREFIXES.has(words[i]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]))) i++;
  const [raw, ...rest] = words.slice(i);
  if (!raw) return [];
  const name = path.basename(raw).toLowerCase().replace(/\.exe$/, '');
  switch (name) {
    case 'sed':
    case 'perl': {
      if (!rest.some((w) => /^(-i|--in-place)/.test(w) || (name === 'perl' && /^-\w*i/.test(w)))) return [];
      const { args } = operands(name, rest);
      const hasScriptOpt = rest.some((w) => w === '-e' || w === '-f' || w === '-E' || w.startsWith('--expression') || w.startsWith('--file'));
      return hasScriptOpt ? args : args.slice(1);
    }
    case 'rm':
    case 'rmdir':
    case 'unlink':
    case 'touch':
    case 'truncate':
    case 'shred':
    case 'tee':
      return operands(name, rest).args;
    case 'mv':
    case 'cp':
    case 'install':
    case 'ln': {
      const { args, target } = operands(name, rest);
      return name === 'mv' ? [...args.slice(0, target ? args.length : -1), ...destinations(args, target)] : destinations(args, target);
    }
    case 'dd':
      return rest.filter((w) => w.startsWith('of=')).map((w) => w.slice(3));
    case 'git':
      return gitTargets(rest);
    default:
      return PS_WRITERS.has(name) ? powershellTargets(name, rest) : [];
  }
}

// Every path the command writes, with the folder it is written from (cd is followed between commands).
export function shellWriteTargets(command, cwd = '.') {
  // A heredoc body is data, not commands: keep the line that opens it, drop the body.
  const text = String(command ?? '').replace(/<<-?[ \t]*(['"]?)([\w.-]+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, '<< $2$3');
  const tokens = tokenize(text);
  const found = [];
  let dir = cwd;
  let words = [];
  const flush = () => {
    if (words[0] === 'cd' || words[0] === 'Set-Location' || words[0] === 'pushd') {
      const to = words.slice(1).find((w) => !isOption(w));
      if (to) dir = path.resolve(dir, to);
    } else {
      for (const t of commandTargets(words)) found.push({ path: t, cwd: dir });
    }
    words = [];
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (SEPARATORS.has(t)) flush();
    else if (t === '<' || t === '<<' || t === '<<<') i++; // input: what follows is read, not written
    else if (REDIRECTS.test(t)) {
      const file = tokens[i + 1];
      if (file && !SEPARATORS.has(file) && !REDIRECTS.test(file) && !/^&\d$/.test(file) && !NULL_SINKS.has(file.toLowerCase())) found.push({ path: file, cwd: dir });
      i++;
    } else words.push(t);
  }
  flush();
  return found.filter((f) => f.path && !f.path.includes('$(') && f.path !== '-');
}
