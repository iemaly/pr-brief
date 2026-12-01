// Risk flags: the lines a reviewer should not miss. Plain pattern matching on the diff.
import { extname, basename } from 'node:path';
import { NOISE } from './classify.js';
import { dependencyChanges } from './deps.js';

export const LIMITS = { largeFile: 400, bigHunk: 150, bigFunction: 80, perFile: 3 };
export const SEVERITY = { high: 3, medium: 2, low: 1 };

const JS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.vue', '.svelte', '.astro']);
const PHP = new Set(['.php']);
const PY = new Set(['.py']);
const RB = new Set(['.rb', '.erb', '.rake']);
const SHELLISH = /\.(sh|bash|zsh|ya?ml)$|(^|\/)(Makefile|Dockerfile[^/]*|Jenkinsfile|package\.json|composer\.json)$/;

const isComment = (t) => /^\s*(\/\/|#|\/\*|\*|<!--|--)/.test(t);

// Path words that mean auth or security. Paths are split on / _ . - and camelCase.
const AUTH_WORDS = new Set([
  'auth', 'authn', 'authz', 'authenticate', 'authentication', 'authorize', 'authorization', 'login', 'logout',
  'signin', 'signup', 'password', 'passwords', 'permission', 'permissions', 'policy', 'policies', 'guard', 'guards',
  'acl', 'rbac', 'crypto', 'cipher', 'encrypt', 'encryption', 'token', 'jwt', 'oauth', 'saml', 'sso',
  'session', 'sessions', 'middleware', 'middlewares', 'security', 'csrf', 'cors', 'secret', 'secrets', 'credentials',
]);

export function authWord(path) {
  if (/(^|\/)\.env(\.[^/]*)?$/.test(path)) return '.env';
  const words = path.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[\s/_.\-]+/);
  return words.find((w) => AUTH_WORDS.has(w)) || null;
}

