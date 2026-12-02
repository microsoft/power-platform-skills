'use strict';
// The teardown command line's own choices on --apply, run end to end on the engine apply route by teardown-entry-golden.test.js over
// helpers/teardown-socket-run.js: each a scenario in the route oracle's shape (fixtures/route-oracle/teardown/scenarios.js `setup`,
// `answer`, `argv`), built on the recorded `no-debt` environment, with only its command line or its starting folder changed.
//   apply                 --apply --allow-destructive: the whole teardown;
//   no-allow              --apply without --allow-destructive: refused before any delete, the refusal listing what it would delete;
//   clear-workspace       --apply --allow-destructive --clear-workspace: the build's workspace is cleared after the clean run;
//   workspace-missing     --workspace naming a folder that is not there: made for the lease and the fence, removed after the clean run;
//   invalid-spec          a spec the structural validation refuses: nothing deleted, its errors answered;
//   *-1e400               the literal `1e400` (unquoted) in app.description, app.name or solution.uniqueName: JSON.parse reads it as
//                         Infinity, which a JSON copy of the spec would turn into null — so the spec the validation reads and the one
//                         the deletes read must be the same object; with the quoted string "Infinity" and with null as controls (description-infinity-string, description-null);
//   large-spec-small-heap one inline web resource of 31 MiB, run under a heap of 80 MB: no second whole copy of the spec;
//   row-heavy-small-heap  220,000 sample rows of one table (a 5.8 MB file), applied under a heap of 96 MB: the rows are never copied
//                         through the engine; row-heavy-preview: 128,000 rows, the preview under a heap of 80 MB;
//   delete-failing-midway the route oracle's `failure-midway`: a delete refused midway, the run stopped there;
//   nothing-to-delete     every lookup finds nothing: nothing deleted;
//   held-build-lease      another machine's build holds the app's build lock: refused before any delete;
//   preview               no --apply: the read-only preview over the same environment.
const fs = require('node:fs');
const path = require('node:path');

const recorded = require('../fixtures/route-oracle/teardown/scenarios.js').scenarios;
const { buildLockName } = require('../../lib/app-operation-lease.js');
const { appUniqueName } = require('../../../engine/contract/app-unique-name.js');
const ENVIRONMENT = 'https://contoso.crm.dynamics.com';
const base = recorded['no-debt'];
const TEARDOWN = ['--env', ENVIRONMENT, '--spec', '@app-spec.json', '--apply'];

function withoutPrefix({ runDir }) {
  base.setup({ runDir });
  const file = path.join(runDir, 'app', 'app-spec.json');
  const spec = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete spec.solution.publisherPrefix;
  fs.writeFileSync(file, `${JSON.stringify(spec, null, 2)}\n`);
}

// The recorded spec with one member's value written as raw JSON text (`1e400`, which no JSON.stringify can write), in place.
function specWith(edit, raw) {
  return ({ runDir }) => {
    base.setup({ runDir });
    const file = path.join(runDir, 'app', 'app-spec.json');
    const spec = JSON.parse(fs.readFileSync(file, 'utf8'));
    // A spec already in the current shape (schemaVersion 2), so the value reaches the validation as the file wrote it.
    spec.schemaVersion = 2;
    const marker = 'raw value';
    edit(spec, marker);
    fs.writeFileSync(file, `${JSON.stringify(spec, null, 2).split(JSON.stringify(marker)).join(raw)}\n`);
  };
}
const description = (spec, v) => { spec.app.description = v; };

function withLargeResource({ runDir }) {
  base.setup({ runDir });
  const file = path.join(runDir, 'app', 'app-spec.json');
  const spec = JSON.parse(fs.readFileSync(file, 'utf8'));
  spec.schemaVersion = 2;
  spec.webResources = [{ name: 'contoso_notes.js', type: 'js', content: `/*${'w'.repeat(31 * 1048576)}*/` }];
  fs.writeFileSync(file, JSON.stringify(spec));
}

// The recorded spec with `count` distinct sample rows of contoso_project, written unformatted.
function withSampleRows(count) {
  return ({ runDir }) => {
    base.setup({ runDir });
    const file = path.join(runDir, 'app', 'app-spec.json');
    const spec = JSON.parse(fs.readFileSync(file, 'utf8'));
    spec.schemaVersion = 2;
    spec.sampleData = { contoso_project: Array.from({ length: count }, (_, i) => ({ contoso_name: `P${i}` })) };
    fs.writeFileSync(file, JSON.stringify(spec));
  };
}

// The recorded environment holds no web resource of that name: its lookup finds none.
function noNotesResource(req, shared) {
  if (req.method === 'GET' && /^\/webresourceset\?.*name eq 'contoso_notes\.js'/.test(req.path)) return EMPTY;
  return base.answer(req, shared);
}

// Another machine's build holds the app's build lock (lib/app-operation-lease.js): a stamp of another host is never judged gone, so the
// teardown is refused, whatever runs here. Fixed bytes, so the golden's digest of the lock is the same on every run.
function withHeldLease({ runDir }) {
  base.setup({ runDir });
  const spec = JSON.parse(fs.readFileSync(path.join(runDir, 'app', 'app-spec.json'), 'utf8'));
  const dir = path.join(runDir, 'app', '.maker-workspace');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, buildLockName(appUniqueName(spec))), JSON.stringify({ v: 1, pid: 4242, at: 1735689600000, host: 'another-build-machine', platform: 'linux', rnd: 'held' }));
}

