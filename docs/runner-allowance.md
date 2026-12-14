# Monthly runner switch

[Runner allowance](../.github/workflows/runner-allowance.yml) checks at
07 and 37 minutes past each hour UTC on `ubuntu-slim`. This public repository uses a
standard GitHub runner independently of the switch. Manual runs always preview.
Scheduled runs are off until explicitly enabled on the default branch.

At the first successful check of a new UTC month, use GitHub runners
(`PRIVATE_RUNNERS_ENABLED=false`) if reported eligible compute is below the
threshold. At or above it, switch to private runners (`true`). A true value
updated this month stays in effect until next month, even if charges are
revised down. This also honors a manual switch to private runners. A missed
first run is retried by the next half-hour check. Confirm the enterprise billing
cycle starts on the first before enabling this schedule.

## Configure privately

1. Create a GitHub environment named `runner-allowance` in `knitli/.github`.
   Restrict deployments to the `main` branch only. Keep the two private keys
   in this environment. Restrict changes to the workflow and its scripts to
   trusted reviewers. This repository and its Actions logs are public.
2. Install a dedicated GitHub App on the enterprise with **Enterprise billing**
   read permission. Set environment variable `RUNNER_ENTERPRISE` to the slug,
   `RUNNER_BILLING_CLIENT_ID` to the app client ID, and environment secret
   `RUNNER_BILLING_PRIVATE_KEY` to its private key.
3. Install a separate app on the Knitli organization with **Variables**
   read permission for preview, upgraded to write before live use. Set
   `RUNNER_ORG_CLIENT_ID` and environment secret `RUNNER_ORG_PRIVATE_KEY`.
   Installation tokens inherit the app's permissions. Organization variable
   write access covers other variables too. No personal token is needed.
4. Confirm the existing organization variable `PRIVATE_RUNNERS_ENABLED` has
   a literal value of `true` or `false`. The workflow updates only its value.
   Check for repository overrides that would hide the organization value.
5. Set `RUNNER_COMPUTE_SKUS` in the environment to a JSON array of exact
   `product/sku` strings from the enterprise report. Optionally set
   `RUNNER_ALLOWANCE_THRESHOLD` in USD (default 295, maximum 300).

## Validate the usage calculation

In a private terminal authenticated for enterprise billing, inspect the current
month. Do not paste the output into public logs or issues.

```sh
gh api "/enterprises/$ENTERPRISE/settings/billing/usage/summary?year=$(date -u +%Y)&month=$(date -u +%m)" \
  --jq '.usageItems[] | [.product + "/" + .sku, .grossAmount, .discountAmount, .netAmount] | @tsv'
```

Compare the sum of the selected gross amounts with included compute consumed
in the billing dashboard. Include eligible hosted compute and sandbox compute
and memory. Exclude storage, self-hosted usage and free public standard runs.
The [summary](https://docs.github.com/en/enterprise-cloud@latest/rest/billing/usage)
can group free and eligible usage under one SKU. If that happens, leave live
mode off until the calculation can separate those rows. Review new SKUs when
adding runners or products. Unlisted SKUs do not count. A successful empty
report counts as zero, which is normal at rollover.

## Operate

- Dispatch from `main` to preview. The public summary shows a proposed change
  or unchanged state without exposing the billing report.
- Set **repository** variable `RUNNER_ALLOWANCE_MODE` to `dry-run` for previews
  every 30 minutes, then `live` after validation. Only scheduled live runs can write.
- For manual control, set the mode to `off`, wait for an active run to finish,
  then set the organization variable directly. To resume GitHub runners after
  forcing private runners this month, set the variable to `false` before
  resuming. The next check will still enforce the threshold.
- Subscribe to workflow failures. Failed billing reads leave routing unchanged.
  A failed write confirmation requires checking the organization value.
  The 30-minute interval, billing delays and queued jobs can exceed the buffer.
  This switch is not a spending cap.

Run tests locally with `node --test scripts/runner-allowance.test.mjs`.
