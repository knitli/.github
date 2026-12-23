// SPDX-FileCopyrightText: 2026 Knitli Inc. <knitli@knit.li>
//
// SPDX-License-Identifier: MIT OR Apache-2.0

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const source = readFileSync(new URL('../.github/workflows/claude-pr-reviewer.yml', import.meta.url), 'utf8');

// Lowest Claude Code version that may call each model, from
// https://code.claude.com/docs/en/model-config
const minimumClient = {
  'claude-opus-5-5': '2.1.280',
  'claude-sonnet-5-5': '2.1.284',
  'claude-haiku-5-5': '2.1.293',
};

const older = (a, b) => {
  const [x, y] = [a, b].map(v => v.split('.').map(Number));
  const at = x.findIndex((n, i) => n !== y[i]);
  return at !== -1 && x[at] < y[at];
};

function reviewerPair(text) {
  const model = text.match(/^      model:\n(?:        .*\n)*?        default: '([^']+)'$/m)?.[1];
  const client = text.match(/uses: anthropics\/claude-code-action@[a-f0-9]{40} # v[\d.]+, Claude Code (\d+\.\d+\.\d+)$/m)?.[1];
  assert.ok(model, 'the reviewer must name a default model');
  assert.ok(client, 'the action pin must record the Claude Code version it installs');
  assert.ok(minimumClient[model], `add the lowest Claude Code version for ${model}`);
  return { model, client, supported: !older(client, minimumClient[model]) };
}

test('the pinned Claude Code version supports the default model', () => {
  const pair = reviewerPair(source);
  assert.ok(pair.supported, `${pair.model} needs Claude Code ${minimumClient[pair.model]} or later; the pin installs ${pair.client}`);
});

test('the pair that failed from 2026-12-13 to 2026-12-23 is refused', () => {
  const broken = source.replace(/Claude Code \d+\.\d+\.\d+$/m, 'Claude Code 2.1.209');
  assert.notEqual(broken, source);
  assert.equal(reviewerPair(broken).supported, false);
});

function explain(messages) {
  const step = source.split('      - name: Say why the review failed\n')[1].split(/\n      (?:#|- name:)/)[0];
  const script = step.split('        run: |\n')[1].replace(/^ {10}/gm, '');
  const temp = mkdtempSync(join(tmpdir(), 'reviewer-reason-'));
  try {
    if (messages !== undefined) writeFileSync(join(temp, 'claude-execution-output.json'), messages);
    const run = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: process.env.PATH, RUNNER_TEMP: temp, EXECUTION_FILE: '', GITHUB_STEP_SUMMARY: join(temp, 'summary') } });
    assert.equal(run.status, 0, run.stderr);
    return { log: run.stdout, summary: readFileSync(join(temp, 'summary'), 'utf8') };
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
const failed = result => JSON.stringify([{ type: 'system', subtype: 'init' }, { type: 'result', subtype: 'success', is_error: true, result }]);

test('an API refusal is printed on one line', () => {
  const { log, summary } = explain(failed('API Error: 400 Claude Code 2.1.209 does not support this model\n::set-output name=x::y'));
  assert.equal(log.trimEnd().split('\n').length, 1);
  assert.match(log, /^::error title=Claude review did not run::API Error: 400 Claude Code 2\.1\.209 does not support this model /);
  assert.match(summary, /API Error: 400/);
});

test('any other output stays hidden', () => {
  for (const messages of [failed('private repository text'), '[]', 'not json', undefined]) {
    const { log, summary } = explain(messages);
    assert.doesNotMatch(log + summary, /private/);
    assert.match(log, /Claude stopped without an API error/);
  }
});
