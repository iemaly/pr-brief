import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { parsePatch, splitGitPaths, parseNumstatZ, parseNameStatusZ } from '../src/diff.js';
import { classify } from '../src/classify.js';
import { dependencyChanges } from '../src/deps.js';
import { authWord } from '../src/flags.js';
import { buildBrief } from '../src/brief.js';

const bin = new URL('../bin/pr-brief.js', import.meta.url).pathname;
const tmp = () => mkdtempSync(join(tmpdir(), 'pr-brief-'));
const env = { ...process.env, NO_COLOR: '1' };
delete env.FORCE_COLOR;

function repo() {
  const dir = tmp();
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' }).toString();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');
  const put = (p, text) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), text); };
  const commit = (msg) => { git('add', '-A'); git('commit', '-q', '-m', msg); };
  return { dir, git, put, commit };
}

const run = (dir, args = [], extraEnv = {}) => spawnSync(process.execPath, [bin, ...args], { cwd: dir, env: { ...env, ...extraEnv }, encoding: 'utf8' });

// ---------- unit: diff parsing ----------

test('parsePatch reads statuses, modes, renames, binaries and line numbers', () => {
  const patch = [
    'diff --git a/src/a.js b/src/a.js',
    'index 1..2 100644',
    '--- a/src/a.js',
    '+++ b/src/a.js',
    '@@ -1,3 +1,4 @@',
    ' const a = 1;',
    '-const b = 2;',
    '+const b = 3;',
    '+console.log(b);',
    ' ',
    'diff --git a/old name.txt b/new name.txt',
    'similarity index 100%',
    'rename from old name.txt',
    'rename to new name.txt',
    'diff --git a/run.sh b/run.sh',
    'old mode 100644',
    'new mode 100755',
    'diff --git a/logo.png b/logo.png',
    'new file mode 100644',
    'Binary files /dev/null and b/logo.png differ',
    'diff --git a/gone.js b/gone.js',
    'deleted file mode 100644',
    '--- a/gone.js',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-x',
    '',
  ].join('\n');
  const [a, r, m, b, d] = parsePatch(patch);
  assert.equal(a.path, 'src/a.js');
  assert.deepEqual([a.additions, a.deletions], [2, 1]);
  assert.deepEqual(a.hunks[0].lines.filter((l) => l.type === '+').map((l) => l.line), [2, 3]);
  assert.equal(a.hunks[0].lines.find((l) => l.type === '-').line, 2);
  assert.deepEqual([r.status, r.oldPath, r.path, r.similarity], ['R', 'old name.txt', 'new name.txt', 100]);
  assert.deepEqual([m.oldMode, m.newMode], ['100644', '100755']);
  assert.deepEqual([b.status, b.binary], ['A', true]);
  assert.deepEqual([d.status, d.path, d.deletions], ['D', 'gone.js', 1]);
});

test('parsePatch treats "--- x" inside a hunk as a removed line, not a header', () => {
  const p = parsePatch('diff --git a/x.md b/x.md\n--- a/x.md\n+++ b/x.md\n@@ -1,2 +1,1 @@\n--- old rule\n keep\n');
  assert.equal(p[0].deletions, 1);
  assert.equal(p[0].hunks[0].lines[0].text, '-- old rule');
});

test('splitGitPaths and -z parsers handle spaces and renames', () => {
  assert.deepEqual(splitGitPaths('a/my file.js b/my file.js'), ['my file.js', 'my file.js']);
  const n = parseNumstatZ('3\t1\tsrc/a.js\0-\t-\tlogo.png\0' + '0\t0\t\0old.js\0new.js\0');
  assert.deepEqual(n.get('src/a.js'), { additions: 3, deletions: 1, binary: false, oldPath: null });
  assert.equal(n.get('logo.png').binary, true);
  assert.equal(n.get('new.js').oldPath, 'old.js');
  const s = parseNameStatusZ('M\0src/a.js\0R100\0old.js\0new.js\0D\0gone.js\0');
  assert.deepEqual(s.get('new.js'), { status: 'R', similarity: 100, oldPath: 'old.js' });
  assert.equal(s.get('gone.js').status, 'D');
});

