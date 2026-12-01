import { readFileSync } from 'node:fs';
import { resolveBase, headInfo, collectGit, collectPr, generatedByAttr, UsageError } from './git.js';
import { buildBrief } from './brief.js';
import { SEVERITY } from './flags.js';
import { render, renderMarkdown, c } from './report.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const HELP = `
  ${c.bold('pr-brief')} — what in this PR needs a human, what is noise, and where to start.

  Usage
    npx pr-brief [base] [options]

  Arguments
    base              Branch or commit to compare with. Default: the merge-base
                      of HEAD with origin/main, origin/master, main or master

  Options
    --staged          Brief the staged changes instead of the branch
    --pr <number>     Brief a GitHub pull request (needs the gh CLI)
    --md              GitHub markdown, ready to paste into the PR description
    --json            Machine-readable output
    --fail-on <level> Exit 1 if any flag is at this level or above (high, medium, low)
    -h, --help        Show this help
    -v, --version     Show version

  Compares committed work on HEAD with the base. Nothing is sent anywhere:
  no LLM, no API key, just git.
`;

function parseArgs(argv) {
  const o = { base: null, staged: false, pr: null, md: false, json: false, failOn: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    switch (a) {
      case '--staged': case '--cached': o.staged = true; break;
      case '--pr': {
        const v = val().replace(/^#/, '');
        if (!/^\d+$/.test(v)) throw new Error('--pr needs a pull request number');
        o.pr = Number(v);
        break;
      }
      case '--md': case '--markdown': o.md = true; break;
      case '--json': o.json = true; break;
      case '--fail-on': {
        o.failOn = val().toLowerCase();
        if (!SEVERITY[o.failOn]) throw new Error('--fail-on needs high, medium or low');
        break;
      }
      case '-h': case '--help': o.help = true; break;
      case '-v': case '--version': o.version = true; break;
      default:
        if (a.startsWith('-')) throw new Error(`unknown option: ${a}`);
        if (o.base) throw new Error(`only one base allowed (got ${o.base} and ${a})`);
        o.base = a;
    }
  }
  if (o.md && o.json) throw new Error('pick one of --md or --json');
  if ([o.staged, o.pr !== null, o.base !== null].filter(Boolean).length > 1) throw new Error('use only one of <base>, --staged or --pr');
  return o;
}

export async function main(argv, { cwd = process.cwd() } = {}) {
  let o;
  try { o = parseArgs(argv); } catch (e) { console.error(`pr-brief: ${e.message}\nRun pr-brief --help`); return 2; }
  if (o.help) { console.log(HELP); return 0; }
  if (o.version) { console.log(pkg.version); return 0; }

  let brief;
  try {
    let files;
    const meta = {};
    if (o.pr !== null) {
      const r = collectPr(o.pr, cwd);
      files = r.files;
      Object.assign(meta, {
        mode: 'pr',
        pr: { number: o.pr, title: r.info?.title || null, url: r.info?.url || null },
        base: r.info ? { ref: r.info.baseRefName, sha: null } : null,
        head: r.info ? { ref: r.info.headRefName, sha: null } : null,
      });
    } else if (o.staged) {
      resolveStaged(cwd);
      files = collectGit({ cwd, staged: true });
      Object.assign(meta, { mode: 'staged', base: { ref: 'HEAD', sha: headInfo(cwd).sha }, head: { ref: 'index', sha: null } });
    } else {
      const base = resolveBase(cwd, o.base);
      files = collectGit({ cwd, base: base.sha });
      Object.assign(meta, { mode: 'branch', base, head: headInfo(cwd) });
    }
    meta.attrGenerated = generatedByAttr(files.map((f) => f.path), cwd);
    brief = buildBrief(files, meta);
  } catch (e) {
    if (e instanceof UsageError) { console.error(`pr-brief: ${e.message}`); return 2; }
    throw e;
  }

  if (o.json) console.log(JSON.stringify({ ...brief, order: brief.order.map((g) => ({ ...g, files: g.files.map((r) => r.path) })) }, null, 2));
  else if (o.md) process.stdout.write(renderMarkdown(brief));
  else console.log(render(brief));

  if (o.failOn && brief.flags.some((x) => SEVERITY[x.severity] >= SEVERITY[o.failOn])) return 1;
  return 0;
}

function resolveStaged(cwd) {
  // Reuses the repo checks; an empty repo has no HEAD to diff the index against.
  resolveBase(cwd, 'HEAD');
}
