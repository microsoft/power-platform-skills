'use strict';
// data.plan on a hosted engine: what adding the spec's sample rows would do in the environment NOW, by the sample-data step alone, as data.add
// runs it: no table, column or status reason is made first. The command line's data.plan
// (data-plan.js) counts the rows of a spec and asks the environment nothing; a hosted engine runs this file under the same id instead
// (catalog/data.plan.json `hostedModule`), so the command line's operation, its description and what it loads stay as they were.
//
// A NATIVE operation: it runs over the host's invocation ports (native-views.js) and is handed one view, a read session - no write, no
// publish, no record. The plan itself is build/live-data-plan.js, which calls the sample-data step's own matching and value resolution.
//
// The rows are IN the request here, unlike data-plan.js: the request policy (contract/request-policy.js judgeSpec) decides on the spec it is
// handed, and rows read from anywhere else would pass by its rules for sample data (keyed, at most 200 a table) and the server's
// `enabledKinds`. Those same rules keep the request small.
//
// WHAT AN APPROVAL IS BOUND TO is `approval`, whole: the environment, the app and its solution, and for each table its id, key and owner, the
// option values used with their live labels, the status reasons with their live values and states, what becomes of a row that was renamed, the rows to add as they would be sent, and the ids of those already there. It is in the
// answer only when `status` is 'ready', so an answer with anything undecided has nothing to approve. The engine signs nothing: the host
// binds its own receipt to it, and plans again before it writes. No schema can say that a list lost an entry, so before it is answered the approval is
// compared with the plan it was made from (build/live-data-approval.js); one that is not the whole plan is a failure.