// ---------- unit: classification ----------

test('classify puts files in the right bucket', () => {
  const f = (path, extra = {}) => classify({ path, status: 'M', additions: 1, deletions: 0, hunks: [], ...extra }).category;
  assert.equal(f('src/app.js'), 'source');
  assert.equal(f('test/app.test.js'), 'test');
  assert.equal(f('src/app.spec.ts'), 'test');
  assert.equal(f('app/tests/UserTest.php'), 'test');
  assert.equal(f('pkg/handler_test.go'), 'test');
  assert.equal(f('README.md'), 'docs');
  assert.equal(f('tsconfig.json'), 'config');
  assert.equal(f('.eslintrc.json'), 'config');
  assert.equal(f('.github/workflows/ci.yml'), 'ci');
  assert.equal(f('package.json'), 'manifest');
  assert.equal(f('requirements-dev.txt'), 'manifest');
  assert.equal(f('package-lock.json'), 'lockfile');
  assert.equal(f('go.sum'), 'lockfile');
  assert.equal(f('public/app.min.js'), 'generated');
  assert.equal(f('src/__snapshots__/x.test.js.snap'), 'generated');
  assert.equal(f('vendor/lib/x.php'), 'generated');
  assert.equal(f('database/migrations/2026_01_01_drop.php'), 'migration');
  assert.equal(f('prisma/schema.prisma'), 'migration');
  assert.equal(f('logo.png', { binary: true }), 'binary');
  assert.equal(f('src/b.js', { status: 'R', additions: 0, deletions: 0 }), 'renamed');
  assert.equal(f('src/b.js', { status: 'R', additions: 2, deletions: 1 }), 'source');
  assert.equal(classify({ path: 'src/api.ts', status: 'M', additions: 1, deletions: 0, hunks: [] }, new Set(['src/api.ts'])).why, 'linguist-generated');
  const header = { newStart: 1, lines: [{ type: '+', text: '// Code generated by protoc. DO NOT EDIT.', line: 1 }] };
  assert.equal(f('src/api.go', { hunks: [header] }), 'generated');
});

test('authWord matches path words, not substrings', () => {
  assert.equal(authWord('app/Http/Controllers/AuthController.php'), 'auth');
  assert.equal(authWord('src/middleware/rateLimit.js'), 'middleware');
  assert.equal(authWord('src/requireSession.ts'), 'session');
  assert.equal(authWord('.env.production'), '.env');
  assert.equal(authWord('src/author.js'), null);
  assert.equal(authWord('src/policyholder.js'), null);
});

// ---------- unit: dependency diffs ----------

const fileFrom = (path, oldText, newText) => {
  const dir = tmp();
  writeFileSync(join(dir, 'a'), oldText);
  writeFileSync(join(dir, 'b'), newText);
  const r = spawnSync('git', ['diff', '--no-index', '--no-color', 'a', 'b'], { cwd: dir, encoding: 'utf8' });
  const [f] = parsePatch(r.stdout);
  return { ...f, path };
};

