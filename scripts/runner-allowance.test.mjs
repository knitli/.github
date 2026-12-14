import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcile } from './runner-allowance.mjs';

const env = {
  ENTERPRISE: 'example', BILLING_TOKEN: 'billing', ORG_TOKEN: 'org',
  COMPUTE_SKUS: '["Actions/linux","Sandbox/memory"]', THRESHOLD: '295', LIVE: 'true',
};
const now = new Date('2027-01-02T00:07:00Z');
const last = '2026-12-31T23:59:59Z';
const first = '2027-01-01T00:00:00Z';

function fixture(value = 'false', updated_at = last, amount = 295) {
  const current = { value, updated_at };
  const writes = [];
  const report = {
    timePeriod: { year: 2027, month: 1 },
    usageItems: [
      { product: 'Actions', sku: 'linux', grossAmount: amount, netAmount: 0 },
      { product: 'Actions', sku: 'storage', grossAmount: 500 },
    ],
  };
  async function api(path, token, next) {
    if (token === 'billing') {
      assert.equal(path, '/enterprises/example/settings/billing/usage/summary?year=2027&month=1');
      return report;
    }
    assert.equal(token, 'org');
    assert.equal(path, '/orgs/knitli/actions/variables/PRIVATE_RUNNERS_ENABLED');
    if (next !== undefined) {
      writes.push(next);
      current.value = next;
      current.updated_at = first;
    }
    return { ...current };
  }
  return { writes, report, current, api };
}

test('catch up after missing midnight UTC, including January rollover and empty usage', async () => {
  const { api, report, writes } = fixture('true');
  report.usageItems = [];
  await reconcile(env, api, now);
  await reconcile(env, api, now);
  assert.deepEqual(writes, ['false']);
});

test('use gross eligible compute, exclude storage, switch once at threshold', async () => {
  const { api, report, writes } = fixture('false', last, 294.50);
  await reconcile(env, api, now);
  assert.deepEqual(writes, []);
  report.usageItems.push({ product: 'Sandbox', sku: 'memory', grossAmount: 0.5 });
  await reconcile(env, api, now);
  report.usageItems = [];
  await reconcile(env, api, now);
  assert.deepEqual(writes, ['true']);
});

test('manual private selection on the first stays in force', async () => {
  const { api, writes } = fixture('true', first, 0);
  await reconcile(env, api, now);
  assert.deepEqual(writes, []);
});

test('preview never writes and threshold is configurable', async () => {
  const { api, writes } = fixture();
  assert.match(await reconcile({ ...env, LIVE: 'false' }, api, now), /Dry run/);
  await reconcile({ ...env, THRESHOLD: '300' }, api, now);
  assert.deepEqual(writes, []);
});

test('bad configuration, billing errors and stale reports cannot flip the switch', async () => {
  const { api, report, writes } = fixture('true', last, 0);
  for (const bad of [{ THRESHOLD: '0' }, { COMPUTE_SKUS: '[]' }, { THRESHOLD: '301' }]) {
    await assert.rejects(reconcile({ ...env, ...bad }, api, now));
  }
  await assert.rejects(reconcile(env, (path, token, next) => {
    if (token === 'billing') throw new Error('Unavailable');
    return api(path, token, next);
  }, now), /Unavailable/);
  report.timePeriod.month = 12;
  await assert.rejects(reconcile(env, api, now), /period/);
  report.timePeriod.month = 1;
  report.usageItems[0].grossAmount = null;
  await assert.rejects(reconcile(env, api, now), /item/);
  assert.deepEqual(writes, []);
});

test('do not overwrite a concurrent manual change', async () => {
  const { api, current, writes } = fixture();
  await assert.rejects(reconcile(env, (path, token, next) => {
    if (token === 'billing') current.updated_at = first;
    return api(path, token, next);
  }, now), /changed/);
  assert.deepEqual(writes, []);
});

test('a write without confirmation fails the run', async () => {
  const { api } = fixture();
  await assert.rejects(reconcile(env, (path, token) => api(path, token), now), /not confirmed/);
});

test('renew last month’s true setting once when the first report exceeds the threshold', async () => {
  const { api, report, writes } = fixture('true', last, 300);
  assert.match(await reconcile({ ...env, LIVE: 'false' }, api, now), /Dry run/);
  assert.deepEqual(writes, []);
  await reconcile(env, api, now);
  report.usageItems[0].grossAmount = 290;
  await reconcile(env, api, now);
  assert.deepEqual(writes, ['true']);
});

test('a same-value update must advance the timestamp into this month', async () => {
  const { api } = fixture('true', last, 300);
  await assert.rejects(reconcile(env, (path, token) => api(path, token), now), /not confirmed/);
});

const runnerNames = [
  ['Actions Linux', 'actions_linux'],
  ['Actions Linux 4-core', 'actions_linux_4_core'],
  ['Actions Linux 8-core', 'actions_linux_8_core'],
  ['Actions Linux Advanced 2-core', 'actions_linux_2_core_advanced'],
  ['Actions Linux Slim', 'actions_linux_slim'],
  ['Actions Windows', 'actions_windows'],
  ['Actions macOS 3-core', 'actions_macos'],
];

test('newline display names match summary IDs and labels with CRLF, blanks and duplicates', async () => {
  const names = runnerNames.map(([name]) => name);
  for (const separator of ['\r\n', '\n']) {
    const COMPUTE_SKUS = ['', ...names, '  Actions Linux  ', ''].join(separator);
    for (const [name, id] of runnerNames) {
      for (const sku of [name, id]) {
        const { api, report, writes } = fixture();
        report.usageItems = [{ product: 'actions', sku, grossAmount: 295 }];
        await reconcile({ ...env, COMPUTE_SKUS }, api, now);
        assert.deepEqual(writes, ['true'], sku);
      }
    }
  }
});

test('ignore storage and other products, and count duplicate names only once', async () => {
  const { api, report, writes } = fixture('false', last, 150);
  report.usageItems[0].sku = 'actions_linux';
  report.usageItems.push({ product: 'Other', sku: 'Actions Linux', grossAmount: 500 });
  await reconcile({ ...env, COMPUTE_SKUS: 'Actions Linux\nactions_linux' }, api, now);
  assert.deepEqual(writes, []);
});

test('unrecognized runner usage cannot trigger a false monthly reset', async () => {
  const { api, report, writes } = fixture('true', last, 1);
  report.usageItems[0].sku = 'actions_linux_4_core_arm';
  await assert.rejects(reconcile({ ...env, COMPUTE_SKUS: 'Actions Linux 4-core' }, api, now), /No configured SKU/);
  await assert.rejects(reconcile({ ...env, COMPUTE_SKUS: ' \r\n ' }, api, now), /configuration/);
  assert.deepEqual(writes, []);
});
