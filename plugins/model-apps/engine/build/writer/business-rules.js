'use strict';
// The business rules phase and a rule's definition. Moved from host/sdk-build.js unchanged.

// From the engine contract directly: host/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const { BUSINESS_RULE_VALUELESS_OPERATORS } = require('../../contract/app-spec.js');
const { requireSuccessfulPush, errorCodeChain } = require('../../features/tables/entity-provision.js');
const { mayHaveWritten } = require('../../support/push-facts.js');
const { ensureSolutionComponent } = require('../../managed/membership.js');
const { refusal } = require('../../transport/retry-policy.js');
const { HTTP_SEND_HISTORY } = require('../../transport/http-client.js');
const { outcomeLeftOpen } = require('../../transport/write-outcome.js');
// Declared forms (forms[].reconcile "declared", host/form-layout-reconcile.js) are dispatched only while their enable flag is on
// (engine/contract/declared-features.js). With it off, no form is declared here - validation refuses `reconcile` on a form - so every form
// takes the build's own path and every spec sends the requests it always sent.
const { declaredFeatureOn } = require('../../contract/declared-features.js');
const { boundRunner } = require('../../managed/bound-runner.js');
// Readers, resolvers and projections that verify, teardown and the settlement modules share with the build: each lives in a module of
// its own, so those callers read them without loading this file.
const { COMPONENT_TYPE } = require('../../contract/solution-component-types.js');
const { businessRuleFilter } = require('../../features/process-flows/business-rule-filter.js');
const { BuildHalt, isDeclaredRuleOn, storeIncarnations } = require('./common.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { diagnosticText } = require('../../contract/token-shapes.js'); const { familiesOf } = require('../../support/sdk-families.js');

// The ONLY supported way to author a business rule: the bound member the modern business-rule
// designer itself uses. Named here for the warning text so the operator can search for it, and so a
// rename shows up in one place rather than inside a string.
//
// The vendored SDK writes rules through this member or refuses - it no longer compiles a client-side
// WWF XAML substitute. Environments where the member is undeclared therefore cannot host business
// rules at all; that is a platform-side rollout, not something a spec can work around.
const BUSINESS_RULE_MEMBER = 'Microsoft.Dynamics.CRM.CreateProcessWithWfomJson';
// What an environment that declares the member but has it switched off answers to EVERY create, whatever the rule holds (garbage content
// included) - the answer a platform feature gate gives, which names nothing:
//   POST <env>/api/data/v9.0/workflows(00000000-0000-0000-0000-000000000000)/Microsoft.Dynamics.CRM.CreateProcessWithWfomJson
//   HTTP 400  {"error":{"code":"0x80040216","message":"An unexpected error occurred."}}
// The code is generic (0x80040216 is the platform's "unexpected error"), so it is read together with the status AND the member that was
// asked, and only for the FIRST create of a build (see isConfirmedBusinessRuleRefusal). Measured on every production-geo environment tried.
// The SAME answer also comes from a create the platform SAVED and then failed to finish (#482: the workflow row commits, then generating
// its UiData faults - measured as live, firing rows), so the answer alone never proves nothing was written: the build reads the rule's
// definitions again before it calls rules unavailable (refusedCreateWroteNothing, in the business-rules phase).
const BUSINESS_RULE_SWITCHED_OFF_CODE = '0x80040216';

// True when `err` is the DEFINITIVE answer to the first send of a business-rule create that the platform answers when the member is switched off - the HTTP 400 above to
// a call of the business-rule member - and nothing in it or behind it leaves the create's outcome open. The SDK throws the answer as
//   Error 'HTTP 400 from <url>: An unexpected error occurred.'  { code: 'CONNECTION_ERROR', statusCode: 400, url, cause: <the response body> }
// and, where a push reports it by value, `requireSuccessfulPush` wraps it in a BuildHalt whose `cause` is that error - so the chain is walked rather than only the top.
// The words of the message are never read: the platform answers in the caller's language, the code does not change.
//
// A 400 is a refusal OF THE SEND THAT GOT IT, and says nothing of one before it. An earlier send of the same create that got no answer, or a gateway's 5xx, can have
// created the rule; the plugin's HTTP client sends such a create again, and the SDK may call it again, and the 400 that finally comes would then read as "nothing was
// created". So the answer is accepted only when
//   - nothing in the chain says the outcome is unknown or partial (`outcome: 'unknown'`, a code naming an unknown outcome such as UPSERT_OUTCOME_UNKNOWN, the rule left
//     deactivated) or is itself an answer that proves nothing (no answer, status 0; a 5xx; a success status the SDK could not use): that wins over a match further down.
//     (`transient: false` alone is NOT such a mark: the halt requireSuccessfulPush makes around a refusal carries it, and that wrapper is transparent.) And
//   - the plugin's HTTP client reports, on the answer's body, that no earlier send of this request was ambiguous (HTTP_SEND_HISTORY). A transport that reports nothing is
//     not confirmed: it halts, as it did before this gate. This does not depend on the create being sent only once by anything else.
// Even then the answer is only a CANDIDATE: a create the platform saved and then failed to finish answers the same 400 (see BUSINESS_RULE_SWITCHED_OFF_CODE). The
// business-rules phase accepts it only after a fresh, complete read finds no definition of the rule that the snapshot taken just before the push lacked.
// The member is told by the request, never by a substring of a URL: the build's own reads of the rule's name (workflows?$filter=name eq '...') can quote the member's name.
function isConfirmedBusinessRuleRefusal(err, parse) {
  const chain = [];
  for (let e = err; e && typeof e === 'object' && chain.length < 6 && !chain.includes(e); e = e.cause) chain.push(e);
  for (const e of chain) {
    const status = e.statusCode != null ? e.statusCode : e.status;
    if (outcomeLeftOpen(e) || e.code === 'BUSINESS_RULE_LEFT_DEACTIVATED' || mayHaveWritten(e)) return false;
    if (Number.isInteger(status) && (status === 0 || status >= 500 || (status >= 200 && status < 300))) return false;
  }
  const answered = chain.find((e) => (e.statusCode != null ? e.statusCode : e.status) === 400 && isBusinessRuleMemberUrl(e.url, parse));
  const body = answered && answered.cause;
  if (!body || typeof body !== 'object') return false;
  const code = body.error && body.error.code;
  if (typeof code !== 'string' || code.toLowerCase() !== BUSINESS_RULE_SWITCHED_OFF_CODE) return false;
  const history = body[HTTP_SEND_HISTORY];
  return Boolean(history) && history.earlierAmbiguous === false;
}

// Whether a request URL is a call of the business-rule member: a path that ends with it. The create is a POST of
//   <env>/api/data/v9.0/workflows(00000000-0000-0000-0000-000000000000)/Microsoft.Dynamics.CRM.CreateProcessWithWfomJson
// and nothing else the build sends ends so; a query string that quotes the name (.../workflows?$filter=name eq 'Microsoft.Dynamics.CRM.CreateProcessWithWfomJson') is not it.
// The path is the writer's url port's answer (engine/ports/url.js: a WHATWG URL's facts, or null), asked against the placeholder base so a
// relative URL has one; any failure - unreadable text, an unparsable URL, a parse that throws or has no path - is not the member.
function isBusinessRuleMemberUrl(url, parse) {
  try { const { pathname } = parse(String(url), 'https://placeholder.invalid'); return typeof pathname === 'string' && pathname.endsWith(`/${BUSINESS_RULE_MEMBER}`); } catch { return false; }
}

// Map one App Spec business rule to the SDK's BusinessRuleArtifact shape.
//
// The SDK's condition model is NOT the obvious one, and getting it wrong is SILENT: `updateElement`
// merges unknown keys onto the node, the serializer ignores them, and the push succeeds with a
// workflow object model that references none of the author's columns - a rule that deploys,
// activates, and never fires. So the mapping is explicit and the App Spec shape is validated before
// we get here.
//
//   conditions[] -> rootCondition.clauses[]   (ANDed; `logic: 'AND'`)
//   actions[]    -> rootCondition.trueBranch[]
//
// `valueType` is always `'Value'`: the SDK's other axes (`Field`, `Lookup`, `Expression`, `Clear`)
// need shapes the App Spec does not model, so exposing the name would offer authors a choice they
// cannot use. The App Spec calls the type hint `dataType` rather than the SDK's `valueWorkflowType`,
// because `valueType` already means that other thing here. See BUSINESS_RULE_DATA_TYPES in
// app-spec.js.
//
// `dataType` is NO LONGER decorative on the CONDITION path, and that changed under us in the SDK
// uptake. The previous bundle consulted `valueWorkflowType` only for `valueType: 'Clear'` and
// hard-typed every ordinary literal as `WorkflowAttributeType.String`; the current bundle uses the
// field for ALL value types, VERBATIM, with no name -> enum mapping of its own
// (`... : e.valueWorkflowType ?? WorkflowAttributeType.String`).
//
// `WorkflowAttributeType` is a NUMERIC-STRING enum - `{ Boolean:'0' ... Money:'7', Picklist:'10',
// String:'14' ... }` - so passing the App Spec's human token would put an out-of-domain value on the
// wire. MEASURED against the vendored bundle before this mapping existed, the condition literal
// carried `"String"`, `"Money"`, and even `"NotAWorkflowType"` straight through, while the SDK's own
// fallback for the same field is `'14'`. Note this hit EVERY rule, not only ones that authored a
// `dataType`, because the default below is the token `'String'` rather than the enum value.
//
// LIVE-MEASURED that this fails SILENTLY rather than loudly: a build carrying the raw tokens
// deployed all four probe rules with 0 failures and activated them. The platform does not reject the
// value, so nothing upstream of a user noticing the rule never fires would surface it - and
// `--verify` cannot, because it checks existence, duplicate count and statecode, never the rule's
// WFOM.
//
// The ACTION path still types every literal as String on the SDK side, so it is unaffected - the
// asymmetry is deliberate and pinned in business-rules.test.js.
const WORKFLOW_ATTRIBUTE_TYPE = {
  boolean: '0', customer: '1', datetime: '2', decimal: '3', float: '4', double: '4', integer: '5',
  lookup: '6', money: '7', owner: '8', partylist: '9', picklist: '10', key: '11', state: '12',
  status: '13', string: '14', memo: '14', uniqueidentifier: '15', entitynamereference: '16',
  entity: '17', entitycollection: '18', multiselectpicklist: '23',
};
// Unknown tokens fall back to String rather than being forwarded. The spec gate already restricts
// `dataType` to BUSINESS_RULE_DATA_TYPES, so this is unreachable from a valid spec; forwarding an
// unmapped token would reopen exactly the out-of-domain write this mapping exists to close.
function workflowAttributeType(dataType) {
  return WORKFLOW_ATTRIBUTE_TYPE[String(dataType || 'String').toLowerCase()] || '14';
}
function businessRuleDef(rule) {
  const ids = (prefix) => { let n = 0; return () => `${prefix}${++n}`; };
  const clauseId = ids('c');
  const actionId = ids('a');
  const valueless = (op) => BUSINESS_RULE_VALUELESS_OPERATORS.has(op);
  return {
    name: rule.name,
    entityLogicalName: String(rule.entity).toLowerCase(),
    scope: rule.scope || 'Entity',
    // Omitted when the spec has none, so a rebuild never blanks one added in the maker.
    ...(rule.description ? { description: rule.description } : {}),
    // Active unless the author asks for Draft. A rule is inert until activated, so defaulting to
    // Active is what makes `businessRules[]` do something on the first build.
    status: rule.status || 'Active',
    rootCondition: {
      id: 'r1',
      displayName: rule.name,
      logic: 'AND',
      clauses: (rule.conditions || []).map((c) => ({
        id: clauseId(),
        field: String(c.field).toLowerCase(),
        operator: c.operator,
        valueType: 'Value',
        ...(valueless(c.operator) ? {} : { value: String(c.value), valueWorkflowType: workflowAttributeType(c.dataType) }),
      })),
      trueBranch: (rule.actions || []).map((a) => {
        const node = { id: actionId(), type: a.type, displayName: a.label || `${a.type} ${a.field}`, field: String(a.field).toLowerCase() };
        if (a.type === 'SetVisibility') node.visible = a.visible;
        else if (a.type === 'LockUnlock') node.lock = a.lock;
        else if (a.type === 'SetBusinessRequired') node.required = a.required;
        else if (a.type === 'SetFieldValue') { node.value = String(a.value); node.valueType = 'Value'; node.valueWorkflowType = workflowAttributeType(a.dataType); }
        return node;
      }),
      falseBranch: [],
    },
  };
}

// The business-rules phase.
async function businessRulesPhase(callInputs, attemptState) {
  const { spec, opts, provision, bound, ports, ports: { url: { parse: parseUrl } }, defaults: { workflowSettlement: { settleDeclaredRule } } } = callInputs;
  const { workflow, sol, createdTables, retryFreshRead, owed, runner, result, featureCtx, bindingGroups, ensureInSolution, declaredWorkflowStop, readFresh, holdRemovedWorkflowAttempts } = attemptState;

  // 6b. Commands (modern command-bar buttons). One command artifact per entity; a button with a
  //     library+function gets a functional JS on-click action bound to the created web resource.
  //     Pushed via the workspace-owning `provision` client (the appaction lands in the Default
  //     solution - it's not a standard solution-component type - but is entity-scoped so it shows
  //     on the entity's command bar in the app regardless).
  // 6b-pre. Business rules. Additive discover-reconcile like charts/commands: a rule is identified by
  // (entity, name), and re-pushing on every rebuild would stack duplicate rules on the table.
  //
  // The SDK writes rules ONLY through the bound `CreateProcessWithWfomJson` member - the same one the
  // modern business-rule designer uses. It used to compile a client-side WWF XAML fallback when that
  // member faulted; that fallback was DELETED upstream because it covered only 4 of the 7 action
  // types and one clause, so it silently narrowed a rule into something the platform would accept but
  // that did not say what the author wrote.
  //
  // The consequence is environment-visible and is handled below: an environment that does not declare
  // the member cannot host business rules AT ALL.
  //
  // MEASURED across a broad sample of environments: only a small minority declare the member, so the
  // gate is the COMMON case, not an edge case. Note also that declaring the member is NOT the same as
  // it working - some environments answer a real push with a server-side `MissingMethodException`,
  // which is a platform defect there rather than anything about the rule. See the
  // `businessRuleApiUnavailable` handling.
  {
    // Warn ONCE per build, not once per rule: on an environment without the member every rule skips,
    // and N copies of the same paragraph buries the rest of the build output.
    let businessRuleApiWarned = false;
    // The two ways a rule is refused "for this environment", and what they allow. `created` counts the rules THIS build created: the
    // switched-off answer (isConfirmedBusinessRuleRefusal) is read as "this environment does not host rules" only while it is the
    // answer to the first create. After a rule was created the environment plainly hosts them, and the same answer is a failure to halt on.
    // A rule that already existed is not a create - it proves nothing about what the member does now. Nor is a declared rule this run
    // adopted, or one an earlier run created that this run only proved: only a create this invocation sent and saw answered counts.
    let businessRulesCreated = 0, businessRulesSwitchedOff = false;
    const leftOut = !(spec.businessRules || []).length && !(ports.unavailableRules && ports.unavailableRules.open({ workspaceDir: ports.leases.workspaceOf(opts), clear: true })) ? null : require('../../state/unavailable-rules.js').keepLeftOut(ports, { spec, opts, sol, skipped: result.skipped.businessRules }); // also kept for a later verify, which cannot ask
    // A rule is skipped only for this ONE reason; anything else still halts. Matching is on the
    // SDK's documented `code`, never on `err.name` - the bundle is minified, so the class name is a
    // rebuild-unstable string (`Xe`, which is really the base SdkError), and matching it would
    // silently disarm this guard the next time the bundle is rebuilt.
    //
    // The code is looked for along the whole CAUSE CHAIN, not just on the error handed to us,
    // because the SDK signals this condition two different ways and both mean the same thing:
    //   * it THROWS the SdkError (older bundles), which arrives here directly; or
    //   * `pushArtifact` RESOLVES with `{ saved: false, error }` - the preview rollout is a reported
    //     no-op rather than a failure - and `requireSuccessfulPush` wraps that into a BuildHalt
    //     whose `cause` is the SdkError.
    // Reading only `err.code` matched the first and missed the second, so once the SDK moved this to
    // a return, every build on an environment without the member HALTED instead of skipping - and
    // AGENTS.md records that such environments are the common case, not the edge case.
    const businessRuleApiUnavailable = (err) => {
      const codes = errorCodeChain(err);
      // `BUSINESS_RULE_LEFT_DEACTIVATED` must NEVER collapse into this skip. It means a write failed
      // AND the SDK could not put the rule back into the Activated state it found it in, so a live
      // rule is sitting Draft on the server - reporting that as "this environment cannot host rules"
      // tells the operator the opposite of what they need to act on. The SDK raises it as a distinct
      // code for exactly this reason; honour the distinction here. Nor a typed error whose rule may stand (mayHaveWritten).
      if (codes.includes('BUSINESS_RULE_LEFT_DEACTIVATED') || mayHaveWritten(err)) return false;
      return codes.includes('BUSINESS_RULE_API_UNAVAILABLE') ? 'unsupported in this environment' : false;
    };
    // Whether a business-rule create that got the switched-off answer left no definition of this rule that the snapshot taken just
    // before its push lacked. Only that proves the refused create wrote nothing: the same HTTP 400 comes from a create the platform
    // saved and then failed to finish (#482). `workflows` answers { "value": [ { "workflowid": "<id>" } ] }; a complete read is required.
    // A new id is never attributed to this create (another writer can add a same-name definition meanwhile); either way it halts.
    //   { nothing: true }                    no id the snapshot lacked: nothing was created
    //   { nothing: false, why: <warning> }    a new id (saved then failed, or another writer's), or a read that failed or was incomplete
    const refusedCreateWroteNothing = async (name, entityLogical, beforeCreate) => {
      const prefix = `business rule "${name}" on ${entityLogical}: the create answered HTTP 400 ${BUSINESS_RULE_SWITCHED_OFF_CODE}`;
      let after;
      try {
        after = await familiesOf(provision).records.queryRecords('workflow', {
          select: ['workflowid'], filter: businessRuleFilter(name, entityLogical), paginate: true,
        });
      } catch (e) {
        return { nothing: false, why: `${prefix}, and the read that would show whether the platform saved the rule anyway failed (${diagnosticText((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 200)}), so the build stops instead of calling business rules unavailable here.` };
      }
      if (!Array.isArray(after) || after.some((w) => !w || typeof w.workflowid !== 'string' || !w.workflowid.trim())) {
        return { nothing: false, why: `${prefix}, and the read that would show whether the platform saved the rule anyway returned an unreadable id set, so the build stops instead of calling business rules unavailable here.` };
      }
      const before = new Set(beforeCreate.map((w) => w.workflowid.toLowerCase()));
      const added = after.map((w) => w.workflowid).filter((id) => !before.has(id.toLowerCase()));
      if (added.length) {
        return { nothing: false, why: `${prefix}, yet a definition of this rule that was not there just before the create now exists (${added.join(', ')}). Either the platform saved this create and then failed to finish it, or something else added that rule meanwhile, so the answer does not show that business rules are unavailable here and the build stops. Check that rule in Power Apps (it may be active) before running the build again; the next run reuses it.` };
      }
      return { nothing: true };
    };
    // A declared rule (businessRules[].reconcile "declared", its flag on) is one managed workflow, settled whole by
    // host/rule-settlement.js settleDeclaredRule: created Draft under a stable id, proved by a fresh read, then activated by a
    // conditional state write; an existing rule is never edited unless conditional writes are switched on (they are off in the
    // build). One create catalog for the run's declared rules, so a new one takes the same id on every plan; built at first use,
    // with the helper, so a build with no declared rule loads neither (tests/creates-port.test.js).
    let ruleCatalog = null;
    // Whether a declared rule's stored attempt still has a write an earlier run may have sent and nobody has committed: any of the
    // attempt's own effects past definitely-unsent (dispatching, unconfirmed, confirmed, or fulfilled by a read but not committed).
    const outstandingRuleWrite = (store, key) => {
      const { pending, effects } = store.readGroup('rule', key);
      return !!pending && (effects || []).some((e) => e && e.attemptToken === pending.token && e.state !== 'definitely-unsent');
    };
    // Whether this invocation created the rule's row (see businessRulesCreated): the group was not committed before the call, its
    // root record now says `created`, and the result is not only the proof of an earlier run's attempt.
    const createdThisRun = (store, key, before, out) => {
      if (before.committed || (out.recovered && !out.resumed && !out.continued)) return false;
      const { committed } = store.readGroup('rule', key);
      const root = committed && (committed.records || []).find((r) => r && r.kind === 'business-rule');
      return !!root && root.origin === 'created';
    };
    const settleDeclaredRuleOf = async (rule) => {
      const { ruleKey } = require('../../contract/rule-settlement.js');
      const entityLogical = String(rule.entity).toLowerCase();
      const approvalId = `${entityLogical}/${rule.name}`;
      const label = `declared business rule "${rule.name}" on ${entityLogical}`;
      const halt = declaredWorkflowStop('rule', approvalId);
      const key = ruleKey(rule);
      if (businessRulesSwitchedOff) {
        // The first create of this build showed that this environment does not host rules: nothing more is sent for one. That
        // answer came from ANOTHER rule's create, so it says nothing about a write this rule's earlier run may have sent: a rule
        // whose stored attempt still has such a write outstanding is never skipped as a capability gap. Proving it could send its
        // own activation, so it is not settled here either: the run stops incomplete with nothing sent, and the attempt is kept.
        const store = bindingGroups && bindingGroups.store;
        if (store && outstandingRuleWrite(store, key)) {
          await runner.run('business-rules', label, async () => {
            throw halt('business-rules', label, 'managed-not-settled', {
              cause: refusal(`${label}: an earlier run sent a change of this rule that is still waiting to be proved, and this run did not prove it: this build's first business-rule create was refused as if this environment could not host rules, and that answer, about another rule, does not settle this rule's earlier write. Nothing was sent for it. Run the build again where business-rule creation is available, or with the new declared rules left out until this one settles.`, { code: 'managed-not-settled' }),
            });
          });
          return;
        }
        if (leftOut.holds(rule, attemptState)) return;
        leftOut(rule);
        runner.skip('business-rules', `${label} (unsupported in this environment)`); return;
      }
      let unavailable = null, held = '';
      await runner.run('business-rules', label, async () => {
        const store = bindingGroups && bindingGroups.store;
        // Every write of the rule is screened by the gate of THIS store (its effect record is what makes the write send-once); on the engine route the workflow port binds it, to the store the owner latched.
        // A build whose client has no gate bound to it - no store (a dry run, no app), or a caller that wired none - stops
        // here, before any request for the rule.
        if (!store || (workflow ? !require('../../managed/workflow-port-bind.js').workflowPortBound(workflow) : !opts.workflowEffectGate || !opts.workflowEffectGate.boundTo(store))) {
          throw halt('business-rules', label, 'workflow-state-path-unavailable', {
            cause: refusal(`${label}: the build's client has no workflow effect gate bound to its managed binding store, so the rule's writes cannot be held to their persisted effects; nothing was sent for it`, { code: 'workflow-state-path-unavailable' }),
          });
        }
        if (!ruleCatalog) {
          const { createIntentCatalog } = require('../../contract/creates-catalog.js');
          ruleCatalog = createIntentCatalog((spec.businessRules || []).filter(isDeclaredRuleOn).map((r) => ({
            catalogKind: 'businessRule',
            key: ruleKey(r),
            scope: { kind: 'table', solution: sol && sol.uniqueName, table: String(r.entity).toLowerCase() },
            declaration: r,
          })), { incarnations: storeIncarnations(store) });
        }
        let out;
        // The rule's stored group before this run touches it: a create counts only when no committed group was there.
        const before = store.readGroup('rule', key);
        try {
          out = await settleDeclaredRule({
            rule,
            sdk: provision,
            store,
            catalog: ruleCatalog,
            // The run's typed approvals: only `rule:<table>/<name>` (adopt) approves binding a rule this build did not create.
            approvals: featureCtx.authorizedAdoption,
            // The edit switch stays off: an existing rule's body or state is never changed by the build.
            opts: {},
            halt,
            ensureMembership: async ({ root }, membership) => { if (root && root.id) await (membership ? ensureSolutionComponent(membership, attemptState.solutionMembers, { componentId: root.id, componentType: COMPONENT_TYPE.workflow, solutionUniqueName: sol.uniqueName }) : ensureInSolution(root.id, COMPONENT_TYPE.workflow)); },
            phase: 'business-rules',
            label,
            barrier: owed.barrier,
            // The raw conditional state write (If-Match) goes through the same gated client the SDK sends through.
            httpClient: requestClientOf(provision) && requestClientOf(provision).httpClient,
            instanceUrl: opts.env,
            sendObserver: opts.sendObserver || null, ...(workflow && { workflowEffect: workflow.effect }),
            // #796: the rule's table when this invocation created it, so an identity read that meets the table's metadata-cache lag
            // is read again in place within the build's one retry allowance (`retryFreshRead`) rather than stopping it.
            freshTable: createdTables.has(String(rule.entity).toLowerCase()) ? String(rule.entity).toLowerCase() : null,
            retryFreshRead, holdCreate: () => (held = leftOut.holds(rule, attemptState, true)),
          }, bound ? boundRunner(bound, 'provision') : undefined);
        } catch (err) {
          // Every stop of a declared rule is final for this run - a refusal (workflow-edit-refused, rule-drift, ...) or a held
          // attempt is never retried by the runner and never read as a match - save the identity read that met the metadata-cache
          // lag of a table this invocation created (managedStop: RETRY.SERVICE). The helper's own halts already are.
          if (err instanceof BuildHalt) throw err;
          throw halt('business-rules', label, (err && typeof err.code === 'string' && err.code) || 'managed-not-settled', { cause: err });
        }
        if (out && out.skipped === 'unavailable') {
          // The documented "this environment cannot host rules" answer to a create that wrote nothing. It means that only for the
          // first create of this build: once a rule was created here, the environment plainly hosts them and the answer is a failure.
          if (businessRulesCreated > 0 && !held) {
            throw halt('business-rules', label, 'business-rule-unavailable-after-create', {
              cause: refusal(`${label}: the create was refused as if this environment could not host business rules, but this build already created ${businessRulesCreated === 1 ? 'a rule' : `${businessRulesCreated} rules`} here, so the refusal is a failure, not a platform limit: ${diagnosticText((out.cause && out.cause.message) || out.cause || '').replace(/\s+/g, ' ').slice(0, 300)}`, { code: 'business-rule-unavailable-after-create' }),
            });
          }
          unavailable = out.cause || refusal('business rules are unavailable in this environment');
          throw unavailable;
        }
        // Counted only when THIS invocation sent the rule's create and saw it answered: no committed group was there before, the
        // group now holds the row as created (an adoption, or a create no answer acknowledged, holds it as adopted), and the result
        // is not a proof of an earlier run's attempt (`recovered` without `resumed` or `continued`, which re-send under its token).
        if (out && out.committed && !out.noop && createdThisRun(store, key, before, out)) businessRulesCreated += 1;
        if (out && out.id) result.created.businessRules[`${entityLogical}|${rule.name}`] = out.id;
      }, {
        skipIf: (err) => {
          if (!unavailable || err !== unavailable || held) return held;
          businessRulesSwitchedOff = true;
          leftOut(rule);
          if (!businessRuleApiWarned && typeof opts.warn === 'function') {
            businessRuleApiWarned = true;
            opts.warn(`business rules were NOT created: this environment refused the first rule's create with the answer that means business-rule creation is not available on it, and a fresh read showed nothing was created. Everything else in the app was built normally. Use an environment where business-rule creation is available, or drop businessRules[] from the spec. Detail: ${diagnosticText((err && err.message) || err).replace(/\s+/g, ' ').slice(0, 300)}`);
          }
          return 'unsupported in this environment';
        },
      });
    };
    // A declared rule's attempt that is still waiting to be proved when its declaration has left the spec (the entry was removed,
    // or no longer says reconcile "declared"): holdRemovedWorkflowAttempts. Nothing in this run will finish it, so it is not
    // dropped silently: the run ends incomplete with what to do, and the legacy path below neither reads nor creates a rule of
    // the table and name it declared (its create may not be visible yet, or may still arrive), nor writes the row it holds (an
    // uncertain write's row is refused by the client's gate as well). A committed group with no attempt stays as it is while its row is
    // there (verify still checks it), and is retired once a read by its id proves the row gone. Loaded only when the feature is on, so a build with no declared
    // rule does not load the rule helper (tests/creates-port.test.js).
    const ruleHold = declaredFeatureOn('rules')
      ? await holdRemovedWorkflowAttempts('rule', new Set((spec.businessRules || []).filter(isDeclaredRuleOn).map((r) => require('../../contract/rule-settlement.js').ruleKey(r))), {
        phase: 'business-rules', noun: 'business rule', short: 'rule', entries: 'businessRules[]',
      })
      : { heldName: () => undefined, heldRow: () => undefined };
    for (const rule of spec.businessRules || []) {
      if (isDeclaredRuleOn(rule)) {
        await settleDeclaredRuleOf(rule);
        continue;
      }
      const entityLogical = String(rule.entity).toLowerCase();
      const fencedBy = ruleHold.heldName(entityLogical, rule.name);
      if (fencedBy) {
        runner.skip('business-rules', `business rule "${rule.name}" on ${rule.entity} (not read, created or changed: declared rule "${fencedBy}" still has a change waiting to be proved under this table and name, and its row may not be visible yet)`);
        continue;
      }
      // Through readFresh (#796): on a table this invocation created the read can meet its metadata-cache lag.
      const existing = await readFresh(entityLogical, () => familiesOf(provision).records.queryRecords('workflow', {
        select: ['workflowid', 'statecode', 'createdon'],
        // Definition rows only - see businessRuleFilter. Scoped to the entity as well as the name so
        // a same-named rule on a DIFFERENT table is not mistaken for this one.
        filter: businessRuleFilter(rule.name, entityLogical),
        // Oldest-first keeps reuse deterministic. Read every matching definition so the warning
        // names all pre-existing same-name rows; their names do not make them disposable.
        orderBy: 'createdon asc',
        paginate: true,
      }));
      const existingId = existing && existing[0] && existing[0].workflowid;
      const heldBy = existingId ? ruleHold.heldRow((existing || []).map((w) => w.workflowid)) : undefined;
      if (heldBy) {
        runner.skip('business-rules', `business rule "${rule.name}" on ${rule.entity} (not changed: declared rule "${heldBy}" still has a change waiting to be proved on it)`);
        continue;
      }
      if (existingId) {
        for (const extra of (existing || []).slice(1)) {
          if (typeof opts.warn === 'function') {
            opts.warn(`business rule "${rule.name}" on ${entityLogical}: kept pre-existing same-name rule ${extra.workflowid}; not attributable to this run. Review any desired cleanup separately.`);
          }
        }
        // Reuse - but a rule that EXISTS is not necessarily a rule that RUNS. A deployed rule left in
        // Draft (statecode 0) is inert, and "exists, so skip" would report success over an app whose
        // logic silently does nothing. Live-hit: a rule deactivated out-of-band stayed Draft across a
        // rebuild. So reconcile the one thing that is cheap and safe to converge - its state.
        const wantActive = (rule.status || 'Active') === 'Active';
        const isActive = existing[0].statecode === 1;
        if (wantActive !== isActive) {
          // Converge in BOTH directions. Activating a Draft rule was handled from the start; the
          // reverse was not, so a spec changed to `status: "Draft"` left the deployed rule ACTIVE and
          // still firing - a rebuild that silently ignores the one property it claims to reconcile.
          //
          // Best-effort, NOT a build halt. A rule can be wedged in a state where the platform refuses
          // both activation and deletion ("Invalid operation - You cannot activate or deactivate this
          // business rule") - live-observed on a row the SDK's bound member left behind after faulting
          // during UiData generation (#482). Failing the phase there would make one broken pre-existing
          // rule block the whole app from building, which is worse than an inert rule. The warning
          // says so, and `--verify` reports the rule's real state (see the business-rule block in
          // verify-spec.js).
          const target = wantActive ? { statecode: 1, statuscode: 2 } : { statecode: 0, statuscode: 1 };
          const verb = wantActive ? 'activated' : 'deactivated';
          try {
            await provision.updateRecord('workflow', existingId, target);
            runner.skip('business-rules', `business rule "${rule.name}" on ${rule.entity} (existed in the wrong state \u2014 ${verb})`);
          } catch (e) {
            if (typeof opts.warn === 'function') {
              opts.warn(`business rule "${rule.name}" on ${rule.entity} exists but could not be ${verb} (${e && e.message}). It is ${isActive ? 'still running' : 'inert'}. Delete it and rebuild to recreate it cleanly.`);
            }
            runner.skip('business-rules', `business rule "${rule.name}" on ${rule.entity} (exists but could not be ${verb})`);
          }
        } else {
          runner.skip('business-rules', `business rule "${rule.name}" on ${rule.entity} (exists \u2014 reuse; rule edits aren't applied on rebuild, recreate to change)`);
        }
        result.created.businessRules[`${entityLogical}|${rule.name}`] = existingId;
        // Reconcile solution membership on the REUSE path too, for the same reason the BPF phase
        // does. `addSolutionComponent` is otherwise only reached by the create branch, so a run
        // where the rule was written but the component add failed - or a rule created by an earlier
        // build of a DIFFERENT solution - is reused forever and never joins this one, leaving it out
        // of export/import with nothing in the output saying so. The SDK treats an already-present
        // component as success, so re-issuing it every build is safe; the membership read
        // (solution-membership.js) spares the write when the solution is proven to hold the rule.
        //
        // A failure here warns rather than halts: the rule itself is correct and running, and
        // blocking an otherwise-good build over solution bookkeeping would be the worse outcome.
        try {
          await ensureInSolution(existingId, COMPONENT_TYPE.workflow);
        } catch (e) {
          if (typeof opts.warn === 'function') {
            opts.warn(`business rule "${rule.name}" on ${rule.entity} exists but could not be added to solution '${sol.uniqueName}' (${e && e.message}). The rule works, but it will not travel on solution export until it is added.`);
          }
        }
        continue;
      }
      if (leftOut.holds(rule, attemptState)) continue;
      if (businessRulesSwitchedOff) {
        // The first create showed this environment does not host rules: the rest are not sent (each would be refused the same way).
        leftOut(rule);
        runner.skip('business-rules', `business rule "${rule.name}" on ${rule.entity} (unsupported in this environment)`);
        continue;
      }
      // Set by the create step once a fresh read showed that the switched-off answer created nothing (refusedCreateWroteNothing); skipIf is synchronous and cannot read.
      let refusedRuleWroteNothing = false;
      await runner.run('business-rules', `business rule "${rule.name}" on ${rule.entity}`, async () => {
        const def = businessRuleDef(rule);
        const art = await provision.createArtifact('businessRule', def);
        // The condition tree is a nested object, so it goes on through the generic element surface
        // rather than the create payload - mirroring how the SDK's own workflow test authors one.
        await provision.updateElement('businessRule', art.id, '/rootCondition', def.rootCondition);
        // The push USED to be unable to tell you a rule was wrong: a mis-shaped condition tree was
        // MERGED onto the node, ignored by the serializer, and written as a rule with no clauses and
        // no actions - HTTP 204, activated, and it never fired.
        //
        // That trap is CLOSED at the source as of the injected-storage re-vendor. The SDK now runs
        // the business-rule designer's own completeness validator internally on EVERY save - create
        // and update, Active and Draft - so an incomplete or mis-shaped rule is REFUSED by
        // `pushArtifact` below, naming the offending clause, and nothing reaches the wire.
        // Measured and pinned in sdk-uptake-contract.test.js ("a wrongly-shaped condition is now
        // REFUSED at push, closing the empty-rule trap"), which asserts both the refusal and that no
        // request was made.
        //
        // \u26a0 The explicit validation call that used to sit HERE is therefore gone, and its removal is
        // a TIGHTENING rather than a loss of coverage. It invoked the SDK's old business-rule
        // validator method, which no longer exists. The old call was best-effort by design (a bundle
        // without the method must not block a build it cannot judge), so it silently degraded to NO
        // validation whenever the vendored bundle predated it. Re-adding a defensive
        // `typeof ... === 'function'` block would now be dead code that never runs and implies
        // coverage living elsewhere.
        //
        // NOTE: the method name is deliberately NOT written in call form anywhere in this file.
        // `sdk-surface-contract.test.js` scans engine source for `sdk.<method>(` and would read a
        // mention in prose as a live call, then demand it back on the vendored bundle.
        // Verify discovery before the push; a malformed workflow id set must not be treated as
        // empty. workflows returns { "workflowid": "<id>" }. This read grants no cleanup authority.
        const beforeCreate = await familiesOf(provision).records.queryRecords('workflow', {
          select: ['workflowid'], filter: businessRuleFilter(rule.name, entityLogical), paginate: true,
        });
        if (!Array.isArray(beforeCreate) || beforeCreate.some((w) => !w || typeof w.workflowid !== 'string' || !w.workflowid.trim())) {
          throw refusal(`business rule "${rule.name}" on ${entityLogical}: before-create id snapshot is unreadable \u2014 refusing to push or delete rules without a complete id set`);
        }
        let pushed;
        try {
          pushed = requireSuccessfulPush(await provision.pushArtifact('businessRule', art.id), `business rule ${rule.name}`, opts.warn);
        } catch (err) {
          // Only the answer the gate could accept is checked (every other failure halts as it is, without a read). The read decides
          // between "switched off here" (nothing new: the step may skip) and a rule the platform saved anyway, or an unknown (halt).
          if (businessRulesCreated === 0 && isConfirmedBusinessRuleRefusal(err, parseUrl)) {
            const verdict = await refusedCreateWroteNothing(rule.name, entityLogical, beforeCreate);
            refusedRuleWroteNothing = verdict.nothing;
            if (!verdict.nothing && typeof opts.warn === 'function') opts.warn(verdict.why);
          }
          throw err;
        }
        result.created.businessRules[`${entityLogical}|${rule.name}`] = pushed.id;
        businessRulesCreated += 1;
        await provision.addSolutionComponent({ componentId: pushed.id, componentType: COMPONENT_TYPE.workflow, solutionUniqueName: sol.uniqueName });
        // The SDK returns the primary saved id, which is kept. It supplies no receipts for other
        // definitions, so a before/after delta cannot distinguish its retries from concurrent creates.
        const dupes = await familiesOf(provision).records.queryRecords('workflow', {
          select: ['workflowid', 'statecode'],
          filter: businessRuleFilter(rule.name, entityLogical),
          paginate: true,
        });
        const extras = (dupes || []).filter((w) => String(w.workflowid).toLowerCase() !== String(pushed.id).toLowerCase());
        for (const extra of extras) {
          if (typeof opts.warn === 'function') {
            opts.warn(`business rule "${rule.name}" on ${entityLogical}: kept same-name rule ${extra.workflowid}; not attributable to this run. Review any desired cleanup separately.`);
          }
        }
      }, {
        // An environment that does not declare the bound member cannot host business rules at all.
        // Halting here would abandon a build that has ALREADY created the solution, tables, columns,
        // forms, views and the app - leaving a half-built app and an error 90% of the way through a
        // run, for a cause the operator can do nothing about from here.
        //
        // So this degrades the way `app.newLook` already does for its tenant-gated setting: skip the
        // artifact, say so loudly and specifically, and let the rest of the app build. Nothing wrong
        // is written - the alternative the SDK deleted (compiling a narrowed rule) is precisely what
        // must not happen. The skip is recorded on the result so `--verify` and the run summary can
        // report it rather than implying the rules exist.
        skipIf: (err) => {
          let reason = businessRuleApiUnavailable(err);
          let notCreated = `this environment does not expose the '${BUSINESS_RULE_MEMBER}' member that the modern business-rule designer uses, so there is no supported way to author them here.`;
          let remedy = 'Re-run against an environment that exposes the member, or drop businessRules[] from the spec.';
          if (!reason && businessRulesCreated === 0 && refusedRuleWroteNothing && isConfirmedBusinessRuleRefusal(err, parseUrl)) {
            // The member is declared but switched off: the refusal is the definitive answer to the first send of the create, and a fresh
            // read of the rule's definitions shows nothing was created.
            reason = 'unsupported in this environment';
            businessRulesSwitchedOff = true;
            notCreated = `this environment answered HTTP 400 ${BUSINESS_RULE_SWITCHED_OFF_CODE} ("An unexpected error occurred") to the '${BUSINESS_RULE_MEMBER}' member, which means business-rule creation is not available on it. That is a platform limit, commonly on production environments, not a fault in the rule; the first rule was refused and the remaining rules were not sent.`;
            remedy = 'Use an environment where business-rule creation is available, or drop businessRules[] from the spec.';
          }
          if (!reason) return false;
          leftOut(rule);
          if (!businessRuleApiWarned && typeof opts.warn === 'function') {
            businessRuleApiWarned = true;
            opts.warn(`business rules were NOT created: ${notCreated} Everything else in the app was built normally. ${remedy} Detail: ${diagnosticText((err && err.message) || err).replace(/\s+/g, ' ').slice(0, 300)}`);
          }
          return reason;
        },
      });
    }
  }
}

module.exports = { businessRuleDef, businessRulesPhase, isBusinessRuleMemberUrl };
