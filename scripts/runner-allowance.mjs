import { appendFileSync } from 'node:fs';

const variable = '/orgs/knitli/actions/variables/PRIVATE_RUNNERS_ENABLED';

async function github(path, token, value) {
  const response = await fetch('https://api.github.com' + path, {
    headers: {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2026-03-10',
      'Content-Type': 'application/json',
    },
    ...(value === undefined ? {} : { method: 'PATCH', body: JSON.stringify({ value }) }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error('GitHub API request failed: HTTP ' + response.status);
  if (value === undefined) return response.json();
}

// GitHub's display names and summary IDs differ in more than punctuation.
// https://docs.github.com/en/billing/reference/product-and-sku-names
function skuId(value) {
  const id = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (id === 'actions_linux_advanced_2_core') return 'actions_linux_2_core_advanced';
  if (id === 'actions_macos_3_core' || id === 'actions_macos_4_core') return 'actions_macos';
  return id;
}

function computeSkus(value) {
  const text = value.trim();
  const entries = text.startsWith('[') ? JSON.parse(text) : text.split('\n').filter(s => s.trim());
  const keys = new Set();
  for (const entry of entries) {
    const parts = entry.split('/');
    const id = skuId(parts.pop());
    const product = parts.length ? parts[0].trim().toLowerCase() : 'actions';
    if (parts.length > 1 || !product || !id || (!parts.length && !/^actions_[a-z0-9_]+$/.test(id))) {
      throw new Error('Invalid compute SKU');
    }
    keys.add(product + '/' + id);
  }
  return keys;
}

export async function reconcile(env, api = github, now = new Date()) {
  const threshold = Number(env.THRESHOLD);
  const skus = computeSkus(env.COMPUTE_SKUS);
  if (!env.ENTERPRISE || !env.BILLING_TOKEN || !env.ORG_TOKEN ||
      !(threshold > 0 && threshold <= 300) || !skus.size) {
    throw new Error('Invalid allowance configuration');
  }
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  const start = Date.UTC(year, month - 1, 1);
  const current = await api(variable, env.ORG_TOKEN);
  const updated = Date.parse(current.updated_at);
  if (!['true', 'false'].includes(current.value) || !Number.isFinite(updated) || updated > now.getTime()) {
    throw new Error('Unexpected organization variable');
  }
  // A switch to private runners this month stays in effect even after billing corrections.
  const latched = current.value === 'true' && updated >= start;
  if (latched && env.LIVE === 'true') return 'Private runners already enabled this month.';

  const path = '/enterprises/' + encodeURIComponent(env.ENTERPRISE) +
    '/settings/billing/usage/summary?year=' + year + '&month=' + month;
  const { timePeriod, usageItems } = await api(path, env.BILLING_TOKEN);
  if (timePeriod?.year !== year || timePeriod.month !== month || !Array.isArray(usageItems)) {
    throw new Error('Invalid billing period or missing usage');
  }
  let total = 0;
  let matched = false;
  let hasRunnerUsage = false;
  for (const item of usageItems) {
    if (!item.product || !item.sku || !Number.isFinite(item.grossAmount) || item.grossAmount < 0) {
      throw new Error('Invalid billing item');
    }
    const product = item.product.toLowerCase();
    const id = skuId(item.sku);
    if (product === 'actions' && item.grossAmount > 0 &&
        (item.unitType === 'minutes' || /^actions_(linux|macos|windows)(_|$)/.test(id))) {
      hasRunnerUsage = true;
    }
    if (skus.has(product + '/' + id)) {
      total += item.grossAmount;
      if (product === 'actions' && item.grossAmount > 0) matched = true;
    }
  }
  if (hasRunnerUsage && !matched) {
    throw new Error('No configured SKU matched reported runner usage');
  }
  const target = String(latched || total >= threshold);
  // If the first report already exceeds the threshold, renew last month's timestamp.
  const renew = current.value === 'true' && !latched && target === 'true';
  if (target === current.value && !renew) return 'Runner selection unchanged.';
  const change = renew ? 'Renew private runners for this month.' :
    'PRIVATE_RUNNERS_ENABLED ' + current.value + ' → ' + target;
  if (env.LIVE !== 'true') return 'Dry run: ' + change;

  const latest = await api(variable, env.ORG_TOKEN);
  if (latest.updated_at !== current.updated_at || latest.value !== current.value) {
    throw new Error('Variable changed during reconciliation');
  }
  await api(variable, env.ORG_TOKEN, target);
  const confirmed = await api(variable, env.ORG_TOKEN);
  if (confirmed.value !== target || !(Date.parse(confirmed.updated_at) >= start)) {
    throw new Error('Update not confirmed');
  }
  return change;
}

if (import.meta.main) {
  try {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, (await reconcile(process.env)) + '\n');
  } catch {
    // This repository is public. Never print responses, account usage or configuration.
    console.error('::error::Runner switch failed. Check app permissions, configuration and billing data privately.');
    process.exitCode = 1;
  }
}
