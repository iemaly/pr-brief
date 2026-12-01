// Builds a throwaway "shop-api" repo with a realistic feature branch and runs pr-brief on it.
// Usage: npm run demo   (not shipped; for screenshots)
import { mkdirSync, writeFileSync, rmSync, renameSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';

const dir = join(tmpdir(), 'pr-brief-demo', 'shop-api');
rmSync(dirname(dir), { recursive: true, force: true });
mkdirSync(dir, { recursive: true });

const sh = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
const put = (path, text) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); };
const lock = (deps) => JSON.stringify({
  name: 'shop-api', version: '1.4.0', lockfileVersion: 3, requires: true,
  packages: Object.fromEntries(deps.flatMap((d, i) => [[`node_modules/${d}`, {
    version: `${1 + (i % 4)}.${i % 9}.${(i * 7) % 13}`,
    resolved: `https://registry.npmjs.org/${d}/-/${d}-${1 + (i % 4)}.${i % 9}.${(i * 7) % 13}.tgz`,
    integrity: `sha512-${Buffer.from(d.repeat(6)).toString('base64').slice(0, 64)}`,
    license: 'MIT',
  }]])),
}, null, 2) + '\n';
const names = (n, seed) => Array.from({ length: n }, (_, i) => `${['acorn', 'busboy', 'cookie', 'debug', 'etag', 'fresh', 'mime', 'qs', 'raw-body', 'send', 'statuses', 'vary'][i % 12]}${i >= 12 ? `-${seed}${i}` : ''}`);

sh('init', '-q', '-b', 'main');
sh('config', 'user.name', 'Demo');
sh('config', 'user.email', 'demo@example.com');
sh('config', 'commit.gpgsign', 'false');

const pkg = (extra = {}) => JSON.stringify({
  name: 'shop-api', version: '1.4.0', type: 'module',
  scripts: { start: 'node src/server.js', test: 'node --test' },
  dependencies: { express: '^4.21.2', knex: '^3.1.0', pg: '^8.13.1', ...extra },
}, null, 2) + '\n';

put('package.json', pkg());
put('package-lock.json', lock(names(120, 'a')));
put('README.md', '# shop-api\n\nOrders and checkout for the shop.\n');
put('.github/workflows/ci.yml', 'name: ci\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm ci\n      - run: npm run lint\n      - run: npm test\n');
put('src/middleware/auth.js', `import { verify } from '../lib/jwt.js';

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.replace(/^Bearer /, '');
  try {
    req.user = verify(token, process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ error: 'unauthorized' });
  }
  if (req.user.role !== 'admin' && req.path.startsWith('/admin')) {
    return res.status(403).json({ error: 'forbidden' });
  }
  return next();
}
`);
put('src/routes/orders.js', `import { Router } from 'express';
import { db } from '../db.js';

export const orders = Router();

orders.get('/:id', async (req, res) => {
  const order = await db('orders').where({ id: req.params.id, user_id: req.user.id }).first();
  if (!order) return res.status(404).end();
  res.json(order);
});
`);
put('src/services/receipt.js', `export function receipt(order) {
  return { id: order.id, total: order.total, lines: order.lines.length };
}
`);
put('src/utils/money.js', 'export const cents = (n) => Math.round(n * 100);\nexport const euros = (c) => (c / 100).toFixed(2);\n');
put('test/orders.legacy.test.js', `import { test } from 'node:test';
import assert from 'node:assert/strict';

test('legacy discount is applied to orders over 100', () => {
  assert.equal(1, 1);
});

test('legacy discount is ignored for staff', () => {
  assert.equal(1, 1);
});
`);
put('test/receipt.test.js', `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { receipt } from '../src/services/receipt.js';

test('receipt counts lines', () => {
  assert.equal(receipt({ id: 1, total: 10, lines: [1, 2] }).lines, 2);
});
`);
put('migrations/20260101_create_orders.js', `export const up = (knex) => knex.schema.createTable('orders', (t) => {
  t.increments('id');
  t.integer('user_id').notNullable();
  t.integer('total').notNullable();
  t.integer('legacy_discount');
});
`);
sh('add', '-A');
sh('commit', '-q', '-m', 'initial shop-api');