test('dependencyChanges reads every manifest format', () => {
  const kinds = (f) => dependencyChanges(f).map((d) => `${d.kind}:${d.name}:${d.from ?? ''}>${d.to ?? ''}${d.major ? '!' : ''}`).sort();

  const pj = fileFrom('package.json',
    '{\n  "name": "x",\n  "version": "1.0.0",\n  "scripts": {\n    "test": "node --test"\n  },\n  "dependencies": {\n    "express": "^4.21.0",\n    "left-pad": "1.3.0"\n  }\n}\n',
    '{\n  "name": "x",\n  "version": "1.1.0",\n  "scripts": {\n    "test": "node --test --watch"\n  },\n  "dependencies": {\n    "express": "^5.0.1",\n    "zod": "^3.23.8"\n  }\n}\n');
  assert.deepEqual(kinds(pj), ['added:zod:>^3.23.8', 'removed:left-pad:1.3.0>', 'upgraded:express:^4.21.0>^5.0.1!']);

  const req = fileFrom('requirements.txt', 'django==4.2.1\nrequests>=2.31\n# comment\n', 'django==5.0.3\nrequests>=2.31\nhttpx[http2]>=0.27\n');
  assert.deepEqual(kinds(req), ['added:httpx:>>=0.27', 'upgraded:django:==4.2.1>==5.0.3!']);

  const py = fileFrom('pyproject.toml',
    '[project]\nname = "x"\nversion = "0.1.0"\nkeywords = [\n  "cli",\n]\ndependencies = [\n  "click>=8.1",\n]\n',
    '[project]\nname = "x"\nversion = "0.2.0"\nkeywords = [\n  "cli",\n  "git",\n]\ndependencies = [\n  "click>=8.1",\n  "rich>=13.7",\n]\n');
  assert.deepEqual(kinds(py), ['added:rich:>>=13.7']);

  const cargo = fileFrom('Cargo.toml',
    '[package]\nname = "x"\nedition = "2021"\n\n[dependencies]\nserde = "1.0"\n',
    '[package]\nname = "x"\nedition = "2024"\n\n[dependencies]\nserde = { version = "1.0.210", features = ["derive"] }\ntokio = { version = "1", features = ["full"] }\n');
  assert.deepEqual(kinds(cargo), ['added:tokio:>1', 'upgraded:serde:1.0>1.0.210']);

  const gomod = fileFrom('go.mod',
    'module example.com/x\n\ngo 1.22\n\nrequire (\n\tgithub.com/pkg/errors v0.9.1\n)\n',
    'module example.com/x\n\ngo 1.23\n\nrequire (\n\tgithub.com/pkg/errors v0.9.1\n\tgolang.org/x/sync v0.8.0 // indirect\n)\n');
  assert.deepEqual(kinds(gomod), ['added:golang.org/x/sync:>v0.8.0']);

  const gem = fileFrom('Gemfile', "source 'https://rubygems.org'\ngem 'rails', '~> 7.1'\n", "source 'https://rubygems.org'\ngem 'rails', '~> 8.0'\ngem 'pry'\n");
  assert.deepEqual(kinds(gem), ['added:pry:>', 'upgraded:rails:~> 7.1>~> 8.0!']);

  const composer = fileFrom('composer.json', '{\n  "require": {\n    "php": "^8.2",\n    "laravel/framework": "^11.0"\n  }\n}\n', '{\n  "require": {\n    "php": "^8.3",\n    "laravel/framework": "^12.0"\n  }\n}\n');
  assert.deepEqual(kinds(composer), ['upgraded:laravel/framework:^11.0>^12.0!']);
});

// ---------- end to end on a realistic feature branch ----------

let feature;
const lockfile = (seed, n = 150) => JSON.stringify({
  lockfileVersion: 3,
  packages: Object.fromEntries(Array.from({ length: n }, (_, i) => [`node_modules/p${i}`, { version: `1.${(i * seed) % 17}.0`, integrity: `sha512-${seed}${i}` }])),
}, null, 2) + '\n';

