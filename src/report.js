// Terminal and markdown output for a brief.
import { LABELS } from './classify.js';

const force = process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== '0' && process.env.FORCE_COLOR !== 'false';
const useColor = force || (process.stdout.isTTY && !process.env.NO_COLOR);
const paint = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const c = {
  bold: paint('1'), dim: paint('2'), red: paint('31'), green: paint('32'),
  yellow: paint('33'), cyan: paint('36'), inverse: paint('1;7'),
};

const visible = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '').length;
const pad = (s, w) => String(s) + ' '.repeat(Math.max(0, w - visible(s)));
const lpad = (s, w) => ' '.repeat(Math.max(0, w - visible(s))) + String(s);
const cut = (s, w) => (s.length > w ? '…' + s.slice(s.length - w + 1) : s);
const n = (x) => x.toLocaleString('en-US');

const SEV = { high: c.red, medium: c.yellow, low: c.dim };
export const where = (x) => (x.file ? `${x.file}${x.line ? `:${x.line}` : x.oldLine ? ` (was line ${x.oldLine})` : ''}` : '');
const label = (r) => (r.why ? `${LABELS[r.category]} (${r.why})` : LABELS[r.category]);
const delta = (r) => `${c.green(`+${n(r.additions)}`)} ${c.red(`−${n(r.deletions)}`)}`;

export function headline(b) {
  const t = b.totals;
  return `${n(t.files)} file${t.files === 1 ? '' : 's'} · +${n(t.additions)} −${n(t.deletions)} · ~${n(t.humanLines)} lines need a human`;
}

function title(b) {
  if (b.mode === 'pr') return b.pr ? `PR #${b.pr.number}${b.pr.title ? `  ${b.pr.title}` : ''}` : 'pull request';
  if (b.mode === 'staged') return 'staged changes';
  return `${b.head?.ref || 'HEAD'} vs ${/^[0-9a-f]{40}$/.test(b.base?.ref) ? b.base.ref.slice(0, 7) : b.base?.ref}${b.base?.sha ? ` (merge-base ${b.base.sha.slice(0, 7)})` : ''}`;
}

export function render(b) {
  const out = [];
  const line = (s = '') => out.push(s);
  const t = b.totals;

  line();
  line(`  ${c.bold('pr-brief')}  ${c.dim(title(b))}`);
  line();
  if (!t.files) {
    line('  No changes to brief.');
    line();
    return out.join('\n');
  }
  line(`  ${c.bold(headline(b))}`);
  if (t.noiseLines) line(c.dim(`  ${n(t.noiseLines)} noise lines in ${t.noiseFiles} file${t.noiseFiles === 1 ? '' : 's'} (lockfiles, generated, renames, binaries)`));
  const mix = Object.entries(b.categories).sort((a, z) => z[1] - a[1]).map(([k, v]) => `${v} ${LABELS[k]}`).join(' · ');
  line(c.dim(`  ${mix}`));
  line();

  const s = b.severities;
  if (b.flags.length) {
    const counts = [s.high && c.red(`${s.high} high`), s.medium && c.yellow(`${s.medium} medium`), s.low && c.dim(`${s.low} low`)].filter(Boolean).join(c.dim(' · '));
    line(`  ${c.bold('Risk flags')}  ${counts}`);
    for (const x of b.flags) {
      const loc = where(x);
      line(`    ${SEV[x.severity](pad(x.severity.toUpperCase(), 6))} ${x.message}${loc ? `  ${c.cyan(loc)}` : ''}`);
    }
  } else {
    line(`  ${c.green('●')} No risk flags.`);
  }
  line();

  const pathW = Math.min(52, Math.max(...b.files.map((r) => r.path.length)));
  let i = 0;
  line(`  ${c.bold('Review order')}`);
  for (const g of b.order) {
    if (g.group === 'skip') continue;
    line(`    ${c.dim(g.title)}`);
    for (const r of g.files) {
      i++;
      const note = r.severity && g.group === 'risky' ? `  ${SEV[r.severity](r.reason)}` : '';
      line(`    ${lpad(c.dim(`${i}.`), 3)} ${pad(cut(r.path, pathW), pathW)}  ${pad(c.dim(LABELS[r.category]), 12)} ${lpad(delta(r), 13)}${note}`);
    }
  }
  const skip = b.order.find((g) => g.group === 'skip');
  if (skip) {
    line();
    line(`  ${c.bold('Skim or skip')}  ${c.dim(`${skip.files.length} file${skip.files.length === 1 ? '' : 's'}, ${n(t.noiseLines)} lines`)}`);
    const labelW = Math.max(...skip.files.map((r) => label(r).length));
    for (const r of skip.files) {
      const from = r.category === 'renamed' ? c.dim(`  from ${r.oldPath}`) : '';
      line(c.dim(`       ${pad(cut(r.path, pathW), pathW)}  ${pad(label(r), labelW)}  +${n(r.additions)} −${n(r.deletions)}`) + from);
    }
  }
  line();
  line(c.dim('  --md for a PR description · --json for scripts · --fail-on high for CI'));
  line();
  return out.join('\n');
}

const esc = (s) => String(s).replace(/\|/g, '\\|');

export function renderMarkdown(b) {
  const out = [];
  const line = (s = '') => out.push(s);
  const t = b.totals;
  line('### Review brief');
  line();
  if (!t.files) {
    line('No changes.');
    return out.join('\n') + '\n';
  }
  line(`**${headline(b)}**${t.noiseLines ? ` · ${n(t.noiseLines)} noise lines in lockfiles, generated files and renames` : ''}`);
  line();
  if (b.flags.length) {
    line('#### Risk flags');
    line();
    line('| Level | Flag | Where |');
    line('|---|---|---|');
    for (const x of b.flags) line(`| **${x.severity}** | ${esc(x.message)} | ${where(x) ? `\`${esc(where(x))}\`` : ''} |`);
    line();
  }
  line('#### Review order');
  for (const g of b.order) {
    if (g.group === 'skip') continue;
    line();
    line(`**${g.title}**`);
    line();
    for (const r of g.files) {
      const note = r.severity && g.group === 'risky' ? ` · **${r.severity}**: ${r.reason}` : '';
      line(`- [ ] \`${r.path}\` · ${LABELS[r.category]} · +${r.additions} −${r.deletions}${note}`);
    }
  }
  const skip = b.order.find((g) => g.group === 'skip');
  if (skip) {
    line();
    line(`<details><summary>Skim or skip: ${skip.files.length} file${skip.files.length === 1 ? '' : 's'}, ${n(t.noiseLines)} lines</summary>`);
    line();
    for (const r of skip.files) line(`- \`${r.path}\` · ${label(r)} · +${r.additions} −${r.deletions}${r.category === 'renamed' ? ` · from \`${r.oldPath}\`` : ''}`);
    line();
    line('</details>');
  }
  line();
  line('<sub>Brief by [pr-brief](https://github.com/iemaly/pr-brief). No LLM, just git.</sub>');
  return out.join('\n') + '\n';
}
