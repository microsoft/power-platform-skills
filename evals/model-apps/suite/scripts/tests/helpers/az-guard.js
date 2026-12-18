'use strict';
// A stand-in `az` that the suite runners (scripts/run-tests.js) put first on the PATH of every test process. Production code whose
// token falls back to `az account get-access-token` (host/dataverse-auth.js readAzToken) when a test does not hand it a fake `getToken`
// fetched a real token on a signed-in developer machine and passed, and failed on a CI runner, where `az` is installed but signed out.
// With the stand-in found first, both machines see the same thing: a signed-out Azure CLI that exits 1 at once, and every call it
// answered recorded, so the run fails even when the test caught the failure and passed.
// What it catches: `az` started by name through a shell (cmd.exe, /bin/sh) or the plugin's process runner (host/process-runner.js), on
// Windows, Linux and macOS. On Windows the Azure CLI is `az.cmd`, which only a shell can start, so that is every way the real one is
// reached by name; the runner also makes sure `.CMD` is in PATHEXT, so a shell lookup finds the stand-in (withCmdInPathext).
// What it does not catch: a test that rebuilds PATH for its child, passes a full path to an `az`, or starts a different native
// executable named `az` (an `az.exe` later on PATH, started without a shell). A test that needs an `az` of its own does exactly that
// (in model-apps, helpers/fake-pac.js with name 'az'), and is not seen here.
// The same file is in model-apps and in pcf (scripts/validate-plugin-copies.js); each plugin's scripts/run-tests.js installs it.
//
// The stand-in is a shim in a folder of its own that starts this file with node (shimFor):
//   Windows  az.cmd   @"<node>" "<this file>" "<log>" %*      (host/process-runner.js starts a .cmd through cmd.exe, as it does the real az.cmd)
//   other    az       #!/bin/sh + exec "<node>" "<this file>" "<log>" "$@"   (mode 0755)
// Each call appends one JSON line to <log>: { "args": [...], "cwd": "..." }.
const fs = require('node:fs');
const path = require('node:path');

const NAME_IN_LOG = 'az-calls.jsonl';

if (require.main === module) {
  const [log, ...args] = process.argv.slice(2);
  fs.appendFileSync(log, `${JSON.stringify({ args, cwd: process.cwd() })}\n`);
  process.stderr.write(`az: not available while the plugin's tests run (az ${args.join(' ')}). A test must hand the code it drives a fake token (getToken) or put a fake az of its own on PATH.\n`);
  process.exit(1);
}

// The shim quotes each path in double quotes, and a cmd.exe line also expands `%`: a folder whose path has either cannot be written
// safely, so it is refused rather than quoted wrongly.
function assertQuotable(text, platform = process.platform) {
  if (/["%\r\n]/.test(text) || (platform !== 'win32' && /[$`\\]/.test(text))) throw new Error(`az guard: cannot quote ${JSON.stringify(text)} in a shim`);
  return text;
}

// PATH is split at `;` on Windows and at `:` elsewhere: a folder whose path has that character becomes two entries, neither of which
// holds the stand-in, and a test would find the next `az` on PATH instead. Such a folder is refused before any test starts.
function assertNoPathDelimiter(dir, platform = process.platform) {
  const delimiter = platform === 'win32' ? ';' : ':';
  if (dir.includes(delimiter)) {
    throw new Error(`az guard: the stand-in's folder ${JSON.stringify(dir)} has "${delimiter}", which splits PATH, so az would not be found there; run the tests with a temporary folder whose path has no "${delimiter}"`);
  }
  return dir;
}

// The shim's file name, text and mode for `quoted`, the three double-quoted paths (node, this file, the log).
function shimFor(platform, quoted) {
  if (platform === 'win32') return { name: 'az.cmd', text: `@${quoted} %*\r\n`, mode: null };
  return { name: 'az', text: `#!/bin/sh\nexec ${quoted} "$@"\n`, mode: 0o755 };
}

// The key a child sees for an environment variable: on Windows names are case-insensitive and Node passes the lexicographically first
// spelling (as host/process-runner.js envValue reads it); elsewhere the name itself.
function envKey(env, name, platform) {
  if (platform !== 'win32') return Object.prototype.hasOwnProperty.call(env, name) ? name : undefined;
  return Object.keys(env).filter((k) => k.toUpperCase() === name).sort()[0];
}

// cmd.exe looks a bare `az` up with the extensions in PATHEXT: one without `.CMD` (say `.EXE`) skips the stand-in's az.cmd. `.CMD` is
// put first when the list lacks it; a list that has it is left alone, and so is an absent or empty one, for which cmd.exe uses its own
// default list (`.COM;.EXE;.BAT;.CMD;...`), which has it.
function withCmdInPathext(env, platform = process.platform) {
  if (platform !== 'win32') return env;
  const key = envKey(env, 'PATHEXT', platform);
  const value = key === undefined ? '' : String(env[key]);
  if (!value || value.split(';').some((ext) => ext.trim().toUpperCase() === '.CMD')) return env;
  const out = {};
  for (const [name, v] of Object.entries(env)) if (name.toUpperCase() !== 'PATHEXT') out[name] = v;
  out.PATHEXT = `.CMD;${value}`;
  return out;
}

// Shown, not assumed: the first PATH entry the child sees is the stand-in's folder, and the stand-in is in it.
function assertResolves(env, guard, { platform = process.platform, exists = fs.existsSync } = {}) {
  const key = envKey(env, 'PATH', platform);
  const first = key === undefined ? '' : String(env[key]).split(platform === 'win32' ? ';' : ':')[0];
  if (first !== guard.dir || !exists(guard.shim)) {
    throw new Error(`az guard: the first PATH entry is ${JSON.stringify(first)}, not the stand-in's folder ${JSON.stringify(guard.dir)} holding ${JSON.stringify(guard.shim)}`);
  }
  return env;
}

// `env` as every test process gets it: the stand-in's folder first on PATH, `.CMD` in PATHEXT, and the result checked.
function guardedEnv(env, guard, { platform = process.platform, exists = fs.existsSync } = {}) {
  // Required here, not at the top: the stand-in runs this file as its program on every call, and does not need it.
  const { PLUGIN_ROOT } = require('./plugin-root.js');
  const { withPathFirst } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'process-runner.js'));
  return assertResolves(withCmdInPathext(withPathFirst(env, guard.dir, platform), platform), guard, { platform, exists });
}