before(() => {
  const r = repo();
  r.put('package.json', JSON.stringify({ name: 'app', version: '1.0.0', dependencies: { express: '^4.21.2' } }, null, 2) + '\n');
  r.put('package-lock.json', lockfile(3));
  r.put('src/app.js', "import express from 'express';\n\nexport const app = express();\n\napp.get('/', async (req, res) => {\n  try {\n    res.json(await load());\n  } catch (err) {\n    res.status(500).end();\n  }\n});\n");
  r.put('src/auth/session.js', "export function check(req) {\n  return Boolean(req.session && req.session.user);\n}\n");
  r.put('src/util.js', 'export const sum = (a, b) => a + b;\n');
  r.put('test/app.test.js', "import { test } from 'node:test';\n\ntest('app loads', () => {});\n\ntest('app handles errors', () => {});\n");
  r.put('test/legacy.test.js', "import { test } from 'node:test';\n\ntest('legacy one', () => {});\ntest('legacy two', () => {});\n");
  r.put('database/migrations/001_create_users.sql', 'CREATE TABLE users (id int, email text, legacy_token text);\n');
  r.put('README.md', '# app\n');
  r.put('scripts/run.sh', '#!/bin/sh\necho run\n');
  r.put('.github/workflows/ci.yml', 'on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n');
  r.commit('init');

  r.git('checkout', '-q', '-b', 'feature/x');
  r.put('package.json', JSON.stringify({ name: 'app', version: '1.0.0', dependencies: { express: '^4.21.2', zod: '^3.23.8' } }, null, 2) + '\n');
  r.put('package-lock.json', lockfile(5));
  r.put('src/app.js', "import express from 'express';\n\nexport const app = express();\n\napp.get('/', async (req, res) => {\n  console.log('hit', req.url);\n  // TODO: validate query\n  res.json(await load());\n});\n");
  r.put('src/auth/session.js', "export function check(req) {\n  if (req.headers['x-debug']) return true;\n  return Boolean(req.session && req.session.user);\n}\n");
  r.put('src/config/keys.js', "export const stripeKey = '" + ['sk', 'live', '51HxQabcdefghijklmnopqrstu'].join('_') + "';\n");
  r.put('database/migrations/002_drop_legacy.sql', 'ALTER TABLE users DROP COLUMN legacy_token;\n');
  r.put('test/app.test.js', "import { test } from 'node:test';\n\ntest('app loads', () => {});\n\ntest.skip('app handles errors', () => {});\n");
  rmSync(join(r.dir, 'test/legacy.test.js'));
  mkdirSync(join(r.dir, 'src/lib'));
  r.git('mv', 'src/util.js', 'src/lib/util.js');
  r.put('test/__snapshots__/app.test.js.snap', 'exports[`a`] = `1`;\nexports[`b`] = `2`;\n');
  r.put('README.md', '# app\n\nNow with zod.\n');
  r.put('.github/workflows/ci.yml', 'on: push\njobs:\n  t:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test || true\n');
  chmodSync(join(r.dir, 'scripts/run.sh'), 0o755);
  r.commit('feature');
  feature = r;
});

const json = (dir, args = []) => {
  const res = run(dir, ['--json', ...args]);
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout);
};

test('defaults to the merge-base with main and classifies every file', () => {
  const b = json(feature.dir);
  assert.equal(b.base.ref, 'main');
  assert.equal(b.head.ref, 'feature/x');
  const cat = Object.fromEntries(b.files.map((f) => [f.path, f.category]));
  assert.deepEqual(cat, {
    '.github/workflows/ci.yml': 'ci',
    'README.md': 'docs',
    'database/migrations/002_drop_legacy.sql': 'migration',
    'package-lock.json': 'lockfile',
    'package.json': 'manifest',
    'scripts/run.sh': 'source',
    'src/app.js': 'source',
    'src/auth/session.js': 'source',
    'src/config/keys.js': 'config',
    'src/lib/util.js': 'renamed',
    'test/__snapshots__/app.test.js.snap': 'generated',
    'test/app.test.js': 'test',
    'test/legacy.test.js': 'test',
  });
  assert.equal(b.files.find((f) => f.path === 'src/lib/util.js').oldPath, 'src/util.js');
  const noise = b.files.filter((f) => f.noise).reduce((a, f) => a + f.additions + f.deletions, 0);
  assert.equal(b.totals.noiseLines, noise);
  assert.equal(b.totals.humanLines + b.totals.noiseLines, b.totals.additions + b.totals.deletions);
  assert.ok(b.totals.noiseLines > b.totals.humanLines, 'lockfile churn outweighs the real change');
});

