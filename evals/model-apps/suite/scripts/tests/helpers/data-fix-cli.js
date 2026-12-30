'use strict';
// The real scripts/data-fix.js in a child process over the fake of data-fix-org.js (data-fix-org-preload.js); `mutate` changes the
// fake's rows between runs as another maker (or the service) would.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { PLUGIN_ROOT } = require('./plugin-root.js');
const { makeTempDir } = require('./temp-dirs.js');
const { ORIGIN, createDataFixOrg } = require('./data-fix-org.js');

function dataFixCli(org) {
  const appDir = makeTempDir('data-fix-cli-app-');
  const stateFile = path.join(makeTempDir('data-fix-cli-org-'), 'org.json');
  fs.writeFileSync(stateFile, JSON.stringify(org.snapshot()));
  const env = { ...process.env, FAKE_DATA_FIX_ORG: stateFile };
  delete env.NODE_TEST_CONTEXT;
  const read = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  return {
    appDir,
    read,
    mutate(change) {
      const state = read();
      const fake = createDataFixOrg({ seed: state });
      change(fake, state);
      fs.writeFileSync(stateFile, JSON.stringify({ ...state, ...fake.snapshot() }));
    },
    run(verb, args) {
      const r = spawnSync(process.execPath, ['--require', path.join(__dirname, 'data-fix-org-preload.js'), path.join(PLUGIN_ROOT, 'scripts', 'data-fix.js'), verb, '--env', ORIGIN, '--app-dir', appDir, ...args], { env, encoding: 'utf8' });
      // data-fix.js exits 0 or 1 and nothing else: a process that could not start, was killed, or crashed is the run's own failure,
      // named here, never a reading of the command's result (a CI run once read `out` as null, with nothing to say why).
      if (r.error || r.signal || (r.status !== 0 && r.status !== 1)) {
        throw new Error(`data-fix.js ${verb} did not run to its end: status ${r.status}, signal ${r.signal}, ${r.error ? r.error.message : 'no spawn error'}; stderr: ${String(r.stderr).slice(-1000)}`);
      }
      let out = null;
      try { out = JSON.parse(r.stdout); } catch { /* a usage error prints no JSON */ }
      return { status: r.status, out, text: r.stdout + r.stderr };
    },
  };
}
const planArgs = ['--table', 'contoso_ticket', '--filter', "contoso_status eq 'open'", '--set', JSON.stringify({ contoso_note: 'fixed' }), '--max-rows', '10'];

module.exports = { dataFixCli, planArgs };
