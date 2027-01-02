'use strict';
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
// Business rules and business process flows.
// A family of the verify pass (verify-spec.js): its register functions add the checks to the pass's plan, in the order the
// report lists them, and answer what later families read.

const { distinctRows } = require('../support/query-completeness.js');
const { businessRuleFilter } = require('../features/process-flows/business-rule-filter.js');
const { bpfFilter } = require('../features/process-flows/bpf-def.js');
const { boundWorkflowOf } = require('./binding-identity.js');
const { diagnosticText } = require('../contract/token-shapes.js');

// The definition rows of a `top: 50` duplicate read, counted by DISTINCT `workflowid` (a paginating server can
// repeat a row, which is still one rule), and whether the read said more rows exist than it carries
// (engine/support/query-completeness.js; `hasMore` is read from the SDK's own array, before any copy). A row without its id -
// only a hand-made reader returns one - cannot be told apart from another, so then the rows count as they come.
function workflowRowsOf(rows) {
  const d = distinctRows(rows || [], 'workflowid');
  return { list: d.withoutId ? Array.from(rows || []) : d.rows, more: d.hasMore === true };
}
function incompleteDuplicateRead(n) {
  return `the read answered ${n} definition row(s) and said more exist, so neither "deployed once" nor "not deployed" is proven`;
}
// Presence and state of a bound declared workflow, by a fresh read of its own id (boundWorkflowOf). Fails closed without ever
// reading by name: no id, a read that failed, or a reader that answered another row than the bound one is unverified, never a pass.
// `words` = { draft, active } are the kind's own failure details; `off(id)`, when given, is asked of a row that is off and wanted on, and answers true once it has said why.
async function checkBoundWorkflow(read, kind, name, bound, wantActive, { add, unverified }, words) {
  if (bound.open) { unverified.push(`${kind}:${name} (${bound.open})`); return; }
  const pendingNote = bound.pending ? 'an earlier build\'s change of it is still waiting to be proved, and ' : '';
  if (!bound.id) { unverified.push(`${kind}:${name} (${pendingNote}the store does not name its row, so it is not looked up by name)`); return; }
  const want = String(bound.id).toLowerCase().replace(/^\{|\}$/g, '');
  let rows;
  try {
    rows = await read.queryRecords('workflow', { select: ['workflowid', 'statecode'], filter: `workflowid eq ${odataGuid(bound.id)}`, top: 1 });
  } catch (e) {
    unverified.push(`${kind}:${name} (its bound row ${bound.id} could not be read: ${diagnosticText((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 200)})`);
    return;
  }
  const list = Array.from(rows || []);
  const row = list.find((w) => w && String(w.workflowid || '').toLowerCase().replace(/^\{|\}$/g, '') === want);
  if (!row && list.length) { unverified.push(`${kind}:${name} (the read of its bound row ${bound.id} answered another row)`); return; }
  if (!row) { add(kind, name, false, `not deployed \u2014 its bound row ${bound.id} is not there${bound.pending ? ' (an earlier build\'s change of it is still waiting to be proved)' : ''}`); return; }
  const isActive = row.statecode === 1;
  if (wantActive && !isActive && words.off && await words.off(bound.id)) return;
  add(kind, name, wantActive === isActive, wantActive === isActive ? '' : (wantActive ? words.draft : words.active));
}

/**
 * Business rules and business process flows.
 * @param {object} ctx - the pass (see verify-spec.js): spec, read, opts, ports, plan and what earlier families answered
 */