const { R } = require('../contract/result-schema.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { migrateAppSpec, validateAppSpec } = lazyFunctions(() => require('../contract/app-spec.js'));
const { planSampleData } = lazyFunctions(() => require('../build/live-data-plan.js'));
const { approvalGap } = lazyFunctions(() => require('../build/live-data-approval.js'));

const ROW_STATES = Object.freeze(['present', 'missing', 'undecided']);
const DECIDED = Object.freeze(['present', 'missing']); // what an approval's row can be
const OWNERS = Object.freeze(['app', 'other']);
// A status reason the rows name, as the live table has it. `differs`: the value or state the spec's author wrote for it, where that is another one.
// A table leaves the list out where its rows name none that is decided; of one that is not, `undecided` or `stops` says so.
const STATUS_REASONS = R.list(R.object({
  reason: R.authored, label: R.text, value: R.scalar, state: R.count,
  differs: R.list(R.object({ what: R.engine(['value', 'state']), spec: R.scalar }, { always: ['what', 'spec'] })),
}, { always: ['reason', 'label', 'value', 'state', 'differs'] }));
const RENAMED = Object.freeze(['adopt', 'add', 'stop']);
const REASONS = Object.freeze(['forbidden', 'failed', 'partial', 'limit', 'ambiguous', 'no-key', 'value', 'refused', 'no-bulk']);

module.exports = {
  id: 'data.plan',
  summary: 'Preview what adding the spec\'s sample data would do in the environment now: each table, how its rows are found, and which are there, missing or not decided. Reads only.',
  mutates: false,
  native: true,
  views: ['session.read'],
  capabilities: [],
  conditionalCapabilities: [],
  // The App Spec contract's URL rules need the host's parser, and validation the running plugin's version (services.js).
  services: ['url', 'facts'],
  conditionalServices: [],
  uses: ['failure'],
  features: 'spec',
  input: {
    type: 'object',
    required: ['spec'],
    properties: {
      spec: { type: 'object', description: 'the App Spec, with its sampleData' },
    },
  },
  async run({ input, ports, facts, failure, CODES, copy }) {
    const spec = migrateAppSpec(input.spec);
    const validation = validateAppSpec(spec, { profile: 'deploy' }, facts);
    if (!validation.ok) return failure(CODES.SPEC_INVALID, 'the App Spec is not valid, so its sample data was not planned', { details: { errors: validation.errors } });
    const app = appUniqueName(spec);
    const nothing = (message) => failure(CODES.OPERATION_FAILED, message, { outcome: 'nothing' });
    const outcome = await ports.session.read(async (sessions, themes, bindApp, origin) => {
      if (!bindApp({ uniqueName: app })) return { refusal: nothing(`app '${app}' is not the app the host opened this plan for, so nothing was read`) };
      return { origin, plan: await planSampleData(spec, sessions.app.dataverse) };
    });
    for (const owner of outcome.retained) owner.release();
    if (outcome.status !== 'ok' || outcome.leaks.length || outcome.retained.length || outcome.quarantined.length) {
      if (outcome.status === 'failed' && outcome.error) throw outcome.error;
      return nothing(outcome.status !== 'ok' ? `the read session ended ${outcome.status}` : 'the read session did not close clean, so the plan is not answered');
    }
    if (outcome.value.refusal) return outcome.value.refusal;
    const { origin, plan } = outcome.value;
    const { status, tables, bound } = plan;
    const gap = approvalGap(plan);
    if (gap !== null) return nothing(`what an approval would hold is not the plan (${gap}), so the plan is not answered`);
    return copy.owned({ status, tables, ...(bound ? { approval: { environment: origin, app, solution: spec.solution.uniqueName, tables: bound } } : {}) });
  },
  // The answer (result-schema.js). Names, row numbers and values of the spec are the caller's own; what the environment said is the ids,
  // the entity set and the option labels in `approval`, which the caller asked for. A failed read is a reason of the closed list, never its text.
  // A person approves by this answer, so it says what is always there: a plan that lost a part, or an approval beside another status, is no answer.
  result: R.object({
    status: R.engine(['ready', 'nothing', 'stops', 'undecided']),
    tables: R.list(R.object({
      table: R.authored,
      exists: R.boolean, // this, `owner` and `key` are left out while they are not known; `undecided` or `stops` then says why
      owner: R.engine(OWNERS),
      key: R.authored,
      stops: R.list(R.engine(['table-missing', 'rows-refused', 'column-not-secured', 'status-reason', 'bulk-not-supported', 'status-inactive'])),
      statusReasons: STATUS_REASONS,
      undecided: R.list(R.object({ what: R.engine(['table', 'owner', 'key', 'columns', 'rows', 'values']), why: R.engine(REASONS) }, { always: ['what', 'why'] })),
      rows: R.list(R.object({ row: R.count, state: R.engine(ROW_STATES), why: R.engine(REASONS) }, { always: ['row', 'state'], only: { by: 'state', of: { undecided: ['why'] } } })),
    }, { always: ['table', 'stops', 'undecided', 'rows'] })),
    approval: R.object({
      environment: R.text,
      app: R.authored,
      solution: R.authored,
      tables: R.list(R.object({
        table: R.authored,
        tableId: R.guid,
        entitySet: R.text,
        owner: R.engine(OWNERS),
        key: R.authored,
        options: R.list(R.object({ column: R.authored, value: R.scalar, label: R.text }, { always: ['column', 'value', 'label'] })), // a value may be negative
        statusReasons: STATUS_REASONS,
        rows: R.list(R.object({
          row: R.count,
          state: R.engine(DECIDED),
          key: R.authored,
          id: R.guid,
          renamed: R.engine(RENAMED), // of a missing row that a build added before and somebody gave another key since: left as it is and counted as added, added again, or the step stops
          send: R.record,
          parents: R.list(R.object({ lookup: R.authored, table: R.authored, row: R.count }, { always: ['lookup', 'table', 'row'] })),
        }, { always: ['row', 'state', 'key'], only: { by: 'state', of: { present: ['id'], missing: ['renamed', 'send', 'parents'] } } })),
      }, { always: ['table', 'tableId', 'entitySet', 'owner', 'key', 'options', 'rows'] })),
    }, { always: ['environment', 'app', 'solution', 'tables'] }),
  }, { always: ['status', 'tables'], only: { by: 'status', of: { ready: ['approval'] } } }),
};
