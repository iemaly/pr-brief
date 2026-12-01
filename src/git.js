// Everything that talks to git or gh. Read-only: nothing here changes the repo.
import { execFileSync, spawnSync } from 'node:child_process';
import { parsePatch, parseNumstatZ, parseNameStatusZ } from './diff.js';

const BUF = 512 * 1024 * 1024;

export class UsageError extends Error {}

export function git(args, cwd, input) {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd, encoding: 'utf8', maxBuffer: BUF, input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  });
}

const tryGit = (args, cwd) => {
  try { return git(args, cwd).trim(); } catch { return null; }
};

const DIFF = ['diff', '-M', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '--submodule=short'];

export const BASES = ['origin/main', 'origin/master', 'main', 'master'];

// Default: merge-base of HEAD with the first of BASES that exists.
export function resolveBase(cwd, ref) {
  if (tryGit(['rev-parse', '--is-inside-work-tree'], cwd) !== 'true') throw new UsageError('not inside a git repository');
  if (!tryGit(['rev-parse', '--verify', '--quiet', 'HEAD'], cwd)) throw new UsageError('this repository has no commits yet');
  for (const c of ref ? [ref] : BASES) {
    const sha = tryGit(['rev-parse', '--verify', '--quiet', `${c}^{commit}`], cwd);
    if (!sha) continue;
    const mergeBase = tryGit(['merge-base', 'HEAD', sha], cwd) || sha;
    return { ref: c, sha: mergeBase };
  }
  if (ref) throw new UsageError(`unknown branch or commit: ${ref}`);
  throw new UsageError(`no ${BASES.join(', ')} to compare with. Pass a base: pr-brief <branch>`);
}

export function headInfo(cwd) {
  const sha = tryGit(['rev-parse', 'HEAD'], cwd);
  const name = tryGit(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  return { ref: name && name !== 'HEAD' ? name : sha?.slice(0, 7), sha };
}

// linguist-generated / linguist-vendored from .gitattributes.
export function generatedByAttr(paths, cwd) {
  const out = new Set();
  if (!paths.length) return out;
  try {
    const raw = git(['check-attr', '-z', '--stdin', 'linguist-generated', 'linguist-vendored'], cwd, paths.join('\0') + '\0');
    const p = raw.split('\0');
    for (let i = 0; i + 2 < p.length; i += 3) if (p[i + 2] === 'set' || p[i + 2] === 'true') out.add(p[i]);
  } catch { /* not a repo or old git: path rules still apply */ }
  return out;
}

export function collectGit({ cwd, base, staged }) {
  const range = staged ? ['--cached'] : [base, 'HEAD'];
  const files = parsePatch(git([...DIFF, '--src-prefix=a/', '--dst-prefix=b/', ...range], cwd));
  const num = parseNumstatZ(git([...DIFF, '--numstat', '-z', ...range], cwd));
  const names = parseNameStatusZ(git([...DIFF, '--name-status', '-z', ...range], cwd));
  for (const f of files) {
    const n = num.get(f.path);
    if (n) { f.additions = n.additions; f.deletions = n.deletions; f.binary = f.binary || n.binary; }
    const s = names.get(f.path);
    if (s) {
      f.status = s.status;
      if (s.oldPath) f.oldPath = s.oldPath;
      if (s.similarity) f.similarity = s.similarity;
    }
  }
  return files;
}

export function hasGh() {
  const r = spawnSync('gh', ['--version'], { stdio: 'ignore' });
  return !r.error && r.status === 0;
}

export function collectPr(number, cwd) {
  if (!hasGh()) throw new UsageError('--pr needs the GitHub CLI (gh). Install it from https://cli.github.com or run: pr-brief <base-branch>');
  let patch;
  try {
    patch = execFileSync('gh', ['pr', 'diff', String(number)], { cwd, encoding: 'utf8', maxBuffer: BUF, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    throw new UsageError(`gh pr diff ${number} failed: ${String(e.stderr || e.message).trim()}`);
  }
  let info = null;
  try {
    info = JSON.parse(execFileSync('gh', ['pr', 'view', String(number), '--json', 'number,title,url,baseRefName,headRefName'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch { /* title and branch names are nice to have */ }
  return { files: parsePatch(patch), info };
}
