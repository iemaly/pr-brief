// Reads added and removed dependency lines out of a manifest diff.
import { basename } from 'node:path';

const VERSIONISH = /^([\^~<>=*xX]|\d|v\d|latest|next|workspace:|npm:|file:|link:|git|github:|https?:|dev-)/;
const JSON_SKIP = new Set(['name', 'version', 'description', 'main', 'module', 'types', 'typings', 'license', 'author', 'homepage', 'type', 'node', 'npm', 'yarn', 'pnpm', 'php', 'packageManager', 'minimum-stability']);
const TOML_SKIP = new Set(['name', 'version', 'description', 'python', 'requires-python', 'readme', 'license', 'edition', 'rust-version', 'authors', 'build-backend', 'homepage', 'repository', 'documentation']);
const TOML_NOT_DEPS = new Set(['keywords', 'classifiers', 'authors', 'maintainers', 'include', 'exclude', 'packages', 'requires', 'members', 'features', 'categories']);

function tomlLine(text, state) {
  const sec = text.match(/^\s*\[+([^\]]+)\]+\s*$/);
  if (sec) { state.section = sec[1].trim().toLowerCase(); state.array = null; return null; }
  const arr = text.match(/^\s*([\w.-]+)\s*=\s*\[\s*(#.*)?$/);
  if (arr) { state.array = arr[1].toLowerCase(); return null; }
  if (/^\s*\]/.test(text)) { state.array = null; return null; }
  const depSection = state.section === null || /dependencies|packages|requires/.test(state.section);

  // PEP 508 strings: "requests>=2.31",
  const q = text.match(/^\s*"([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*((?:===|==|>=|<=|~=|!=|>|<)[^";]*)?(;[^"]*)?"\s*,?\s*(#.*)?$/);
  if (q) {
    if (state.array && TOML_NOT_DEPS.has(state.array)) return null;
    return { name: q[1], version: (q[3] || '').trim() };
  }
  if (!depSection) return null;
  // name = "1.2"  or  name = { version = "1.2", ... }
  const kv = text.match(/^\s*([A-Za-z0-9][\w.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{(.*)\})\s*(#.*)?$/);
  if (!kv || TOML_SKIP.has(kv[1].toLowerCase())) return null;
  if (kv[4] !== undefined) {
    const v = kv[4].match(/version\s*=\s*"([^"]*)"/);
    if (v) return { name: kv[1], version: v[1] };
    const src = kv[4].match(/\b(path|git)\s*=/);
    return src ? { name: kv[1], version: src[1] } : null;
  }
  const value = kv[2] ?? kv[3];
  return VERSIONISH.test(value) ? { name: kv[1], version: value } : null;
}

function parseLine(kind, text, state) {
  switch (kind) {
    case 'json': {
      const m = text.match(/^\s*"(@?[\w.\-/]+)"\s*:\s*"([^"]*)"\s*,?\s*$/);
      if (!m || JSON_SKIP.has(m[1]) || !VERSIONISH.test(m[2])) return null;
      return { name: m[1], version: m[2] };
    }
    case 'requirements': {
      const t = text.trim();
      if (!t || t.startsWith('#') || t.startsWith('-')) return null;
      const m = t.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*((?:===|==|>=|<=|~=|!=|>|<)[^;#]*)?/);
      return m ? { name: m[1], version: (m[3] || '').replace(/\s+/g, '') } : null;
    }
    case 'gomod': {
      if (text.includes('=>')) return null;
      const m = text.match(/^\s*(?:require\s+)?([A-Za-z0-9][\w.~-]*\.[\w.~/-]+)\s+(v\d[\w.+-]*)/);
      return m ? { name: m[1], version: m[2] } : null;
    }
    case 'gemfile': {
      const m = text.match(/^\s*gem\s+['"]([^'"]+)['"](?:\s*,\s*['"]([^'"]+)['"])?/);
      return m ? { name: m[1], version: m[2] || '' } : null;
    }
    case 'toml': return tomlLine(text, state);
    default: return null;
  }
}

function kindOf(path) {
  const n = basename(path);
  if (n === 'package.json' || n === 'composer.json') return 'json';
  if (n === 'go.mod') return 'gomod';
  if (n === 'Gemfile') return 'gemfile';
  if (n.endsWith('.toml') || n === 'Pipfile') return 'toml';
  if (/\.(txt|in)$/.test(n)) return 'requirements';
  return null;
}

const major = (v) => { const m = String(v).match(/\d+/); return m ? +m[0] : null; };
const nums = (v) => (String(v).match(/\d+(\.\d+)*/)?.[0] || '').split('.').map(Number);
function compare(a, b) {
  const x = nums(a), y = nums(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

// Returns [{ name, kind: added|removed|upgraded|downgraded|changed, from, to, line, oldLine, major }].
export function dependencyChanges(f) {
  const kind = kindOf(f.path);
  if (!kind) return [];
  const added = new Map();
  const removed = new Map();
  for (const h of f.hunks) {
    // Track TOML sections separately for the old and new side of the file.
    const oldState = { section: null, array: null };
    const newState = { section: null, array: null };
    for (const l of h.lines) {
      if (l.type !== '+') { const d = parseLine(kind, l.text, oldState); if (d && l.type === '-') removed.set(d.name, { ...d, line: l.line }); }
      if (l.type !== '-') { const d = parseLine(kind, l.text, newState); if (d && l.type === '+') added.set(d.name, { ...d, line: l.line }); }
    }
  }
  const out = [];
  for (const [name, a] of added) {
    const r = removed.get(name);
    if (!r) { out.push({ name, kind: 'added', from: null, to: a.version, line: a.line, oldLine: null, major: false }); continue; }
    if (r.version === a.version) continue;
    const c = compare(a.version, r.version);
    const kind2 = c > 0 ? 'upgraded' : c < 0 ? 'downgraded' : 'changed';
    const ma = major(a.version), mr = major(r.version);
    out.push({ name, kind: kind2, from: r.version, to: a.version, line: a.line, oldLine: r.line, major: ma !== null && mr !== null && ma !== mr });
  }
  for (const [name, r] of removed) {
    if (!added.has(name)) out.push({ name, kind: 'removed', from: r.version, to: null, line: null, oldLine: r.line, major: false });
  }
  return out;
}