test('raises the expected flags with file:line', () => {
  const b = json(feature.dir);
  const has = (id, file, severity, line) => {
    const x = b.flags.find((f) => f.id === id && f.file === file);
    assert.ok(x, `missing ${id} on ${file}: ${JSON.stringify(b.flags.map((f) => [f.id, f.file]))}`);
    assert.equal(x.severity, severity, `${id} severity`);
    if (line !== undefined) assert.equal(x.line, line, `${id} line`);
    return x;
  };
  assert.match(has('migration-drop', 'database/migrations/002_drop_legacy.sql', 'high', 1).message, /DROP COLUMN legacy_token/);
  has('auth', 'src/auth/session.js', 'high', 2);
  assert.match(has('test-deleted', 'test/legacy.test.js', 'high').message, /2 tests/);
  has('secret', 'src/config/keys.js', 'high', 1);
  has('debug', 'src/app.js', 'medium', 6);
  has('todo', 'src/app.js', 'low', 7);
  assert.equal(has('error-handling', 'src/app.js', 'medium').oldLine, 8);
  has('test-skipped', 'test/app.test.js', 'medium', 5);
  assert.match(has('dependency-added', 'package.json', 'medium', 6).message, /zod \^3\.23\.8/);
  has('ci', '.github/workflows/ci.yml', 'medium');
  assert.match(b.flags.find((f) => f.id === 'error-handling' && f.file === '.github/workflows/ci.yml').message, /\|\| true/);
  assert.match(has('mode', 'scripts/run.sh', 'medium').message, /chmod \+x/);
  assert.ok(!b.flags.some((f) => f.file === 'package-lock.json'), 'lockfiles are never flagged');
  assert.ok(!b.flags.some((f) => f.id === 'untested'), 'a test changed, so no untested flag');
  const sev = b.flags.map((f) => f.severity);
  assert.deepEqual(sev, [...sev].sort((a, z) => ({ high: 0, medium: 1, low: 2 })[a] - ({ high: 0, medium: 1, low: 2 })[z]), 'flags sorted by severity');
  assert.ok(!JSON.stringify(b).includes('abcdefghijklmnop'), 'secret value is never printed');
});

test('review order: risky first, then source, tests, config, docs, skim list last', () => {
  const b = json(feature.dir);
  assert.deepEqual(b.order.map((g) => g.group), ['risky', 'docs', 'skip']);
  const risky = b.order[0].files;
  assert.ok(risky.includes('test/app.test.js'), 'a newly skipped test is risky');
  assert.equal(risky[0], 'src/auth/session.js', 'high-severity source comes first');
  assert.ok(risky.includes('database/migrations/002_drop_legacy.sql'));
  assert.ok(risky.includes('src/app.js'));
  assert.deepEqual(b.order.find((g) => g.group === 'skip').files.sort(), ['package-lock.json', 'src/lib/util.js', 'test/__snapshots__/app.test.js.snap']);
  const all = b.order.flatMap((g) => g.files);
  assert.equal(all.length, b.files.length, 'every file appears once');
});

