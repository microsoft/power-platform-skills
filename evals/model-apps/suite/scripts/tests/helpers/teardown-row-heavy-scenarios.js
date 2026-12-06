'use strict';
// The teardown command line over a spec with many sample rows, for teardown-row-heavy.test.js: the recorded `no-debt` environment
// (fixtures/route-oracle/teardown/scenarios.js) and its spec with `count` distinct rows of contoso_project, written unformatted. These
// are measurements of memory and time, so they live outside the text golden (teardown-entry-golden.test.js): near a heap limit a run's
// ending depends on the Node version and the platform, which a golden of its exact output cannot hold.
//   row-heavy-apply    220,000 rows (a 5.8 MB file), --apply --allow-destructive;
//   row-heavy-preview  128,000 rows, the preview (no --apply).
const fs = require('node:fs');
const path = require('node:path');

const recorded = require('../fixtures/route-oracle/teardown/scenarios.js').scenarios;
const ENVIRONMENT = 'https://contoso.crm.dynamics.com';
const base = recorded['no-debt'];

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

const scenarios = {
  'row-heavy-apply': { setup: withSampleRows(220000), argv: ['--env', ENVIRONMENT, '--spec', '@app-spec.json', '--apply', '--allow-destructive'], answer: base.answer },
  // The preview hands the plan operation the whole spec, rows and all (host/app-teardown-plan.js planForTeardown), and the engine
  // copies it object by object on admission and again for the operation (engine/support/clone.js): some 15 s on Node 26 and 60–140 s
  // on Node 20 and 22, on the entry before the apply moved into the engine and after alike — so a run may take up to six minutes.
  'row-heavy-preview': { setup: withSampleRows(128000), argv: ['--env', ENVIRONMENT, '--spec', '@app-spec.json'], answer: base.answer, preview: true, runLimitMs: 360000 },
};

module.exports = { scenarios, ENVIRONMENT };
