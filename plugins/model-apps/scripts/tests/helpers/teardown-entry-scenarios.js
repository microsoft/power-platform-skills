'use strict';
// The teardown command line's own choices on --apply, run end to end on the engine apply route by teardown-entry-golden.test.js over
// helpers/teardown-socket-run.js: each a scenario in the route oracle's shape (fixtures/route-oracle/teardown/scenarios.js `setup`,
// `answer`, `argv`), built on the recorded `no-debt` environment, with only its command line or its starting folder changed.
//   apply                 --apply --allow-destructive: the whole teardown;
//   no-allow              --apply without --allow-destructive: refused before any delete, the refusal listing what it would delete;
//   clear-workspace       --apply --allow-destructive --clear-workspace: the build's workspace is cleared after the clean run;
//   workspace-missing     --workspace naming a folder that is not there: made for the lease and the fence, removed after the clean run;
//   invalid-spec          a spec the structural validation refuses: nothing deleted, its errors answered.
const fs = require('node:fs');
const path = require('node:path');

const recorded = require('../fixtures/route-oracle/teardown/scenarios.js').scenarios;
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

const scenarios = {
  apply: { setup: base.setup, argv: [...TEARDOWN, '--allow-destructive'], answer: base.answer },
  'no-allow': { setup: base.setup, argv: TEARDOWN, answer: base.answer },
  'clear-workspace': { setup: base.setup, argv: [...TEARDOWN, '--allow-destructive', '--clear-workspace'], answer: base.answer },
  'workspace-missing': { setup: base.setup, argv: [...TEARDOWN, '--allow-destructive', '--workspace', path.join('.maker-workspace', 'nested', 'ws')], answer: base.answer },
  'invalid-spec': { setup: withoutPrefix, argv: [...TEARDOWN, '--allow-destructive'], answer: base.answer },
};

module.exports = { scenarios, ENVIRONMENT };