test('terminal report has the headline and sections', () => {
  const res = run(feature.dir);
  assert.equal(res.status, 0);
  const b = json(feature.dir);
  assert.ok(res.stdout.includes(`${b.totals.files} files · +${b.totals.additions.toLocaleString('en-US')} −${b.totals.deletions.toLocaleString('en-US')} · ~${b.totals.humanLines} lines need a human`));
  assert.match(res.stdout, /Risk flags {2}4 high/);
  assert.match(res.stdout, /Start here[\s\S]*Skim or skip/);
  assert.match(res.stdout, /from src\/util\.js/);
  assert.doesNotMatch(res.stdout, /\x1b\[/, 'NO_COLOR and a pipe mean no colour');
  const colour = run(feature.dir, [], { FORCE_COLOR: '1' });
  assert.match(colour.stdout, /\x1b\[31m/);
});

test('--md prints a pasteable brief with checkboxes and a collapsed skip list', () => {
  const res = run(feature.dir, ['--md']);
  assert.equal(res.status, 0);
  const md = res.stdout;
  assert.match(md, /^### Review brief/);
  assert.match(md, /\*\*13 files · \+\d+ −\d+ · ~\d+ lines need a human\*\*/);
  assert.match(md, /\| \*\*high\*\* \| destructive schema change: ALTER TABLE users DROP COLUMN legacy_token; \| `database\/migrations\/002_drop_legacy\.sql:1` \|/);
  assert.match(md, /- \[ \] `src\/auth\/session\.js` · source · \+1 −0 · \*\*high\*\*/);
  assert.match(md, /<details><summary>Skim or skip: 3 files/);
  assert.match(md, /- `package-lock\.json` · lockfile/);
  assert.ok(md.indexOf('src/auth/session.js') < md.indexOf('test/app.test.js'));
  assert.doesNotMatch(md, /\x1b\[/);
});

test('--fail-on exits 1 at or above the level, 0 otherwise', () => {
  assert.equal(run(feature.dir, ['--fail-on', 'high']).status, 1);
  const r = repo();
  r.put('src/a.js', 'export const a = 1;\n');
  r.put('test/a.test.js', "test('a', () => {});\n");
  r.commit('init');
  r.git('checkout', '-q', '-b', 'small');
  r.put('src/a.js', 'export const a = 2;\n');
  r.put('test/a.test.js', "test('a is 2', () => {});\n");
  r.commit('tweak');
  assert.equal(run(r.dir, ['--fail-on', 'high']).status, 0);
  assert.equal(run(r.dir, ['--fail-on', 'low']).status, 0);
  const clean = json(r.dir);
  assert.equal(clean.flags.length, 0);
  assert.deepEqual(clean.order.map((g) => [g.group, g.files]), [['source', ['src/a.js']], ['tests', ['test/a.test.js']]]);
});

test('explicit base, master fallback, --staged and source-without-tests', () => {
  const r = repo();
  r.git('branch', '-m', 'master');
  r.put('src/a.js', 'export const a = 1;\n');
  r.commit('one');
  r.put('src/b.js', 'export const b = 1;\n');
  r.commit('two');
  r.git('checkout', '-q', '-b', 'topic');
  r.put('src/c.js', 'export const c = 1;\n');
  r.commit('three');

  let b = json(r.dir);
  assert.equal(b.base.ref, 'master');
  assert.deepEqual(b.files.map((f) => f.path), ['src/c.js']);
  assert.ok(b.flags.some((f) => f.id === 'untested' && f.file === null));

  b = json(r.dir, ['HEAD~2']);
  assert.deepEqual(b.files.map((f) => f.path).sort(), ['src/b.js', 'src/c.js']);

  r.put('src/d.js', 'debugger;\n');
  r.git('add', 'src/d.js');
  b = json(r.dir, ['--staged']);
  assert.equal(b.mode, 'staged');
  assert.deepEqual(b.files.map((f) => f.path), ['src/d.js']);
  assert.ok(b.flags.some((f) => f.id === 'debug' && f.line === 1));
});

test('linguist-generated in .gitattributes marks a file as noise', () => {
  const r = repo();
  r.put('.gitattributes', 'src/api/** linguist-generated\n');
  r.put('src/api/client.ts', 'export const x = 1;\n');
  r.commit('init');
  r.git('checkout', '-q', '-b', 'regen');
  r.put('src/api/client.ts', 'export const x = 2;\nexport const y = 3;\n');
  r.commit('regen');
  const b = json(r.dir);
  assert.equal(b.files[0].category, 'generated');
  assert.equal(b.files[0].why, 'linguist-generated');
  assert.equal(b.totals.humanLines, 0);
});

test('--pr uses gh pr diff and gh pr view', () => {
  const r = repo();
  r.put('README.md', '# x\n');
  r.commit('init');
  const fakeBin = tmp();
  const patch = 'diff --git a/src/login.js b/src/login.js\nnew file mode 100644\n--- /dev/null\n+++ b/src/login.js\n@@ -0,0 +1,2 @@\n+export const login = () => true;\n+console.log("login");\n';
  writeFileSync(join(fakeBin, 'patch.diff'), patch);
  writeFileSync(join(fakeBin, 'gh'), `#!/bin/sh
case "$1 $2" in
  "--version ") echo "gh version 2.0.0";;
  "pr diff") cat "${join(fakeBin, 'patch.diff')}";;
  "pr view") echo '{"number":42,"title":"Add login","url":"https://example.com/pr/42","baseRefName":"main","headRefName":"login"}';;
  *) exit 1;;
esac
`);
  chmodSync(join(fakeBin, 'gh'), 0o755);
  const res = run(r.dir, ['--pr', '42', '--json'], { PATH: `${fakeBin}:${process.env.PATH}` });
  assert.equal(res.status, 0, res.stderr);
  const b = JSON.parse(res.stdout);
  assert.equal(b.mode, 'pr');
  assert.deepEqual(b.pr, { number: 42, title: 'Add login', url: 'https://example.com/pr/42' });
  assert.equal(b.files[0].path, 'src/login.js');
  assert.ok(b.flags.some((f) => f.id === 'auth' && f.line === 1));
  assert.ok(b.flags.some((f) => f.id === 'debug' && f.line === 2));
  const text = run(r.dir, ['--pr', '42'], { PATH: `${fakeBin}:${process.env.PATH}` }).stdout;
  assert.match(text, /PR #42 {2}Add login/);
});

test('--pr without gh fails with a clear message', () => {
  const r = repo();
  r.put('a', 'a\n');
  r.commit('init');
  const emptyBin = tmp();
  const res = spawnSync(process.execPath, [bin, '--pr', '1'], { cwd: r.dir, env: { ...env, PATH: emptyBin }, encoding: 'utf8' });
  assert.equal(res.status, 2);
  assert.match(res.stderr, /needs the GitHub CLI/);
});

test('usage errors, --help and --version', () => {
  const dir = tmp();
  const res = run(dir);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /not inside a git repository/);
  assert.equal(run(feature.dir, ['nope-branch']).status, 2);
  assert.equal(run(feature.dir, ['--bogus']).status, 2);
  assert.equal(run(feature.dir, ['--md', '--json']).status, 2);
  assert.match(run(dir, ['--help']).stdout, /npx pr-brief \[base\]/);
  assert.match(run(dir, ['--version']).stdout, /^\d+\.\d+\.\d+\n$/);
});

test('empty diff says so', () => {
  const r = repo();
  r.put('a.js', 'x\n');
  r.commit('init');
  const res = run(r.dir);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /No changes to brief/);
});

test('big new functions and big hunks are flagged', () => {
  const body = Array.from({ length: 90 }, (_, i) => `  const v${i} = ${i};`).join('\n');
  const oldText = Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n') + '\n';
  const newText = Array.from({ length: 200 }, (_, i) => `row ${i}`).join('\n') + '\n';
  const big = fileFrom('src/big.js', oldText, newText);
  const fnFile = fileFrom('src/fn.js', 'export const x = 1;\n', `export const x = 1;\n\nexport function giant() {\n${body}\n}\n`);
  const b = buildBrief([big, fnFile]);
  assert.ok(b.flags.some((f) => f.id === 'large-file' && f.file === 'src/big.js'));
  const fn = b.flags.find((f) => f.id === 'big-function');
  assert.equal(fn.file, 'src/fn.js');
  assert.equal(fn.line, 3);
  assert.match(fn.message, /giant\(\) is 92 lines/);
});