const SECRETS = [
  ['AWS access key', /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['GitHub token', /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/],
  ['Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ['private key', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ['Stripe live key', /\b[sr]k_live_[A-Za-z0-9]{16,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['API key', /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
];
const CREDENTIAL = /(?:password|passwd|pwd|secret|api[_-]?key|apikey|access[_-]?key|auth[_-]?token|client[_-]?secret|private[_-]?key)[\w-]*["']?\s*(?:=>|:=|[:=])\s*["']([^"'\s]{8,})["']/i;
const ENV_CREDENTIAL = /^\s*(?:export\s+)?[A-Z0-9_]*(?:PASSWORD|SECRET|_KEY|TOKEN)[A-Z0-9_]*\s*=\s*["']?([^\s"'#]{8,})/;
const PLACEHOLDER = /^(\$|\{\{|<|%|process\.env|env\(|getenv|os\.environ|x{3,}|\*{3,}|changeme|change_me|your[_-]|example|dummy|placeholder|secret$|password$|null$|none$|todo)/i;

function secretKind(text, path) {
  for (const [name, re] of SECRETS) if (re.test(text)) return name;
  const m = text.match(CREDENTIAL) || (/(^|\/)\.env/.test(path) ? text.match(ENV_CREDENTIAL) : null);
  if (m && !PLACEHOLDER.test(m[1]) && !/example|sample/i.test(m[1])) return 'hard-coded credential';
  return null;
}

function debugCall(text, ext) {
  if (isComment(text)) return null;
  let m;
  if (JS.has(ext)) {
    if ((m = text.match(/\bconsole\.(log|debug|trace|dir|table)\s*\(/))) return `console.${m[1]}`;
    if (/^\s*debugger\s*;?\s*$/.test(text)) return 'debugger';
  }
  if (PHP.has(ext) && (m = text.match(/(?<![\w>$:])(dd|dump|var_dump|print_r|var_export|ray)\s*\(/))) return `${m[1]}()`;
  if (PY.has(ext)) {
    if (/^\s*print\s*\(/.test(text)) return 'print()';
    if ((m = text.match(/\b(breakpoint\(\)|pdb\.set_trace\(\)|ipdb\.set_trace\(\))/))) return m[1];
  }
  if (RB.has(ext) && (m = text.match(/\b(binding\.pry|binding\.irb|byebug)\b/))) return m[1];
  return null;
}

const SKIP = /\b(?:it|test|describe|context|suite)\.(?:skip|todo)\s*\(|(?<![\w.$])(?:xit|xtest|xdescribe|xcontext)\s*\(|@pytest\.mark\.skip|@unittest\.skip|\bpytest\.skip\(|@skip\b|@Disabled\b|@Ignore\b|\bmarkTest(?:Skipped|Incomplete)\s*\(|->skip\s*\(|\bt\.Skip(?:Now|f)?\(|#\[ignore\]/;
const FOCUS = /\b(?:it|test|describe|context)\.only\s*\(|(?<![\w.$])(?:fit|fdescribe)\s*\(/;
const TEST_DECL = /(?<![\w.$])(?:it|test)\s*\(\s*['"`]|^\s*(?:async\s+)?def\s+test_|function\s+test\w*\s*\(|\bfunc\s+Test\w+\s*\(|@Test\b|^\s*(?:it|test|scenario)\s+['"]/;
const HANDLER = /\bcatch\s*[({]|^\s*except\b|\brescue\b|\.catch\s*\(|\brecover\s*\(\s*\)/;
const SILENCED = /\|\|\s*(?:true|:)(?![\w])|^\s*set\s+\+e\b|continue-on-error:\s*true/;
const DROP = /\bdrop\s+(?:table|column|index|constraint|database|schema|view)\b|\btruncate\b|\bdrop(?:Column|IfExists|Table|Index|Foreign|Constraint|Columns)\s*\(|\bremove_(?:column|index|reference)\b|\bdrop_(?:table|column|constraint|index)\b|\bop\.drop_\w+|\bremoveColumn\s*\(|\bdeleteColumn\s*\(/i;
const TODO = /\b(TODO|FIXME|HACK|XXX)\b/;

function functionName(text) {
  const res = [
    /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([\w$]+)/,
    /^\s*(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[\w$]+)\s*(?::[^=]+)?=>/,
    /^\s*(?:(?:public|private|protected|static|final|abstract|async|override)\s+)*function\s+(\w+)\s*\(/,
    /^\s*(?:async\s+)?def\s+([\w?!.]+)/,
    /^func\s+(?:\([^)]*\)\s*)?(\w+)\s*\(/,
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+(\w+)/,
    /^\s*(?:\w+\s+)*fun\s+(\w+)\s*\(/,
    /^\s*(?:(?:public|private|protected|static|async|get|set)\s+)*(?!(?:if|for|while|switch|catch|return|function|else)\b)([\w$]+)\s*\([^)]*\)\s*(?::\s*[^{=]+)?\{\s*$/,
  ];
  for (const re of res) { const m = text.match(re); if (m) return m[1]; }
  return null;
}

const indent = (t) => t.match(/^\s*/)[0].length;

function bigFunctions(f) {
  const out = [];
  for (const h of f.hunks) {
    const ls = h.lines;
    for (let i = 0; i < ls.length; i++) {
      if (ls[i].type !== '+') continue;
      const name = functionName(ls[i].text);
      if (!name) continue;
      const ind = indent(ls[i].text);
      let j = i + 1;
      while (j < ls.length && ls[j].type === '+') {
        const t = ls[j].text;
        if (t.trim() && indent(t) <= ind && functionName(t)) break;
        j++;
      }
      if (j - i >= LIMITS.bigFunction) out.push({ name, line: ls[i].line, size: j - i });
      i = j - 1;
    }
  }
  return out;
}

const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

export function findFlags(files) {
  const flags = [];
  const add = (severity, id, f, line, message, oldLine = null) => flags.push({ severity, id, file: f ? f.path : null, line: line ?? null, oldLine, message });

  for (const f of files) {
    const cat = f.category;
    const ext = extname(f.path).toLowerCase();
    const lines = f.hunks.flatMap((h) => h.lines);
    const added = lines.filter((l) => l.type === '+');
    const removed = lines.filter((l) => l.type === '-');
    const firstLine = added[0]?.line ?? null;

    // Permission changes apply to every file, noise or not.
    if (f.newMode === '100755' && f.oldMode === '100644') add('medium', 'mode', f, null, 'made executable (chmod +x)');
    else if (f.newMode && f.oldMode && f.newMode !== f.oldMode) add('low', 'mode', f, null, `file mode changed ${f.oldMode} → ${f.newMode}`);
    else if (f.status === 'A' && f.newMode === '100755') add('low', 'mode', f, null, 'new executable file');

    if (NOISE.has(cat)) continue;

    if (cat === 'manifest') {
      for (const d of dependencyChanges(f)) {
        if (d.kind === 'added') add('medium', 'dependency-added', f, d.line, `new dependency ${d.name}${d.to ? ` ${d.to}` : ''}`);
        else if (d.kind === 'removed') add('low', 'dependency-removed', f, null, `removed dependency ${d.name}${d.from ? ` ${d.from}` : ''}`, d.oldLine);
        else add(d.major ? 'medium' : 'low', 'dependency-changed', f, d.line, `${d.name} ${d.kind} ${d.from || '(any)'} → ${d.to || '(any)'}${d.major ? ' (major)' : ''}`);
      }
    }

    if (cat === 'migration') {
      const drops = added.filter((l) => !isComment(l.text) && DROP.test(l.text));
      for (const l of drops.slice(0, LIMITS.perFile)) add('high', 'migration-drop', f, l.line, `destructive schema change: ${l.text.trim().slice(0, 70)}`);
      if (!drops.length && f.status !== 'D') add('medium', 'migration', f, firstLine, f.status === 'A' ? 'new database migration' : 'database migration changed');
      if (f.status === 'D') add('medium', 'migration', f, null, 'database migration deleted');
    }

    const word = ['test', 'docs'].includes(cat) ? null : authWord(f.path);
    if (word) {
      const verb = { A: 'new', D: 'deleted', R: 'renamed' }[f.status] || 'changed';
      add('high', 'auth', f, firstLine, `${verb} auth/security-sensitive file ("${word}")`, firstLine === null ? removed[0]?.line ?? null : null);
    }

    if (cat === 'ci') add('medium', 'ci', f, firstLine, f.status === 'A' ? 'new CI workflow' : f.status === 'D' ? 'CI workflow deleted' : 'CI workflow changed');

    if (cat === 'test') {
      const gone = removed.filter((l) => TEST_DECL.test(l.text)).length;
      const came = added.filter((l) => TEST_DECL.test(l.text)).length;
      if (f.status === 'D') add('high', 'test-deleted', f, null, `test file deleted${gone ? ` (${plural(gone, 'test')})` : ''}`);
      else if (gone > came) add('medium', 'tests-removed', f, null, `${plural(gone - came, 'test')} removed`, removed.find((l) => TEST_DECL.test(l.text))?.line);
    }

    if (cat === 'test' || cat === 'source') {
      for (const l of added.filter((x) => SKIP.test(x.text)).slice(0, LIMITS.perFile)) add('medium', 'test-skipped', f, l.line, `test skipped: ${l.text.trim().slice(0, 60)}`);
      for (const l of added.filter((x) => FOCUS.test(x.text)).slice(0, LIMITS.perFile)) add('medium', 'test-focused', f, l.line, `focused test (.only) stops the rest from running`);
    }

    let secrets = 0;
    for (const l of added) {
      const kind = secretKind(l.text, f.path);
      if (kind && secrets++ < LIMITS.perFile) add(cat === 'test' || cat === 'docs' ? 'medium' : 'high', 'secret', f, l.line, `possible secret added (${kind})`);
    }

    if (cat === 'source') {
      for (const l of added.map((x) => ({ ...x, what: debugCall(x.text, ext) })).filter((x) => x.what).slice(0, LIMITS.perFile)) {
        add('medium', 'debug', f, l.line, `debug leftover: ${l.what}`);
      }
      const lost = removed.filter((l) => HANDLER.test(l.text));
      const kept = added.filter((l) => HANDLER.test(l.text)).length;
      if (lost.length > kept) add('medium', 'error-handling', f, null, `error handling removed (${plural(lost.length - kept, 'catch/except block')})`, lost[0].line);
      for (const fn of bigFunctions(f)) add('low', 'big-function', f, fn.line, `new function ${fn.name}() is ${fn.size} lines`);
    }

    if (cat !== 'docs' && (SHELLISH.test(f.path) || cat === 'ci' || basename(f.path) === 'package.json')) {
      const l = added.find((x) => SILENCED.test(x.text));
      if (l) add('medium', 'error-handling', f, l.line, `failure silenced: ${l.text.trim().slice(0, 60)}`);
    }

    if (cat !== 'docs') {
      const todos = added.filter((l) => TODO.test(l.text));
      if (todos.length) add('low', 'todo', f, todos[0].line, `${plural(todos.length, todos[0].text.match(TODO)[1])} added${todos.length > 1 ? ' (TODO/FIXME/HACK)' : ''}`);
    }

    const changed = f.additions + f.deletions;
    if (changed >= LIMITS.largeFile) add('medium', 'large-file', f, null, f.status === 'A' ? `large new file (${f.additions} lines)` : `large change (+${f.additions} −${f.deletions})`);
    else if (f.status !== 'A') {
      for (const h of f.hunks) {
        const n = h.lines.filter((l) => l.type !== ' ').length;
        if (n >= LIMITS.bigHunk) { add('low', 'big-hunk', f, h.newStart, `${n} lines changed in one hunk`); break; }
      }
    }
  }

  const src = files.filter((f) => f.category === 'source' && f.status !== 'D' && f.additions > 0);
  if (src.length && !files.some((f) => f.category === 'test')) {
    add('medium', 'untested', null, null, `${plural(src.length, 'source file')} changed, no test changed`);
  }

  return flags
    .map((x, i) => ({ ...x, i }))
    .sort((a, b) => SEVERITY[b.severity] - SEVERITY[a.severity] || a.i - b.i)
    .map(({ i, ...x }) => x);
}
