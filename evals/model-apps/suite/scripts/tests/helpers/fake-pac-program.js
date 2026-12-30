'use strict';
// The program behind a fake `pac` (helpers/fake-pac.js puts it on PATH): it records its arguments and answers what the test configured.
//
// The configuration is a JSON file named by FAKE_PAC_CONFIG:
//   { "log": "<file the calls are appended to, one JSON object per line>",
//     "responses": [ { "match": ["solution", "create-settings"],        the leading arguments a call must have
//                      "status": 0, "stdout": "…", "stderr": "…",
//                      "writeFlag": "--settings-file", "writeContent": "<text>",   write this text at the path that flag names (what pac does)
//                      "snapshot": ["--settings-file", "--path"],   record what these flags' files held (text, a package's size, and the permission bits of the file and of its folder)
//                      "echoValueOf": "--settings-file" } ] }       say `{{value}}` in stdout and stderr as the first environment variable value the file that flag names holds at the time of the call — what a pac that
//                                                                  quotes the file it reads does
// `{{generation}}` in a response's stdout is the number of this call among the calls that answered with it (1, 2, …): a fake `az` that hands
// out a NEW token each time it is asked, as a refresh does, so a test can tell which token a request carried. Each number is taken by
// creating a file `generation-<n>` beside the log with `wx` (it fails when the file is there), so two calls made at once never share one.
// `"sequence": [ { "status", "stdout", "stderr" }, … ]` answers the n-th call that matches its response with its n-th entry, and every call after the last
// with the last: a fake `az` whose token can be had, then not, then had again, as a credential service that is briefly unavailable
// behaves. The calls are numbered the way `{{generation}}` numbers them, by files `sequence-<response>-<n>` beside the log.
// A call no response matches exits 9, so a script that runs a pac command a test did not expect fails loudly.
//
// Two ways to run: as a script (`node fake-pac-program.js <pac's arguments>`), and — behind a launcher the process runner starts directly (fake-pac.js, launcher
// 'forwarder') — `--require`d by a node.exe that is named pac.launcher.exe: node was handed pac's arguments where it expects a script, and this file answers for pac
// and exits before node looks for one. node has already made its first argument an absolute path, so what pac was given is that path's file name ('model',
// 'solution', 'connection': pac's first argument is never a path). Every other node process that inherits the option — the script under test — does nothing here.
const fs = require('node:fs');
const path = require('node:path');

const asLauncher = /^pac\.launcher\.exe$/i.test(path.basename(process.execPath));
if (require.main !== module && !asLauncher) return;

const config = JSON.parse(fs.readFileSync(process.env.FAKE_PAC_CONFIG, 'utf8'));
const args = asLauncher ? [path.basename(process.argv[1]), ...process.argv.slice(2)] : process.argv.slice(2);
const matched = config.responses.find((r) => r.match.every((m, i) => args[i] === m));
const taken = (prefix) => {
  for (let n = 1; ; n += 1) {
    try {
      fs.closeSync(fs.openSync(path.join(path.dirname(config.log), `${prefix}-${n}`), 'wx'));
      return n;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
};
const response = matched && Array.isArray(matched.sequence)
  ? { ...matched, ...matched.sequence[Math.min(taken(`sequence-${config.responses.indexOf(matched)}`), matched.sequence.length) - 1] }
  : matched;

const call = { args };
// What a pac that quotes the settings file it reads would say: the first environment variable's value, from the file as it is at the time of the call.
let echoed = '';
if (response) {
  call.snapshots = {};
  for (const flag of response.snapshot || []) {
    const file = args[args.indexOf(flag) + 1];
    try {
      const bytes = fs.readFileSync(file);
      const permissions = (target) => (fs.statSync(target).mode & 0o777).toString(8);
      call.snapshots[flag] = { bytes: bytes.length, text: bytes.toString('utf8').slice(0, 20000), mode: permissions(file), dirMode: permissions(path.dirname(file)) };
    } catch {
      call.snapshots[flag] = null;
    }
  }
  if (response.echoValueOf) {
    try {
      const settings = JSON.parse(fs.readFileSync(args[args.indexOf(response.echoValueOf) + 1], 'utf8'));
      echoed = String(((settings.EnvironmentVariables || []).find((entry) => typeof entry.Value === 'string') || {}).Value || '');
    } catch {
      echoed = '';
    }
  }
}
let generation = null;
if (response && /\{\{generation\}\}/.test(response.stdout || '')) {
  for (let n = 1; generation === null; n += 1) {
    try {
      fs.closeSync(fs.openSync(path.join(path.dirname(config.log), `generation-${n}`), 'wx'));
      generation = n;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  call.generation = generation;
}
fs.appendFileSync(config.log, `${JSON.stringify(call)}\n`);

if (!response) {
  process.stderr.write(`fake pac: no response for: ${args.join(' ')}\n`);
  process.exit(9);
}
if (response.writeFlag) fs.writeFileSync(args[args.indexOf(response.writeFlag) + 1], response.writeContent);
if (response.stdout) process.stdout.write(response.stdout.replace(/\{\{value\}\}/g, () => echoed).replace(/\{\{generation\}\}/g, () => String(generation)));
if (response.stderr) process.stderr.write(response.stderr.replace(/\{\{value\}\}/g, () => echoed));
process.exit(response.status || 0);