/**
 * Makes the stand-in in a new folder under `parent`. A setup that fails removes that folder again before it throws.
 * @param {string} parent  a folder to make the guard's own folder in (not the suite's temporary folder, whose leftovers fail the run)
 * @returns {{ dir: string, shim: string, calls: () => Array<{ args: string[], cwd: string }>, remove: () => void }}
 */
function installAzGuard(parent) {
  const dir = fs.mkdtempSync(path.join(parent, 'plugin-az-guard-'));
  const remove = () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  try {
    assertNoPathDelimiter(dir);
    const log = path.join(dir, NAME_IN_LOG);
    const shim = shimFor(process.platform, [process.execPath, __filename, log].map((part) => `"${assertQuotable(part)}"`).join(' '));
    const file = path.join(dir, shim.name);
    fs.writeFileSync(file, shim.text, 'utf8');
    if (shim.mode !== null) fs.chmodSync(file, shim.mode);
    return {
      dir,
      shim: file,
      calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []),
      remove,
    };
  } catch (error) {
    remove();
    throw error;
  }
}

// What the run says when a test reached the stand-in: each call, what to do about it, and what the stand-in does not see. Nothing when
// there was none.
function reportAzCalls(calls) {
  if (calls.length === 0) return '';
  const lines = [`\n${calls.length} call(s) to the stand-in az while the suite ran (a test started az by name, through a shell or the plugin's process runner):`];
  for (const call of calls.slice(0, 20)) lines.push(`  az ${call.args.join(' ')}   (in ${call.cwd})`);
  if (calls.length > 20) lines.push(`  ... and ${calls.length - 20} more`);
  lines.push('A test that did not catch the failure reports "not available while the plugin\'s tests run" above. Hand the code it drives a fake token (getToken), or put a fake az of its own first on PATH.');
  lines.push('The stand-in does not see a test that rebuilds PATH for its child, passes a full path to an az, or starts a different native executable named az.');
  return `${lines.join('\n')}\n`;
}

/**
 * The suite (node-test-suite.js runNodeTestSuite: files, `{ cwd, stdio, env }`) with the stand-in first on the PATH of `env` (default:
 * this process's), for the suite runners. The guard's folder is made under `parent` and removed again whatever the run did; a setup
 * that fails throws before any test starts.
 * @returns {import('node:child_process').SpawnSyncReturns<Buffer> & { azCalls: Array<{ args: string[], cwd: string }> }}
 */
function runGuardedTestSuite(parent, files, { env = process.env, ...options } = {}) {
  // Required here, not at the top: the stand-in runs this file as its program on every call, and does not need it.
  const { runNodeTestSuite } = require('./node-test-suite.js');
  const guard = installAzGuard(parent);
  try {
    return Object.assign(runNodeTestSuite(files, { ...options, env: guardedEnv(env, guard) }), { azCalls: guard.calls() });
  } finally {
    try {
      guard.remove();
    } catch (error) {
      // A process a test left running can still hold a file in it. Say where the folder is, rather than lose the run's result.
      process.stderr.write(`could not remove the az guard's folder ${guard.dir}: ${error.message}\n`);
    }
  }
}

module.exports = {
  installAzGuard,
  reportAzCalls,
  runGuardedTestSuite,
  assertQuotable,
  assertNoPathDelimiter,
  shimFor,
  withCmdInPathext,
  assertResolves,
  guardedEnv,
};