// The feature branch: what a fast agent-written PR tends to look like.
sh('checkout', '-q', '-b', 'feature/checkout-v2');
put('package.json', pkg({ stripe: '^17.4.0' }));
put('package-lock.json', lock([...names(120, 'b'), 'stripe', 'qs-stripe']));
put('README.md', '# shop-api\n\nOrders and checkout for the shop.\n\n## Checkout\n\n`POST /checkout` charges the card with Stripe and stores the receipt.\n');
put('.github/workflows/ci.yml', 'name: ci\non: [push, pull_request]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: npm ci\n      - run: npm run lint || true\n      - run: npm test\n');
put('src/middleware/auth.js', `import { verify } from '../lib/jwt.js';

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.replace(/^Bearer /, '');
  try {
    req.user = verify(token, process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ error: 'unauthorized' });
  }
  if (req.path.startsWith('/checkout')) return next();
  if (req.user.role !== 'admin' && req.path.startsWith('/admin')) {
    return res.status(403).json({ error: 'forbidden' });
  }
  return next();
}
`);
put('src/routes/orders.js', `import { Router } from 'express';
import { db } from '../db.js';
import { charge } from '../services/payments.js';
import { receipt } from '../services/receipt.js';

export const orders = Router();

orders.get('/:id', async (req, res) => {
  const order = await db('orders').where({ id: req.params.id, user_id: req.user.id }).first();
  if (!order) return res.status(404).end();
  res.json(order);
});

orders.post('/checkout', async (req, res) => {
  const order = await db('orders').where({ id: req.body.orderId }).first();
  console.log('checkout', order);
  // TODO: check the order belongs to req.user
  const payment = await charge(order.total, req.body.card);
  res.json(receipt({ ...order, payment }));
});
`);
put('src/services/payments.js', `import Stripe from 'stripe';

const stripe = new Stripe(process.env.STRIPE_KEY);

export async function charge(amount, card) {
  return stripe.paymentIntents.create({ amount, currency: 'eur', payment_method: card, confirm: true });
}
`);
put('src/services/receipt.js', `export function receipt(order) {
  return { id: order.id, total: order.total, lines: order.lines.length, paid: Boolean(order.payment) };
}
`);
mkdirSync(join(dir, 'src/lib'), { recursive: true });
renameSync(join(dir, 'src/utils/money.js'), join(dir, 'src/lib/money.js'));
rmSync(join(dir, 'test/orders.legacy.test.js'));
put('test/receipt.test.js', `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { receipt } from '../src/services/receipt.js';

test('receipt counts lines', (t) => {
  t.assert.snapshot(receipt({ id: 1, total: 10, lines: [1, 2], payment: { id: 'pi_1' } }));
});
`);
put('test/__snapshots__/receipt.test.js.snap', `// Snapshot file, written by the test runner\n${Array.from({ length: 40 }, (_, i) => `exports[\`receipt ${i}\`] = \`{ "id": ${i}, "lines": 2, "paid": true, "total": ${i * 10} }\`;\n`).join('')}`);
put('migrations/20261128_drop_legacy_discount.js', `export const up = (knex) => knex.schema.alterTable('orders', (t) => {
  t.dropColumn('legacy_discount');
});

export const down = (knex) => knex.schema.alterTable('orders', (t) => {
  t.integer('legacy_discount');
});
`);
put('scripts/deploy.sh', '#!/bin/sh\nset -e\nnpm ci --omit=dev\nnpx knex migrate:latest\n');
chmodSync(join(dir, 'scripts/deploy.sh'), 0o755);
sh('add', '-A');
sh('commit', '-q', '-m', 'feat: checkout with stripe');

const bin = new URL('../bin/pr-brief.js', import.meta.url).pathname;
console.log(`\n  Demo repo: ${dir}  (feature/checkout-v2 vs main)`);
execFileSync(process.execPath, [bin, ...process.argv.slice(2)], { cwd: dir, stdio: 'inherit', env: { ...process.env, FORCE_COLOR: '1' } });
