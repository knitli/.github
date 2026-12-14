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

1. Use the `billing` environment in `knitli/.github`. Restrict deployments
   to trusted branches and review changes to this workflow and its scripts.
   The workflow only runs on `main`. This repository and its logs are public.
2. Install one dedicated GitHub App on the enterprise with **Enterprise billing**
   read permission and on the Knitli organization with **Variables** read
   permission for preview, upgraded to write before live use. Each installation
   issues a separate token. Organization variable write access covers other
   variables too.
3. Set environment variables `BILLING_CLIENT_ID` to the app client ID and
   `RUNNER_ENTERPRISE` to the enterprise slug. Store the full PEM private key
   in environment secret `BILLING_SECRET`. An OAuth client secret cannot sign
   app tokens. The optional `BILLING_APP_URL` variable links to the app page
   and is not needed for authentication.
4. Confirm the existing organization variable `PRIVATE_RUNNERS_ENABLED` has
   a literal value of `true` or `false`. The workflow updates only its value.
   Check for repository overrides that would hide the organization value.
5. Set `RUNNER_COMPUTE_SKUS` in the environment, one Actions name or billing
   ID per line. Blank lines and duplicates are ignored. For other products,
   use `product/sku`, for example `sandbox/sandbox_memory`. The original JSON
   array of qualified names also works. Optionally set
   `RUNNER_ALLOWANCE_THRESHOLD` in USD (default 295, maximum 300).

For example, these lines select three runner types.

```text
Actions Linux
Actions Linux Advanced 2-core
Actions macOS 3-core
```

The [billing identifiers](https://docs.github.com/en/billing/reference/product-and-sku-names)
are `actions_linux`, `actions_linux_2_core_advanced` and `actions_macos`.
GitHub [groups standard 3-core and 4-core macOS together](https://docs.github.com/en/billing/reference/actions-runner-pricing).
Use qualified identifiers from the report for additional names that differ
from their IDs beyond case, spaces and hyphens.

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
adding runners or products. If the report contains positive runner usage
but no positive Actions row matches, the check fails without writing.
Partial lists can still undercount. A successful empty report counts as
zero, which is normal at rollover.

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
