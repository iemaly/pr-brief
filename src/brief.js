// Turns a parsed diff into the brief: buckets, totals, flags and a review order.
import { classify, NOISE } from './classify.js';
import { findFlags, SEVERITY } from './flags.js';

export const GROUPS = [
  ['risky', 'Start here'],
  ['source', 'Source'],
  ['tests', 'Tests'],
  ['config', 'Config, CI and dependencies'],
  ['docs', 'Docs'],
  ['skip', 'Skim or skip'],
];

const groupOf = (f, top) => {
  if (NOISE.has(f.category)) return 'skip';
  if (top >= SEVERITY.medium) return 'risky';
  if (f.category === 'source') return 'source';
  if (f.category === 'test') return 'tests';
  if (f.category === 'docs') return 'docs';
  return 'config';
};

export function buildBrief(rawFiles, { attrGenerated, base = null, head = null, mode = 'branch', pr = null } = {}) {
  const files = rawFiles.map((f) => ({ ...f, ...classify(f, attrGenerated) }));
  const flags = findFlags(files);

  const rows = files.map((f) => {
    const own = flags.filter((x) => x.file === f.path);
    const top = Math.max(0, ...own.map((x) => SEVERITY[x.severity]));
    return {
      path: f.path,
      oldPath: f.status === 'R' || f.status === 'C' ? f.oldPath : null,
      status: f.status,
      category: f.category,
      why: f.why || null,
      additions: f.additions,
      deletions: f.deletions,
      noise: NOISE.has(f.category),
      severity: Object.keys(SEVERITY).find((k) => SEVERITY[k] === top) || null,
      flags: own.length,
      reason: own[0]?.message || null,
      group: groupOf(f, top),
    };
  });

  const size = (r) => r.additions + r.deletions;
  const order = GROUPS.map(([id, title]) => {
    const list = rows.filter((r) => r.group === id);
    if (id === 'risky') {
      const rank = (r) => SEVERITY[r.severity] * 10 + (r.category === 'source' ? 1 : 0);
      list.sort((a, b) => rank(b) - rank(a) || size(b) - size(a));
    } else list.sort((a, b) => size(b) - size(a));
    return { group: id, title, files: list };
  }).filter((g) => g.files.length);

  const sum = (list, k) => list.reduce((a, r) => a + r[k], 0);
  const human = rows.filter((r) => !r.noise);
  const noise = rows.filter((r) => r.noise);
  const categories = {};
  for (const r of rows) categories[r.category] = (categories[r.category] || 0) + 1;
  const count = (s) => flags.filter((x) => x.severity === s).length;

  return {
    mode, base, head, pr,
    totals: {
      files: rows.length,
      additions: sum(rows, 'additions'),
      deletions: sum(rows, 'deletions'),
      humanLines: sum(human, 'additions') + sum(human, 'deletions'),
      noiseLines: sum(noise, 'additions') + sum(noise, 'deletions'),
      noiseFiles: noise.length,
    },
    categories,
    severities: { high: count('high'), medium: count('medium'), low: count('low') },
    flags,
    order,
    files: rows,
  };
}
