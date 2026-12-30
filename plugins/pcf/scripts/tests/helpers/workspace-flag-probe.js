'use strict';
// Shared by pcf-inventory.test.js and pcf-verify-cli.test.js. `--workspace` is no longer documented, but a call written for the
// released version still passes it, so both scripts must answer such a call exactly as they answer the same call without it.
// The scripts run as real processes over the fake org (fake-org-client-preload.js), so nothing between the flag and the disk is
// stubbed, and `cwd` can be checked afterwards for anything the flag made them write.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PRELOAD = path.join(__dirname, 'fake-org-client-preload.js');

// What a call that gives `--workspace` no value has always printed on its last line (after the usage text) and exited with.
// Pinned as released so that nobody makes the flag tolerate a missing value by accident.
const MISSING_VALUE_MESSAGE = '--workspace requires a value — accepted and ignored (pcf writes no SDK metadata cache)';

function runScript(scriptPath, args, { cwd, env = {} }) {
  const ran = spawnSync(process.execPath, ['--require', PRELOAD, scriptPath, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1', ...env },
    timeout: 60000,
  });
  return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr };
}

// `baseArgs` begins with `--env <url>`: the "middle" form puts the flag between that pair and the rest. The caller names the flag
// (`'--workspace'`) in its own file, because the capability ledger finds which test passes a flag by reading the flags quoted there.
function workspaceForms(flag, baseArgs, workspace) {
  const other = `${workspace}-other`;
  const head = baseArgs.slice(0, 2);
  const rest = baseArgs.slice(2);
  return {
    'value at the end': [...baseArgs, flag, workspace],
    'value at the start': [flag, workspace, ...baseArgs],
    'value in the middle': [...head, flag, workspace, ...rest],
    '=value at the end': [...baseArgs, `${flag}=${workspace}`],
    '=value at the start': [`${flag}=${workspace}`, ...baseArgs],
    '=value in the middle': [...head, `${flag}=${workspace}`, ...rest],
    'repeated': [flag, workspace, ...head, `${flag}=${other}`, ...rest, flag, other],
  };
}

function assertWorkspaceFlagIsIgnored(scriptPath, flag, baseArgs, { env } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pcf-workspace-flag-'));
  try {
    const without = runScript(scriptPath, baseArgs, { cwd, env });
    assert.deepEqual(fs.readdirSync(cwd), [], 'the call without the flag writes nothing');
    for (const [form, args] of Object.entries(workspaceForms(flag, baseArgs, path.join(cwd, 'ws')))) {
      const ran = runScript(scriptPath, args, { cwd, env });
      assert.equal(ran.status, without.status, `${form}: exit code`);
      assert.equal(ran.stdout, without.stdout, `${form}: stdout`);
      assert.equal(ran.stderr, without.stderr, `${form}: stderr`);
      assert.deepEqual(fs.readdirSync(cwd), [], `${form}: no --workspace folder and no .maker-workspace`);
    }
    return without;
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

function assertMissingWorkspaceValueIsRefused(scriptPath, flag, baseArgs) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pcf-workspace-flag-'));
  try {
    const forms = {
      'bare, last': [...baseArgs, flag],
      'bare, first': [flag, ...baseArgs],
      'empty after =': [...baseArgs, `${flag}=`],
      'empty argument': [...baseArgs, flag, ''],
    };
    for (const [form, args] of Object.entries(forms)) {
      const ran = runScript(scriptPath, args, { cwd });
      assert.equal(ran.status, 1, `${form}: exit code`);
      assert.equal(ran.stdout, '', `${form}: stdout`);
      assert.ok(ran.stderr.endsWith(`\n${MISSING_VALUE_MESSAGE}\n`), `${form}: stderr ends with the exact diagnostic and one newline, got ${JSON.stringify(ran.stderr.slice(-120))}`);
      assert.match(ran.stderr, /^Usage:\n/, `${form}: usage precedes the message`);
      assert.deepEqual(fs.readdirSync(cwd), [], `${form}: nothing written`);
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

module.exports = { assertWorkspaceFlagIsIgnored, assertMissingWorkspaceValueIsRefused };
