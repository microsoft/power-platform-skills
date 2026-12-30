'use strict';
// Stand-ins for `az` and `pac` that a test puts first on its child's PATH, for a run of a real pcf command with no real CLI behind it.
//   az   signed out: exits 1 with the Azure CLI's own sign-in error on stderr, as `az account get-access-token` does for a signed-out user.
//        Signed in when the child's env has PCF_FAKE_AZ_TOKEN: `az account get-access-token` then prints that value, as `-o tsv` does.
//   pac  exits 0 with one line on stdout, as a `pac pcf push` that succeeded (the push itself is not what such a test checks).
//        With PCF_FAKE_PAC in the child's env — JSON `{ "status": 1, "stdout": "…", "stderr": "…" }` — it prints those texts and exits
//        with that status instead: a push that failed, saying what the test chose.
// Each is a shim in a folder of its own that starts this file with node and its name (the same shapes as helpers/az-guard.js):
//   Windows  az.cmd   @"<node>" "<this file>" az %*      (host/process-runner.js starts a .cmd through cmd.exe, as it does the real az.cmd)
//   other    az       #!/bin/sh + exec "<node>" "<this file>" az "$@"   (mode 0755)
// The suite's own stand-in for az (helpers/az-guard.js) records every call it answers and fails the run on it; a folder put before it
// on PATH is not seen there, which is what a test that wants a signed-out az of its own does.
const fs = require('node:fs');
const path = require('node:path');

if (require.main === module) {
  const name = process.argv[2];
  if (name === 'az') {
    if (process.env.PCF_FAKE_AZ_TOKEN && process.argv.includes('get-access-token')) {
      process.stdout.write(`${process.env.PCF_FAKE_AZ_TOKEN}\n`);
      process.exit(0);
    }
    process.stderr.write("ERROR: Please run 'az login' to setup account.\n");
    process.exit(1);
  }
  if (name === 'pac' && process.env.PCF_FAKE_PAC) {
    const said = JSON.parse(process.env.PCF_FAKE_PAC);
    // Synchronous writes to the descriptors: the texts are whole in the pipe before the exit, on every platform.
    if (said.stdout) fs.writeSync(1, said.stdout);
    if (said.stderr) fs.writeSync(2, said.stderr);
    process.exit(said.status || 0);
  }
  process.stdout.write(`fake ${name}: ${process.argv.slice(3).join(' ')}\n`);
  process.exit(0);
}

// Variables a run of the suite (or the shell it was started from) may carry that would change what the child does or where it writes:
// another fixture's answers (PCF_FAKE_*), telemetry switches and test probes (POWER_PLATFORM_SKILLS_* — TELEMETRY_TEST_EMIT, FAKE_HTTPS,
// IKEY, CONFIG_DIR), a preload (NODE_OPTIONS), the test runner's mark (NODE_TEST_CONTEXT, set again below to a fixed value) and a
// coverage run's folder (NODE_V8_COVERAGE: node would write the child's coverage there, outside the test's folder). None is passed
// on: what the child sees is set here.
const AMBIENT = /^(PCF_FAKE_|POWER_PLATFORM_SKILLS_|NODE_OPTIONS$|NODE_TEST_CONTEXT$|NODE_V8_COVERAGE$)/i;
// Where a child would read or write per-user state (pcf's telemetry config and its local mirror, the Azure CLI's profile) or scratch
// files: all point into the test's folder, so a child writes nothing outside it.
const HOME_KEYS = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'AZURE_CONFIG_DIR'];
const TEMP_KEYS = ['TEMP', 'TMP', 'TMPDIR'];

/**
 * An environment for a child pcf command, isolated in `root` (a folder the test made and removes): the stand-ins in `root/cli`, first on
 * PATH (with `.CMD` in PATHEXT); every home and config folder in `root/home` and every temp folder in `root/tmp`; telemetry off (no event,
 * no local mirror); no ambient fixture variable and no coverage folder.
 * `extra` is applied last (the test's own PCF_FAKE_* answers). `base` is the environment it starts from: this process's, unless a test
 * gives the one a run outside node --test, or under coverage, would have.
 * @param {string} root
 * @param {NodeJS.ProcessEnv} [extra]
 * @param {NodeJS.ProcessEnv} [base]
 * @returns {{ env: NodeJS.ProcessEnv, cli: string, home: string }}
 */
