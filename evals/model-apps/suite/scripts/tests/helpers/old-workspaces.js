'use strict';
// Old-format workspaces: the app folder (spec and .maker-workspace) as the build route of today leaves it, kept as static fixtures
// so a later build, plan or download can be shown to reopen what an earlier version wrote, after the recordings that carry these
// folders today are re-recorded on another route and no longer do.
//
// Each fixture is copied from the header of one committed route-oracle recording whose scenario starts from an earlier run
// (setupSpec `prior`): its `inputs.files`, the folder the recorded command was started in. One recording is kept per distinct
// set of workspace files (FIXTURES), so each kind of state an old build leaves behind (receipts, managed bindings, a lock left by
// a killed run, page and web-resource receipts, the configuration create state) has a fixture. A fixture is a JSON file, not a
// folder tree: .maker-workspace is ignored by git (.gitignore `*-workspace/`), and the recordings hold the files the same way.
//
//   node scripts/tests/helpers/old-workspaces.js --write    writes the fixtures that are missing, never one already there
const { REPO_ROOT, PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { canonicalJson } = require(path.join(PLUGIN_ROOT, 'engine', 'contract', 'canonical.js'));

const REPO = path.resolve(REPO_ROOT);
const RECORDINGS = path.join(REPO, 'evals', 'model-apps', 'engine', 'recordings', 'route-oracle');
const DIR = path.join(__dirname, '..', 'fixtures', 'old-workspaces');

// One recording per distinct set of workspace files (ids aside) among the recordings whose command starts from an earlier run.
const FIXTURES = Object.freeze([
  'build/changed-only-unchanged', // receipts and an apply snapshot
  'build/command-state-new', // the receipts of a built app with no components
  'build/configuration-version-update', // the configuration create state
  'build/custom-api-described', // receipts and managed bindings
  'build/custom-api-lost-rerun', // managed bindings, no last-applied receipt
  'build/dashboard-declared-acknowledged-rerun', // a lock a killed run left, with a dashboard
  'build/form-declared-edited', // a form and view with managed bindings
  'build/interrupted-rerun-unsent', // a lock a killed run left, with a view
  'build/managed-create-killed-rerun', // a lock, a view and managed bindings
  'build/managed-create-resumed', // a lock and managed bindings
  'build/page-changed', // page ownership and published receipts
  'build/web-resource-receipt-rewrite', // an unconfirmed web resource receipt
  'build/workflow-rule-resumed', // a business rule and view with managed bindings
  'data/stage-warm', // a data stage's build log and status only
  'plan/plan-drift', // the full app: app, form, views, dashboard and their metadata
  'teardown/debt-publish-passes', // the managed bindings teardown reads alone
  'verify/captions-exported', // an app with a form, as verify reopens it
]);

const nameOf = (id) => id.replace('/', '-');
const fixturePath = (id) => path.join(DIR, `${nameOf(id)}.json`);
const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

// Hash the starting folder before adding per-file digests, so a frozen fixture can be tied to a recording by what it starts with.
const workspaceSha256 = ({ cwd, files }) => sha256(canonicalJson({ cwd, files }));
const workspaceOf = ({ cwd, files }) => ({ cwd, files: files.map(({ sha256: _digest, ...file }) => file) });

function recordingHeader(id) {
  const file = path.join(RECORDINGS, `${id}.jsonl`);
  return JSON.parse(fs.readFileSync(file, 'utf8').split('\n')[0]);
}

// A recording's file entry is { path, text } for a file, or { path, goneHolder } for a build lock whose holder process is gone
// (the recorder writes the lock with that holder when it sets the run up); both are kept as recorded, a text file with its digest.
function fixtureOf(id) {
  const header = recordingHeader(id);
  const { cwd, files } = header.inputs;
  return {
    description: `The folder ${header.operation} ${header.scenario} starts in, from its route-oracle recording; helpers/old-workspaces.js.`,
    source: { recording: `evals/model-apps/engine/recordings/route-oracle/${id}.jsonl`, workspaceSha256: workspaceSha256({ cwd, files }) },
    cwd,
    files: files.map((f) => (typeof f.text === 'string' ? { ...f, sha256: sha256(f.text) } : { ...f })),
  };
}

function readFixture(id) {
  return JSON.parse(fs.readFileSync(fixturePath(id), 'utf8'));
}

// Lays a fixture's files out under `run` (the `<run>` its paths start with) and returns the folder the command starts in. The
// recorder's own writer does it, so a lock entry is stamped for this machine as the killed run would have stamped it here.
function materialize(id, run) {
  const { cwd, files } = workspaceOf(readFixture(id));
  require('./route-oracle-recorder.js').writeInputs({ run }, files);
  return path.join(run, ...cwd.replace(/^<run>\/?/, '').split('/').filter(Boolean));
}

if (require.main === module && process.argv.includes('--write')) {
  fs.mkdirSync(DIR, { recursive: true });
  for (const id of FIXTURES) {
    if (fs.existsSync(fixturePath(id))) continue;
    fs.writeFileSync(fixturePath(id), `${JSON.stringify(fixtureOf(id), null, 2)}\n`);
    process.stdout.write(`wrote ${path.relative(REPO, fixturePath(id))}\n`);
  }
}

module.exports = { FIXTURES, fixturePath, fixtureOf, readFixture, materialize, sha256, workspaceOf, workspaceSha256 };