// Every read of the app's own artifacts finds nothing: a collection query is empty, and a record or a definition of its own (by id, or
// named `contoso_…`) is not there — a function's own collection (`RetrieveUnpublishedMultiple()`) is a collection — (Dataverse's 404 for a missing record). The platform's own definitions (`EntityDefinitions(LogicalName=
// 'webresource')`) are answered as recorded.
const EMPTY = { status: 200, headers: { 'Content-Type': 'application/json; odata.metadata=minimal', 'OData-Version': '4.0' }, body: JSON.stringify({ value: [] }) };
const MISSING = { status: 404, headers: { 'Content-Type': 'application/json; odata.metadata=minimal', 'OData-Version': '4.0' }, body: JSON.stringify({ error: { code: '0x80040217', message: 'Does Not Exist' } }) };
function nothingThere(req, shared) {
  // A delete sent without a read first (a table's) finds nothing to delete either.
  if (req.method === 'DELETE') return MISSING;
  if (req.method !== 'GET') return base.answer(req, shared);
  const [where] = req.path.split('?');
  if (/\([^)]+\)/.test(where)) return /contoso|[0-9a-f]{8}-[0-9a-f]{4}-/i.test(where) ? MISSING : base.answer(req, shared);
  return EMPTY;
}

const scenarios = {
  apply: { setup: base.setup, argv: [...TEARDOWN, '--allow-destructive'], answer: base.answer },
  'no-allow': { setup: base.setup, argv: TEARDOWN, answer: base.answer },
  'clear-workspace': { setup: base.setup, argv: [...TEARDOWN, '--allow-destructive', '--clear-workspace'], answer: base.answer },
  'workspace-missing': { setup: base.setup, argv: [...TEARDOWN, '--allow-destructive', '--workspace', path.join('.maker-workspace', 'nested', 'ws')], answer: base.answer },
  'invalid-spec': { setup: withoutPrefix, argv: [...TEARDOWN, '--allow-destructive'], answer: base.answer },
  'description-1e400': { setup: specWith(description, '1e400'), argv: [...TEARDOWN, '--allow-destructive'], answer: base.answer },
  'name-1e400': { setup: specWith((spec, v) => { spec.app.name = v; }, '1e400'), argv: [...TEARDOWN, '--allow-destructive'], answer: base.answer },
  'unique-name-1e400': { setup: specWith((spec, v) => { spec.solution.uniqueName = v; }, '1e400'), argv: [...TEARDOWN, '--allow-destructive'], answer: base.answer },
  'description-infinity-string': { setup: specWith(description, '"Infinity"'), argv: [...TEARDOWN, '--allow-destructive'], answer: base.answer },
  'description-null': { setup: specWith(description, 'null'), argv: [...TEARDOWN, '--allow-destructive'], answer: base.answer },
  'large-spec-small-heap': { setup: withLargeResource, argv: [...TEARDOWN, '--allow-destructive'], answer: noNotesResource, execArgv: ['--max-old-space-size=80'] },
  'delete-failing-midway': recorded['failure-midway'],
  // 96 MB, not the 80 of the other two: the apply runs on the engine, whose code the process now also holds (some 7 MB live,
  // host/engine-node-core.js and what it loads). The run keeps some 65–69 MB live at its peak on Node 20 and 22 — over 80 MB on Node
  // 20, which ended it out of memory. At 96 MB an apply that handed the engine the rows (the spec as read, not withoutSampleRows) still
  // runs out of memory before its first request, on both, so this still tells the two apart.
  'row-heavy-small-heap': { setup: withSampleRows(220000), argv: [...TEARDOWN, '--allow-destructive'], answer: base.answer, execArgv: ['--max-old-space-size=96'] },
  // The preview hands the plan operation the whole spec, rows and all (host/app-teardown-plan.js planForTeardown, as the command line's
  // run did before the apply moved into the engine), and the engine copies it object by object on admission and again for the
  // operation (engine/support/clone.js): under this heap that takes 75–140 s on one machine, the entry before and after the move alike
  // — past the 90 s every other run is held to on a slower runner. So this run alone is given longer; what it pins is unchanged.
  'row-heavy-preview': { setup: withSampleRows(128000), argv: ['--env', ENVIRONMENT, '--spec', '@app-spec.json'], answer: base.answer, preview: true, execArgv: ['--max-old-space-size=80'], runLimitMs: 360000 },
  'nothing-to-delete': { setup: base.setup, argv: [...TEARDOWN, '--allow-destructive'], answer: nothingThere },
  'held-build-lease': { setup: withHeldLease, argv: [...TEARDOWN, '--allow-destructive'], answer: base.answer },
  preview: { setup: base.setup, argv: ['--env', ENVIRONMENT, '--spec', '@app-spec.json'], answer: base.answer, preview: true },
};

module.exports = { scenarios, ENVIRONMENT };