function fakeCliEnv(root, extra = {}, base = process.env) {
  // Required here, not at the top: the shim runs this file as its program on every call, and does not need them.
  const { shimFor, withCmdInPathext } = require('./az-guard.js');
  const { withPathFirst } = require('../../host/process-runner.js');
  const cli = path.join(root, 'cli');
  const home = path.join(root, 'home');
  fs.mkdirSync(cli, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  for (const name of ['az', 'pac']) {
    const quoted = [process.execPath, __filename].map((part) => `"${part}"`).join(' ');
    const shim = shimFor(process.platform, `${quoted} ${name}`);
    const file = path.join(cli, shim.name.replace(/^az/, name));
    fs.writeFileSync(file, shim.text);
    if (shim.mode !== null) fs.chmodSync(file, shim.mode);
  }
  const temp = path.join(root, 'tmp');
  fs.mkdirSync(temp, { recursive: true });
  const env = {};
  for (const [name, value] of Object.entries(base)) {
    // Windows names are case-insensitive: drop every spelling of a home or temp key, so the one set below is the only one the child sees.
    const upper = name.toUpperCase();
    if (!AMBIENT.test(name) && !HOME_KEYS.includes(upper) && !TEMP_KEYS.includes(upper)) env[name] = value;
  }
  for (const name of HOME_KEYS) env[name] = home;
  for (const name of TEMP_KEYS) env[name] = temp;
  Object.assign(env, {
    POWER_PLATFORM_SKILLS_CONFIG_DIR: home,
    POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1',
    POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
    // lib/telemetry/skill-completed.js emits nothing while NODE_TEST_CONTEXT is set (and TELEMETRY_TEST_EMIT is not, which AMBIENT
    // drops). The opt-out above stops only the sending: without this a push would still start the dispatcher and write its local
    // mirror. Set here, not inherited, so the child is quiet whether or not the test itself was started by node --test.
    NODE_TEST_CONTEXT: 'child',
    ...extra,
  });
  return { env: withCmdInPathext(withPathFirst(env, cli, process.platform), process.platform), cli, home };
}

/**
 * The file a bare `name` resolves to for a child started with `env`: the first PATH folder holding it (on Windows with an extension
 * from PATHEXT, as cmd.exe and host/process-runner.js look it up), or null.
 * @param {NodeJS.ProcessEnv} env
 * @param {string} name
 * @returns {string|null}
 */
function resolveOnPath(env, name, platform = process.platform) {
  const read = (key) => {
    const found = Object.keys(env).filter((k) => (platform === 'win32' ? k.toUpperCase() === key : k === key)).sort()[0];
    return found === undefined ? '' : String(env[found]);
  };
  const exts = platform === 'win32' ? read('PATHEXT').split(';').filter(Boolean) : [''];
  for (const dir of read('PATH').split(platform === 'win32' ? ';' : ':').filter(Boolean)) {
    for (const ext of exts) {
      const file = path.join(dir, `${name}${ext}`);
      if (fs.existsSync(file)) return file;
    }
  }
  return null;
}

function writeFakeNetRoutes(root, routes) {
  // FormXML can exceed the launch budget. Keep the same JSON in this run's
  // private directory, outside the folders scanned for outputs.
  const file = path.join(root, 'routes.json');
  fs.writeFileSync(file, JSON.stringify(routes), 'utf8');
  return file;
}

function spawnFakeCli(args, options) {
  // Enforce Linux's 128 KiB per-string limit even on hosts that accept larger
  // fixtures. Leave headroom for pointer overhead and the host's exec limit.
  const stringLimit = 128 * 1024;
  const totalLimit = 1024 * 1024;
  let total = 0;
  let largest = { name: '', bytes: 0 };
  const count = (name, value) => {
    const bytes = Buffer.byteLength(value, 'utf8') + 1; // Include the terminating NUL.
    if (bytes > stringLimit) {
      throw new Error(`Child launch: ${name} is ${bytes} bytes, exceeding ${stringLimit} bytes`);
    }
    if (bytes > largest.bytes) largest = { name, bytes };
    total += bytes;
  };
  count('executable', process.execPath);
  args.forEach((value, i) => count(`argument ${i + 1}`, value));
  for (const [name, value] of Object.entries(options.env ?? process.env)) {
    if (value !== undefined) count(`environment variable ${name}`, `${name}=${value}`);
  }
  if (total > totalLimit) {
    throw new Error(`Child launch: arguments and environment total ${total} bytes, exceeding ${totalLimit} bytes (largest: ${largest.name}, ${largest.bytes} bytes)`);
  }
  return require('node:child_process').spawnSync(process.execPath, args, options);
}

module.exports = { fakeCliEnv, resolveOnPath, spawnFakeCli, writeFakeNetRoutes };