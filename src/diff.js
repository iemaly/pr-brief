// Parses `git diff` output into files, hunks and changed lines with line numbers.

// Undo git's C-style quoting of unusual paths ("a/caf\303\251.txt").
function unquote(s) {
  if (!s.startsWith('"')) return s;
  const bytes = [];
  for (let i = 1; i < s.length - 1; i++) {
    const ch = s[i];
    if (ch !== '\\') { bytes.push(...Buffer.from(ch)); continue; }
    const n = s[++i];
    if (/[0-7]/.test(n)) { bytes.push(parseInt(s.slice(i, i + 3), 8)); i += 2; continue; }
    bytes.push(({ n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 })[n] ?? n.charCodeAt(0));
  }
  return Buffer.from(bytes).toString('utf8');
}

const strip = (p) => p.replace(/^[ab]\//, '');

// "a/x b/y" -> ['x', 'y'], handling spaces and quoted names.
export function splitGitPaths(s) {
  if (s.startsWith('"')) {
    const end = s.indexOf('" ', 1);
    const a = s.slice(0, end + 1);
    return [strip(unquote(a)), strip(unquote(s.slice(end + 2)))];
  }
  if (s.endsWith('"')) {
    const start = s.lastIndexOf(' "');
    return [strip(s.slice(0, start)), strip(unquote(s.slice(start + 1)))];
  }
  const len = (s.length - 5) / 2; // same path on both sides: "a/P b/P"
  if (Number.isInteger(len) && s.slice(2, 2 + len) === s.slice(5 + len)) return [s.slice(2, 2 + len), s.slice(5 + len)];
  const i = s.indexOf(' b/');
  return [strip(s.slice(0, i)), strip(s.slice(i + 1))];
}

const newFile = () => ({
  path: null, oldPath: null, status: 'M', binary: false, oldMode: null, newMode: null,
  similarity: null, additions: 0, deletions: 0, hunks: [],
});

export function parsePatch(text) {
  const files = [];
  let f = null;
  let h = null;
  let oldLeft = 0;
  let newLeft = 0;
  let oldLn = 0;
  let newLn = 0;
  for (const raw of text.split('\n')) {
    const l = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (h && (oldLeft > 0 || newLeft > 0)) {
      const ch = l[0];
      if (ch === '+') { h.lines.push({ type: '+', text: l.slice(1), line: newLn++ }); newLeft--; f.additions++; continue; }
      if (ch === '-') { h.lines.push({ type: '-', text: l.slice(1), line: oldLn++ }); oldLeft--; f.deletions++; continue; }
      if (ch === '\\') continue;
      if (ch === ' ' || l === '') { h.lines.push({ type: ' ', text: l.slice(1), line: newLn++, oldLine: oldLn++ }); oldLeft--; newLeft--; continue; }
      h = null;
    }
    if (l.startsWith('\\')) continue;
    if (l.startsWith('diff --git ')) {
      f = newFile();
      [f.oldPath, f.path] = splitGitPaths(l.slice(11));
      files.push(f);
      h = null;
      continue;
    }
    if (!f) continue;
    let m;
    if ((m = l.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/))) {
      oldLn = +m[1]; newLn = +m[3];
      oldLeft = m[2] === undefined ? 1 : +m[2];
      newLeft = m[4] === undefined ? 1 : +m[4];
      h = { oldStart: oldLn, newStart: newLn, lines: [] };
      f.hunks.push(h);
    } else if ((m = l.match(/^new file mode (\d+)/))) { f.status = 'A'; f.newMode = m[1]; }
    else if ((m = l.match(/^deleted file mode (\d+)/))) { f.status = 'D'; f.oldMode = m[1]; }
    else if ((m = l.match(/^old mode (\d+)/))) f.oldMode = m[1];
    else if ((m = l.match(/^new mode (\d+)/))) f.newMode = m[1];
    else if ((m = l.match(/^similarity index (\d+)%/))) f.similarity = +m[1];
    else if (l.startsWith('rename from ')) { f.status = 'R'; f.oldPath = unquote(l.slice(12)); }
    else if (l.startsWith('rename to ')) { f.status = 'R'; f.path = unquote(l.slice(10)); }
    else if (l.startsWith('copy from ')) { f.status = 'C'; f.oldPath = unquote(l.slice(10)); }
    else if (l.startsWith('copy to ')) { f.status = 'C'; f.path = unquote(l.slice(8)); }
    else if (l.startsWith('Binary files ') || l === 'GIT binary patch') f.binary = true;
    else if (l.startsWith('--- ')) {
      const p = l.slice(4).replace(/\t$/, '');
      if (p === '/dev/null') f.status = 'A'; else f.oldPath = strip(unquote(p));
    } else if (l.startsWith('+++ ')) {
      const p = l.slice(4).replace(/\t$/, '');
      if (p === '/dev/null') f.status = 'D'; else f.path = strip(unquote(p));
    }
  }
  for (const x of files) if (x.status !== 'R' && x.status !== 'C') x.oldPath = x.status === 'A' ? null : x.oldPath ?? x.path;
  return files;
}

// `git diff --numstat -z`: "A\tD\tpath\0" or, for renames, "A\tD\t\0old\0new\0".
export function parseNumstatZ(s) {
  const parts = s.split('\0');
  const out = new Map();
  for (let i = 0; i < parts.length; i++) {
    const m = parts[i].replace(/^\n/, '').match(/^(-|\d+)\t(-|\d+)\t([\s\S]*)$/);
    if (!m) continue;
    let path = m[3];
    let oldPath = null;
    if (path === '') { oldPath = parts[i + 1]; path = parts[i + 2]; i += 2; }
    out.set(path, { additions: m[1] === '-' ? 0 : +m[1], deletions: m[2] === '-' ? 0 : +m[2], binary: m[1] === '-', oldPath });
  }
  return out;
}

// `git diff --name-status -z`: "M\0path\0" or "R100\0old\0new\0".
export function parseNameStatusZ(s) {
  const parts = s.split('\0');
  const out = new Map();
  for (let i = 0; i < parts.length; i++) {
    const st = parts[i].replace(/^\n/, '');
    if (!/^[A-Z]\d*$/.test(st)) continue;
    if (st[0] === 'R' || st[0] === 'C') {
      out.set(parts[i + 2], { status: st[0], similarity: Number(st.slice(1)) || null, oldPath: parts[i + 1] });
      i += 2;
    } else {
      out.set(parts[i + 1], { status: st[0] === 'T' ? 'M' : st[0] });
      i += 1;
    }
  }
  return out;
}