function registerProcessFlows(ctx) {
  const { spec, read, opts, plan, environmentSkippedRules, businessRulesPhaseRan } = ctx;

  // Business rules. A rule that EXISTS is not a rule that RUNS: a Draft (statecode 0) rule is inert,
  // and a duplicate means the same logic fires twice. Both are states the BUILD can legitimately end
  // in without failing - activation is best-effort, and the SDK's fallback can leave a duplicate it
  // cannot remove (#482) - so the build warns and relies on verify to report the outcome. Without
  // this block that promise was empty: a missing, inert, or duplicated rule still verified PASS.
  //
  // Reconciled on THREE axes, because each fails differently and silently:
  //   existence   - the rule never built at all
  //   cardinality - more than one row for the same (entity, name) fires the logic repeatedly
  //   state       - deployed Draft when the spec asked for Active (or the reverse)
  plan.each(spec.businessRules || [], async ({ add, checks, environmentSkipped, phaseSkipped, unverified }, rules) => {
  for (const rule of rules) {
    const { toldWhy, notCreatedWhy, checkRuleValues } = require('./rule-value-checks.js').ruleValueChecks(ctx); // loaded only for an app with rules
    const entityLogical = String(rule.entity).toLowerCase();
    const name = `${entityLogical}.${rule.name}`;
    // A rule the BUILD skipped because this environment cannot host business rules at all is not a
    // verification failure - it is a capability gap the operator was already told about, by name,
    // during the build. Checking it anyway would report `not deployed` forever on the 18-of-20
    // environments that lack the bound member.
    //
    // That is not merely noisy. `verify.ok` gates the process EXIT CODE, whether
    // `.last-applied.json` is written, and whether the `--changed-only` snapshot is persisted - and
    // page-bearing specs make verify MANDATORY. So a permanently-false `ok` would permanently
    // withhold the changed-only baseline, forcing a full build on every subsequent run forever.
    // Those three gates are built for TRANSIENT failures that a later run clears; this one never
    // clears.
    //
    // Reported as its own outcome rather than passed: nothing here claims the rule exists.
    if (environmentSkippedRules.has(`${entityLogical}|${rule.name}`)) {
      environmentSkipped.push(`business-rule:${name}`);
      continue;
    }
    // A phase-limited run (a `--changed-only` fast apply is `phases: ['pages']`) never executed the
    // business-rules phase, so it has no skip list to offer and demanding the rule here would fail
    // a run that never touched it. On a gated environment that turned every fast apply into a
    // non-zero exit plus an invalidated snapshot, alternating full/failing-fast forever, and the log
    // line blamed PAGES for a business-rule gate.
    //
    // Reported SEPARATELY from the environment gate: on a healthy environment the rules are deployed
    // and fine, and telling that operator their environment cannot host business rules would be
    // wrong on every fast apply they ever run.
    if (!businessRulesPhaseRan) {
      phaseSkipped.push(`business-rule:${name}`);
      continue;
    }
    // A rule the build that just ended left out on purpose is neither missing nor wrong: it is named with the build's reason.
    const told = toldWhy(rule);
    if (told) { unverified.push(`business-rule:${name} (${told})`); continue; }
    // A declared rule bound in this workspace's store, or one whose attempt is still pending, is checked by its own row id first
    // (boundWorkflowOf), never by name: a namesake must not pass for it. One the store cannot settle (its record not usable, or the
    // store unreadable) is unverified. Its key is the helper's (host/rule-settlement.js ruleKey).
    const boundRule = boundWorkflowOf(opts.managedManifest, 'rule', rule.key ? String(rule.key) : `${entityLogical}/${rule.name}`, rule.reconcile === 'declared');
    if (boundRule) {
      await checkBoundWorkflow(read, 'business-rule', name, boundRule, (rule.status || 'Active') === 'Active', { add, unverified }, {
        draft: 'deployed but DRAFT \u2014 the rule does not run', active: 'deployed ACTIVE but the spec asks for Draft \u2014 the rule is running',
        off: (id) => checkRuleValues({ rule, id, kind: 'business-rule', name, isActive: false, wantActive: true }, { checks, unverified }),
      });
      continue;
    }
    let rows;
    try {
      // `top: 50`, not 1 - the whole point is to SEE duplicates. Scoped to DEFINITION rows only
      // (see businessRuleFilter): activating a rule makes the platform create a second, `type 2`
      // activated copy, so counting both would report every healthy ACTIVE rule as duplicated.
      rows = await read.queryRecords('workflow', {
        select: ['workflowid', 'statecode'],
        filter: businessRuleFilter(rule.name, entityLogical),
        top: 50,
      });
    } catch (e) {
      // Fail CLOSED: a read that could not run must not read as "present and correct".
      add('business-rule', name, false, `could not be read: ${e && e.message}`);
      continue;
    }
    // Two or more distinct definitions prove a duplicate even when the read was cut short; a read cut short with
    // fewer proves nothing, so it is unverified rather than "deployed once" or "not deployed".
    const { list, more } = workflowRowsOf(rows);
    if (list.length > 1) {
      add('business-rule', name, false, `${list.length} rules share this name on ${entityLogical} \u2014 duplicates fire the same logic more than once (see issue #482)`);
      continue;
    }
    if (more) { unverified.push(`business-rule:${name} (${incompleteDuplicateRead(list.length)})`); continue; }
    if (!list.length) {
      // Missing, and this workspace's last build left it out because the environment cannot host business rules (engine/state/unavailable-rules.js). Its own
      // outcome, as in the build's verify above.
      const notHere = (opts.managedManifest && opts.managedManifest.unavailableRules) || [];
      if (notHere.length && notHere.includes(require('../state/unavailable-rules.js').ruleIdentity(rule))) {
        environmentSkipped.push(`business-rule:${name}`);
        continue;
      }
      // A rule no build creates: whether one left it out or somebody deleted it is not known here, so it is named, neither passed nor failed.
      const why = await notCreatedWhy(rule);
      if (why) { unverified.push(`business-rule:${name} (${why})`); continue; }
      // Name the most likely cause instead of the bare fact. The SDK writes rules ONLY through the
      // bound `CreateProcessWithWfomJson` member and no longer compiles a workflow-XAML fallback, so
      // an environment that does not declare that member cannot host business rules at all - and
      // that is the COMMON case. The build already skips them with a warning, so
      // without this hint the operator reads "not deployed" as a build failure and goes looking for
      // one that is not there.
      //
      // It stays a FAIL, not a pass or a skip: the app genuinely does not have the rule the spec
      // asks for, and verify's job is to report the deployed truth.
      add('business-rule', name, false,
        'not deployed \u2014 if the build reported "business rules were NOT created", this environment does not expose the CreateProcessWithWfomJson member and cannot host them'
        + (opts.insideBuild ? '' : '. Verify cannot ask the environment that, and this workspace has no record of a build that left this rule out for it (each maker\'s workspace has its own), so the rule counts as missing'));
      continue;
    }
    const wantActive = (rule.status || 'Active') === 'Active';
    const isActive = list[0].statecode === 1;
    if (await checkRuleValues({ rule, id: list[0].workflowid, kind: 'business-rule', name, isActive, wantActive, fail: (why) => add('business-rule', name, false, why) }, { checks, unverified })) continue;
    add('business-rule', name, wantActive === isActive,
      wantActive === isActive ? '' : (wantActive ? 'deployed but DRAFT \u2014 the rule does not run' : 'deployed ACTIVE but the spec asks for Draft \u2014 the rule is running'));
  }
  });

  // Business process flows. Reconciled on the same three axes as business rules, because a BPF fails
  // the same three silent ways: it never built, it built twice (users are offered the same process
  // more than once), or it is deployed Draft and therefore invisible on the form. Activation is
  // best-effort in the build, so verify is what makes the outcome loud.
  plan.each(spec.businessProcessFlows || [], async ({ add, unverified }, flows) => {
  for (const flow of flows) {
    const entityLogical = String(flow.entity).toLowerCase();
    const name = `${entityLogical}.${flow.name}`;
    // A declared flow bound in this workspace's store, or one whose attempt is still pending, is checked by its own row id first
    // (boundWorkflowOf), never by name: a namesake must not pass for it. One the store cannot settle (its record not usable, or the
    // store unreadable) is unverified.
    const boundFlow = boundWorkflowOf(opts.managedManifest, 'bpf', `${entityLogical}/${flow.name}`, flow.reconcile === 'declared');
    if (boundFlow) {
      // An omitted status on a flow the store already holds means "keep the state its last build proved" (the build changes
      // nothing for it), so that state is the one expected here; Active is only the creation default, for a flow not yet
      // committed. An explicit status is always held to as written. (A business rule's omitted status means Active, as its
      // build does, so the rule check above keeps the default.)
      const wantStatus = flow.status || (!boundFlow.pending && boundFlow.appliedStatus) || 'Active';
      await checkBoundWorkflow(read, 'business-process-flow', name, boundFlow, wantStatus === 'Active', { add, unverified }, {
        draft: 'deployed but DRAFT \u2014 the process does not appear on the form', active: 'deployed ACTIVE but the spec asks for Draft \u2014 the process is running',
      });
      continue;
    }
    let rows;
    try {
      // DEFINITION rows only, BusinessFlow only (see bpfFilter) - counting the platform's activated
      // `type 2` copy would report every healthy ACTIVE flow as a duplicate, and counting task flows
      // would report an unrelated process as one.
      rows = await read.queryRecords('workflow', {
        select: ['workflowid', 'statecode'],
        filter: bpfFilter(flow.name, entityLogical),
        top: 50,
      });
    } catch (e) {
      // Fail CLOSED: a read that could not run must not read as "present and correct".
      add('business-process-flow', name, false, `could not be read: ${e && e.message}`);
      continue;
    }
    const { list, more } = workflowRowsOf(rows);
    if (list.length > 1) {
      add('business-process-flow', name, false, `${list.length} process flows share this name on ${entityLogical} \u2014 users are offered the same process more than once`);
      continue;
    }
    if (more) { unverified.push(`business-process-flow:${name} (${incompleteDuplicateRead(list.length)})`); continue; }
    if (!list.length) { add('business-process-flow', name, false, 'not deployed'); continue; }
    const wantActive = (flow.status || 'Active') === 'Active';
    const isActive = list[0].statecode === 1;
    add('business-process-flow', name, wantActive === isActive,
      wantActive === isActive ? '' : (wantActive ? 'deployed but DRAFT \u2014 the process does not appear on the form' : 'deployed ACTIVE but the spec asks for Draft \u2014 the process is running'));
  }
  });
}

module.exports = { registerProcessFlows };
